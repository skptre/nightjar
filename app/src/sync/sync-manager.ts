import type { Database } from '@/db/database';
import { DEFAULT_SYNC_INTERVAL_MS } from '@/profile/types';
import { syncFeed, getFeedBaseUrl, getLastSyncedAt, type SyncResult } from './feed-sync';
import { fillDescriptions } from './description-fill';
import { notifyNewJobs, remindDue, wantedFinds } from './watch-alerts';
import { recomputeGuestCategories } from '@/classify/guest-classification';
import { announceHotFinds, HOT_WATCH_EVENT, HOT_WATCH_INTERVAL_MS, HOT_WATCH_NOW_EVENT, refreshWatchStatuses, runHotWatch, runWorkdaySweep, setHotWatchPreparing, staleWorkdaySlugs, WORKDAY_SWEEP_EVERY_MS } from './hot-watch';
import { readWatchlist } from '@/hooks/useWatchlist';
import { refreshJobDetails } from '@/details/cache';
import { runAutoGhost } from '@/views/Pipeline/auto-ghost';
import { isTauri, updateTrayInfo, GMAIL_ENABLED } from '@/lib/platform';
import { whenCalm } from '@/lib/background';
import { isGmailConnected } from '@/integrations/gmail-auth';
import { runGmailScan } from '@/integrations/gmail-service';
import { maintenanceActive, trackWorkspaceTask } from '@/lib/maintenance';

export type SyncStatus = 'idle' | 'syncing' | 'error';

export interface SyncState {
  dataRevision: number;
  status: SyncStatus;
  lastSyncedAt: string | null;
  newPostingCount: number;
  lastError: string | null;
}

export type SyncListener = (state: SyncState) => void;

// Refocusing the window triggers a sync; without a floor, tabbing back and forth
// re-runs the whole pipeline every time. Skip a focus-triggered sync if one ran
// within this window (interval, online and manual syncs are unaffected).
const FOREGROUND_SYNC_MIN_MS = 60_000;
// Descriptions are filled in rounds after the listings land; cap one sync's work.
const MAX_FILL_ROUNDS = 20;
// Every data revision reloads the open view. Background batches share one refresh
// per window instead of reloading the whole list each time.
const REFRESH_MIN_MS = 20_000;
// The clock ticks every minute. A longer jump means the computer slept.
const TICK_MS = 60_000;
const WAKE_GAP_MS = 150_000;
// The feed waits this long, at most, for the watched companies to be checked first.
const HOT_FIRST_MS = 5_000;
// When every board fails (often Wi-Fi still coming back), try again soon.
const HOT_RETRY_MS = 2 * 60_000;
const MAX_PREPARING_TRIES = 3;

export class SyncManager {
  private db: Database;
  private syncing = false;
  private started = false;
  private intervalId: ReturnType<typeof setInterval> | null = null;
  private listener: SyncListener | null = null;
  private state: SyncState = {
    dataRevision: 0,
    status: 'idle',
    lastSyncedAt: getLastSyncedAt(),
    newPostingCount: 0,
    lastError: null,
  };
  private visibilityHandler: (() => void) | null = null;
  private onlineHandler: (() => void) | null = null;
  private syncIntervalMs: number = DEFAULT_SYNC_INTERVAL_MS;
  private lastSyncStartedAt = 0;
  private lastRefreshAt = 0;
  private refreshOwed = false;
  private hotWatching = false;
  private sweeping = false;
  private hotAgain = false;
  private lastHotWatchAt = 0;
  private failedPasses = 0;
  private lastTickAt = 0;
  private hotTimer: ReturnType<typeof setInterval> | null = null;
  private watchlistHandler: (() => void) | null = null;
  private watchlistDebounce: ReturnType<typeof setTimeout> | null = null;

  constructor(db: Database) {
    this.db = db;
  }

  onStateChange(listener: SyncListener): void {
    this.listener = listener;
  }

  getState(): SyncState {
    return { ...this.state };
  }

  setSyncInterval(ms: number): void {
    this.syncIntervalMs = ms;
    if (this.intervalId !== null) {
      clearInterval(this.intervalId);
      this.intervalId = setInterval(() => {
        void this.doSync();
      }, this.syncIntervalMs);
    }
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    this.lastTickAt = Date.now();
    this.checkEverything();

    this.visibilityHandler = (): void => {
      if (document.visibilityState !== 'visible') return;
      // Don't re-run the pipeline on every refocus if one just ran.
      if (Date.now() - this.lastSyncStartedAt < FOREGROUND_SYNC_MIN_MS) return;
      void this.doSync();
    };
    document.addEventListener('visibilitychange', this.visibilityHandler);

    this.onlineHandler = (): void => {
      this.checkEverything();
    };
    window.addEventListener('online', this.onlineHandler);

    this.intervalId = setInterval(() => {
      void this.doSync();
    }, this.syncIntervalMs);

    // Hot watch has its own clock, so a failing feed never delays it.
    this.hotTimer = setInterval(() => this.tick(), TICK_MS);
    this.watchlistHandler = (): void => {
      if (!maintenanceActive()) void refreshWatchStatuses(this.db).catch(() => { /* the pass below works it out too */ });
      if (this.watchlistDebounce) clearTimeout(this.watchlistDebounce);
      this.watchlistDebounce = setTimeout(() => { void this.hotWatch(true); }, 1500);
    };
    window.addEventListener('nightjar:watchlist', this.watchlistHandler);
    window.addEventListener(HOT_WATCH_NOW_EVENT, this.hotNow);
  }

  /** Watched companies first, then the feed. Neither ever holds up the app. */
  private checkEverything(): void {
    if (!readWatchlist().length) { void this.doSync(); return; }
    setHotWatchPreparing(true);
    const limit = new Promise<void>((resolve) => { setTimeout(resolve, HOT_FIRST_MS); });
    void Promise.race([this.hotWatch(true), limit]).then(() => { if (this.started) void this.doSync(); });
  }

  /**
   * Once a minute, from a timer here and from the desktop app itself (which keeps
   * time while the window is closed). Works out what is due from the clock.
   */
  /** Due dates only need a look now and then. */
  private remindedAt = 0;
  private remind(): void {
    if (Date.now() - this.remindedAt < 10 * 60_000 || maintenanceActive()) return;
    this.remindedAt = Date.now();
    void remindDue(this.db).catch(() => { /* the dates are still on Home */ });
  }
  tick(): void {
    if (!this.started) return;
    const now = Date.now();
    const slept = now - this.lastTickAt > WAKE_GAP_MS;
    this.lastTickAt = now;
    this.remind();
    if (slept) { this.checkEverything(); return; }
    void this.hotWatch();
    if (this.lastSyncStartedAt && now - this.lastSyncStartedAt >= this.syncIntervalMs) void this.doSync();
  }

  private hotNow = (): void => { void this.hotWatch(true); };

  stop(): void {
    window.removeEventListener(HOT_WATCH_NOW_EVENT, this.hotNow);
    this.started = false;
    if (this.intervalId !== null) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
    if (this.visibilityHandler) {
      document.removeEventListener('visibilitychange', this.visibilityHandler);
      this.visibilityHandler = null;
    }
    if (this.onlineHandler) {
      window.removeEventListener('online', this.onlineHandler);
      this.onlineHandler = null;
    }
    if (this.hotTimer !== null) {
      clearInterval(this.hotTimer);
      this.hotTimer = null;
    }
    if (this.watchlistHandler) {
      window.removeEventListener('nightjar:watchlist', this.watchlistHandler);
      this.watchlistHandler = null;
    }
    if (this.watchlistDebounce) clearTimeout(this.watchlistDebounce);
  }

  /**
   * Read the job boards of watched companies, from this computer, at most every
   * 15 minutes (or right away when the watchlist changes).
   */
  async hotWatch(force = false): Promise<void> {
    if (maintenanceActive()) return;
    // A company added during a pass isn't part of it, so it gets one of its own right after.
    if (this.hotWatching) { this.hotAgain ||= force; return; }
    if (!force && Date.now() - this.lastHotWatchAt < HOT_WATCH_INTERVAL_MS) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setHotWatchPreparing(false);
      window.dispatchEvent(new Event(HOT_WATCH_EVENT));
      return;
    }
    this.hotWatching = true;
    this.lastHotWatchAt = Date.now();
    try {
      const result = await trackWorkspaceTask(runHotWatch(this.db));
      const unreachable = result.boards > 0 && result.failedBoards === result.boards;
      this.failedPasses = unreachable ? this.failedPasses + 1 : 0;
      if (unreachable) this.lastHotWatchAt = Date.now() - HOT_WATCH_INTERVAL_MS + HOT_RETRY_MS;
      // No boards known yet (a first launch): look again once the feed has landed.
      if (!result.boards) this.lastHotWatchAt = 0;
      const ids = result.finds.map((find) => find.id);
      if (ids.length) {
        await recomputeGuestCategories(this.db);
      }
      if (ids.length || result.closed || result.merged) {
        this.updateState({ dataRevision: this.state.dataRevision + 1 });
      }
      await announceHotFinds(await wantedFinds(this.db, result.finds));
    } catch (error: unknown) {
      console.warn('[nightjar] hot watch failed', error);
    } finally {
      this.hotWatching = false;
      if (!this.failedPasses || this.failedPasses >= MAX_PREPARING_TRIES) setHotWatchPreparing(false);
      window.dispatchEvent(new Event(HOT_WATCH_EVENT));
      if (this.hotAgain) { this.hotAgain = false; if (this.started) void this.hotWatch(true); }
    }
  }

  async doSync(): Promise<SyncResult | null> {
    if (maintenanceActive()) return null;
    const result = await trackWorkspaceTask(this.syncNow());
    // After the feed lands, so hot watch knows every board the feed has seen.
    if (this.started) void this.hotWatch().then(() => this.workdaySweep());
    return result;
  }

  /**
   * Twice a day, read a few Workday boards the hourly collector can't (they refuse it with a
   * bot check), from this computer, as hot watch reads a watched company's board.
   */
  async workdaySweep(): Promise<void> {
    const LAST = 'nightjar_workday_sweep_at';
    if (!isTauri() || this.sweeping || maintenanceActive()) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    const last = Number(localStorage.getItem(LAST) ?? 0);
    if (Date.now() - last < WORKDAY_SWEEP_EVERY_MS) return;
    this.sweeping = true;
    try {
      const response = await fetch(`${getFeedBaseUrl()}/health.json`, { cache: 'no-store' });
      if (!response.ok) return;
      localStorage.setItem(LAST, String(Date.now()));
      const result = await trackWorkspaceTask(runWorkdaySweep(this.db, staleWorkdaySlugs(await response.json() as Parameters<typeof staleWorkdaySlugs>[0])));
      if (result.finds.length) await recomputeGuestCategories(this.db);
      if (result.finds.length || result.closed || result.merged) this.updateState({ dataRevision: this.state.dataRevision + 1 });
    } catch (error: unknown) {
      console.warn('[nightjar] Workday sweep failed', error);
    } finally {
      this.sweeping = false;
    }
  }

  private async syncNow(): Promise<SyncResult | null> {
    if (this.syncing) return null;
    this.syncing = true;
    this.lastSyncStartedAt = Date.now();

    try {
      // Notify feed views before a local migration too, including offline launches.
      this.updateState({ status: 'syncing', lastError: null });
      // A first launch shows the newest jobs as soon as the first snapshot chunk lands.
      const result = await syncFeed(this.db, {
        onProgress: () => this.dataChanged(),
      });
      if (!result.error && !result.skipped) {
        this.updateState({ lastSyncedAt: new Date().toISOString() });
        this.dataChanged(true);
      }
      await whenCalm();
      await this.fillDescriptionsAndDetails(!result.error);

      if (result.error) {
        this.updateState({ status: result.error === 'Offline' ? 'idle' : 'error', lastError: result.error });
        return result.error === 'Offline' ? null : result;
      }

      const ghosted = await runAutoGhost(this.db);
      if (ghosted > 0) {
        console.log(`[nightjar] auto-ghosted ${String(ghosted)} stale application(s)`);
      }
      if (ghosted) this.updateState({dataRevision: this.state.dataRevision + 1});

      if (!result.skipped && result.newPostingIds.length > 0) {
        await notifyNewJobs(this.db, result.newPostingIds);
      }

      const updatedCount = result.skipped
        ? this.state.newPostingCount
        : this.state.newPostingCount + result.newPostingIds.length;

      this.updateState({
        status: 'idle',
        lastSyncedAt: new Date().toISOString(),
        newPostingCount: updatedCount,
      });

      void updateTrayInfo('just now', updatedCount);

      // Shared public descriptions are the default. Retain the direct ATS helper for
      // explicit diagnostics, rather than multiplying employer requests per installation.

      if (GMAIL_ENABLED && isTauri()) {
        try {
          const connected = await isGmailConnected();
          if (connected) {
            const gmailNew = await runGmailScan(this.db);
            if (gmailNew > 0) {
              console.log(`[nightjar] Gmail scan found ${String(gmailNew)} new suggestion(s)`);
            }
          }
        } catch (gmailErr: unknown) {
          console.warn('[nightjar] Gmail scan failed:', gmailErr);
        }
      }

      return result;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.updateState({ status: 'error', lastError: message });
      return null;
    } finally {
      this.syncing = false;
    }
  }

  /**
   * Fill descriptions newest first, refreshing derived details (pay, highlights,
   * eligibility) after each round so they appear while the user browses. Offline,
   * this only refreshes local details.
   */
  private async fillDescriptionsAndDetails(online: boolean): Promise<void> {
    for (let round = 0; ; round++) {
      const fill = online && round < MAX_FILL_ROUNDS
        ? await fillDescriptions(this.db).catch((error: unknown) => {
          console.warn('[nightjar] description fill failed:', error);
          return null;
        })
        : null;
      // Local enrichment and category migration must also work on offline launches.
      // Details first: a job whose description changed is marked for sorting again,
      // so the other order would sort every new job twice. Until its turn comes,
      // the list places a job by its title.
      const detailsChanged = await refreshJobDetails(this.db, null);
      const classified = await recomputeGuestCategories(this.db);
      if (detailsChanged || classified) this.dataChanged();
      if (!fill || fill.filled === 0 || fill.remaining === 0) break;
    }
    if (this.refreshOwed) this.dataChanged(true);
  }

  /** Tell the views that stored jobs changed: now, or with the next refresh that is due. */
  private dataChanged(now = false): void {
    if (!now && Date.now() - this.lastRefreshAt < REFRESH_MIN_MS) { this.refreshOwed = true; return; }
    this.lastRefreshAt = Date.now();
    this.refreshOwed = false;
    this.updateState({ dataRevision: this.state.dataRevision + 1 });
  }

  clearNewPostingCount(): void {
    this.updateState({ newPostingCount: 0 });
  }

  private updateState(partial: Partial<SyncState>): void {
    this.state = { ...this.state, ...partial };
    this.listener?.(this.getState());
  }
}
