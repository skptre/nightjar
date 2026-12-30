import { JobDetail } from '@/components/JobDetail';
import { AS_TYPED } from '@/lib/input';
import { explainFit, leftOut as jobsLeftOut, type Fit, type Why } from '@/match/match';
import { findResume, matchAll, settleNow, useMatch } from '@/match/match-store';
import { activeFilters, filterPostings, inNewList, MODES, NO_FILTERS, POSTED_OPTIONS, WHY_LABEL, type FilterState } from './filters';
import { filtersOf, findSaved, readSavedSearches, saveSearch, updateSavedSearch, useSavedSearches, writeSavedSearches, type SavedSearch } from './saved-searches';
import { isNew, markAllSeen, markOpened, noteLook, useSeen } from './seen';
import { lookalikeNotes } from './lookalikes';
import { noteApplyOpened } from '@/lib/apply-return';
import { useWatchedKeys } from '@/hooks/useWatchlist';
import { Glyph } from '@/components/Icon';
import { CompanyBar } from './CompanyBar';
import { alertsOn, turnOnAlerts, useAlertsOn } from '@/lib/alerts';
import { hiddenJobs, hideJobs, saveJob, markJobApplied, showAgain, type HiddenJob } from './job-actions';
import { DOMAIN_OPTIONS } from '@/classify/role-taxonomy';
import {
  useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore,
} from 'react';
import { useDatabase } from '@/providers/DatabaseProvider';
import { useProfile } from '@/providers/ProfileProvider';
import { useSync } from '@/providers/SyncProvider';
import { useKeyboard } from '@/hooks/useKeyboard';
import { useDialogFocus } from '@/hooks/useDialogFocus';
import { removeApplication, restoreRemovedApplication } from '@/outcomes/outcome-service';
import { useDensity } from '@/hooks/useAppearance';
import { openExternal } from '@/lib/platform';
import { companyKey } from '@/lib/company-key';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { upNext, type BackFrom, type StudioFrom } from '@/views/Studio/next';
import { focusHeaderSearch } from '@/lib/search';
import { useToast } from '@/components/Toast';
import { Panel } from '@/motion/Panel';
import {
  afterRender, animateScroll, playFlip, snapshotRows, tiltRows, useGlide, useLayer, useScrollThumb,
} from '@/motion/motion';
import { CATEGORY_GROUPS, WORK_AUTH_OPTIONS, type Profile } from '@/profile/types';
import { Bookmark, isTracked, PostingRow, type BookmarkPop, type PostingAction, type PostingRowData } from './PostingRow';
import {
  feedSnapshot, feedSubscribe, setFeed, setScrollTopSilent, type FeedState,
} from './feed-store';
import { feedSignature, loadFeed, revealNextLoad, setFeedViewing } from './feed-load';
import {
  CATEGORY_FILTER_GROUPS,
  CATEGORY_OPTIONS,
  type CategoryOption,
} from '@/classify/types';

export function filterOptionsForProfile(_targetCategories: readonly string[]): readonly CategoryOption[] {
  return CATEGORY_OPTIONS;
}

export function getFeedEmptyState(
  rawPostingCount: number,
  syncStatus: string,
): { title: string; detail: string | null } {
  if (rawPostingCount === 0 && syncStatus === 'error') {
    return {
      title: "Jobs couldn't be updated.",
      detail: 'Check your connection. Nightjar will retry automatically.',
    };
  }
  return { title: 'No jobs match these filters.', detail: null };
}

const NOTHING_SEEN = { opened: new Map<string, number>(), since: null };
const HIDDEN_PAGE = 60;
const LIST_PAD = 10;
const OVERSCAN = 8;
// How long a card takes to rise. Heavy work waits for it, or is done before it.
const RISE_MS = 440;
const afterFrames = (n: number, run: () => void): void => { requestAnimationFrame(() => { if (n > 1) afterFrames(n - 1, run); else run(); }); };
const rowSelector = (id: string): string => `.jrow[data-id="${id.replace(/["\\]/g, '\\$&')}"]`;

export function FeedView(): React.ReactNode {
  const density = useDensity();
  const { db } = useDatabase();
  const { toast } = useToast();
  const navigate = useNavigate();
  const { profile, beginProfileSetup, updateProfile } = useProfile();
  const { clearNewPostingCount, status: syncStatus, lastSyncedAt, dataRevision } = useSync();
  const dataToken = dataRevision ?? lastSyncedAt;
  const watched = useWatchedKeys();
  const feed = useSyncExternalStore(feedSubscribe, feedSnapshot);
  const {
    rawRows, pendingRows, loaded, viewMode, selectedCategories, selectedDomains, selectedModes,
    search, locationFilter, companyFilter, postedWithin, newFrom, leftOut, detailId, openId, selectedIndex, quote, matchSort, strongOnly,
  } = feed;
  const match = useMatch();
  const seen = useSeen();
  const saved = useSavedSearches();

  const [filtersOpen, setFiltersOpen] = useState(false);
  const [sheetMode, setSheetMode] = useState<'depth' | 'morph'>('depth');
  const [sheetAnim, setSheetAnim] = useState('fwdA');
  const [pop, setPop] = useState<BookmarkPop | null>(null);
  // Rows that animate in after a change: the ids showing before (null = first
  // load, stagger the top rows) and the keyframe name to use this time.
  const [entrance, setEntrance] = useState<{ prev: Set<string> | null; name: string } | null>({ prev: null, name: 'rowIn' });
  const pageRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  const sheetScrollRef = useRef<HTMLDivElement>(null);
  const [reading, setReading] = useState(false);
  const shellRef = useRef<HTMLDivElement>(null);
  const filtersRef = useRef<HTMLDivElement>(null);
  const flipSnap = useRef<Map<string, number> | null>(null);
  const pendingCenter = useRef<string | null>(null);
  const cancelScroll = useRef<() => void>(() => {});
  const glide = useGlide();
  const listThumb = useScrollThumb();
  const sheetThumb = useScrollThumb();
  const sheetOpen = detailId !== null;
  const layerOpen = sheetOpen || filtersOpen;
  useLayer(layerOpen);
  // The list behind goes inert once the card has risen: doing it at the same moment restyles every
  // row mid-flight. Until then the scrim takes the clicks and the dialog keeps the keyboard.
  const [behindInert, setBehindInert] = useState(layerOpen);
  useEffect(() => {
    if (!layerOpen) { setBehindInert(false); return; }
    const timer = setTimeout(() => setBehindInert(true), RISE_MS);
    return () => clearTimeout(timer);
  }, [layerOpen]);
  // The full posting is built, unseen, shortly after its row opens, so the card only has to move.
  const [primedId, setPrimedId] = useState<string | null>(null);
  useEffect(() => {
    if (!openId || detailId) return;
    const timer = setTimeout(() => setPrimedId(openId), 320);
    return () => clearTimeout(timer);
  }, [openId, detailId]);
  // Opened before that, the card rises first and its description follows.
  const [rising, setRising] = useState(false);
  useEffect(() => {
    if (!rising) return;
    const timer = setTimeout(() => setRising(false), RISE_MS);
    return () => clearTimeout(timer);
  }, [rising]);

  const deferredSearch = useDeferredValue(search);
  const bumpReload = useCallback((): void => {
    setFeed({ reloadKey: feedSnapshot().reloadKey + 1 });
  }, []);

  useEffect(() => { clearNewPostingCount(); }, [clearNewPostingCount]);

  // On arrival, honour explicit ?company / ?q navigation intent.
  const appliedUrlParams = useRef(false);
  useEffect(() => {
    if (appliedUrlParams.current) return;
    appliedUrlParams.current = true;
    const params = new URLSearchParams(window.location.search);
    const company = params.get('company');
    const query = params.get('q');
    if (company !== null || query !== null) {
      setFeed({ ...(company !== null ? { companyFilter: company } : {}), ...(query !== null ? { search: query } : {}) });
    }
  }, []);

  // Reload only when the data could have changed: a sync finished, ranking
  // preferences changed, or a local mutation happened.
  const loadSignature = feedSignature(dataToken, feed.reloadKey);
  useEffect(() => {
    setFeedViewing(true);
    return () => setFeedViewing(false);
  }, []);
  const [loadFailed, setLoadFailed] = useState(false);
  useEffect(() => {
    let left = false;
    // Render imported rows immediately. SyncManager refreshes classification in
    // the background and publishes another signature when it finishes.
    setLoadFailed(false);
    loadFeed(db, loadSignature).catch((error: unknown) => {
      console.error('[nightjar] job list failed to load:', error);
      if (!left) setLoadFailed(true);
    });
    return () => { left = true; };
  }, [db, loadSignature]);

  const filters = useMemo<FilterState>(() => ({ viewMode, selectedCategories, selectedDomains, selectedModes, companyFilter, locationFilter, postedWithin, leftOut, newFrom: null, search: deferredSearch, matchSort, strongOnly }),
    [viewMode, selectedCategories, selectedDomains, selectedModes, companyFilter, locationFilter, postedWithin, leftOut, deferredSearch, matchSort, strongOnly]);
  // The resume's fit orders the list only once a whole run is done, so rows never move while being read.
  const settledFits = match.settled;
  const fitScore = useMemo(() => (match.resume && settledFits.size ? (id: string): number | null => settledFits.get(id)?.score ?? null : undefined), [match.resume, settledFits]);
  // What the filters allow, new or not; opening a job doesn't change it.
  const matching = useMemo(() => filterPostings(rawRows, filters, { profile, watched, seen: NOTHING_SEEN, fit: fitScore }), [rawRows, filters, profile, watched, fitScore]);
  const newCount = useMemo(() => matching.reduce((n, posting) => n + (isNew(posting, seen) ? 1 : 0), 0), [matching, seen]);
  // How many of these the resume fits strongly, for the chip that shows only them.
  const strongCount = useMemo(() => (fitScore ? (strongOnly ? matching : filterPostings(rawRows, { ...filters, strongOnly: true }, { profile, watched, seen: NOTHING_SEEN, fit: fitScore })).length : 0), [fitScore, strongOnly, matching, rawRows, filters, profile, watched]);
  const postings = useMemo(() => newFrom === null ? matching : matching.filter((posting) => inNewList(posting, seen, newFrom)), [matching, newFrom, seen]);
  const notes = useMemo(() => lookalikeNotes(rawRows), [rawRows]);
  const fitOf = useMemo(() => profile ? (posting: PostingRowData): Fit => explainFit(posting, profile, { watched }) : undefined, [profile, watched]);

  useEffect(() => { void findResume(db); }, [db, match.resume]);
  // Score what is being looked at: this list, in this order. Another filter scores its own list when chosen;
  // everything already scored is kept, so going back costs nothing.
  const visibleRef = useRef<PostingRowData[]>([]);
  const [listKey, setListKey] = useState('');
  useEffect(() => {
    if (!loaded || !rawRows.length || !match.resume) return;
    const list = visibleRef.current.filter((row) => !row.closed_at);
    void matchAll(db, list, Math.min(list.length, 300));
  }, [db, loaded, rawRows, match.resume, listKey]);

  // Being here is what makes jobs stop being new. The first download doesn't count: nothing on it is news.
  const settled = loaded && syncStatus !== 'syncing';
  useEffect(() => {
    if (!settled || !rawRows.length) return;
    const newest = rawRows.reduce((latest, row) => (Date.parse(row.first_seen_at) > Date.parse(latest) ? row.first_seen_at : latest), rawRows[0]!.first_seen_at);
    const look = (): void => { if (document.visibilityState === 'visible') noteLook(newest); };
    look();
    const timer = setInterval(look, 60_000);
    document.addEventListener('visibilitychange', look);
    return () => { clearInterval(timer); document.removeEventListener('visibilitychange', look); };
  }, [settled, rawRows]);
  // Opening a row, or stepping through postings, is looking at the job.
  useEffect(() => { if (openId) markOpened(openId); }, [openId]);
  // Leaving Jobs ends a pass through the new ones.
  useEffect(() => () => { if (feedSnapshot().newFrom !== null) setFeed({ newFrom: null }); }, []);

  const postingIds = useMemo(() => postings.map((posting) => posting.id), [postings]);
  visibleRef.current = postings;
  const nowKey = `${String(postings.length)}:${postings[0]?.id ?? ''}:${postings.at(-1)?.id ?? ''}`;
  useEffect(() => { setListKey(nowKey); }, [nowKey]);
  const idsRef = useRef(postingIds);
  idsRef.current = postingIds;
  const emptyState = getFeedEmptyState(rawRows.length, syncStatus);
  const shownCount = postings.length;

  // Entrance animations apply right after a change, never to rows that scroll
  // into view later.
  useEffect(() => {
    if (!entrance) return;
    const timer = setTimeout(() => setEntrance(null), 500);
    return () => clearTimeout(timer);
  }, [entrance]);
  const firstLoad = useRef(!loaded);
  useEffect(() => {
    if (loaded && firstLoad.current) { firstLoad.current = false; setEntrance({ prev: null, name: 'rowIn' }); }
  }, [loaded]);

  // ── Windowed list: fixed-height rows plus the one row that may be open ──────
  const [stride, setStride] = useState(density === 'compact' ? 54 : 66);
  useEffect(() => setStride(density === 'compact' ? 54 : 66), [density]);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewH, setViewH] = useState(0);
  const [extra, setExtra] = useState(0);
  const openIdx = openId ? postingIds.indexOf(openId) : -1;
  const offsetOf = useCallback((i: number): number => i * stride + (openIdx >= 0 && i > openIdx ? extra : 0), [stride, openIdx, extra]);
  const indexAt = (y: number): number => {
    if (openIdx >= 0 && y >= offsetOf(openIdx) + stride + extra) return Math.floor((y - extra) / stride);
    return Math.floor(y / stride);
  };
  const height = viewH || 900;
  const start = Math.max(0, Math.min(postings.length, indexAt(scrollTop - LIST_PAD) - OVERSCAN));
  const end = Math.min(postings.length, Math.max(start, indexAt(scrollTop - LIST_PAD + height) + OVERSCAN + 1));
  const total = postings.length * stride + (openIdx >= 0 ? extra : 0);

  const rafRef = useRef(0);
  const onListScroll = (e: React.UIEvent<HTMLDivElement>): void => {
    listThumb.onScroll(e);
    const el = e.currentTarget;
    setScrollTopSilent(el.scrollTop);
    cancelAnimationFrame(rafRef.current);
    // Rows beyond the window are already drawn, so only a few rows of movement is worth a render.
    rafRef.current = requestAnimationFrame(() => {
      tiltRows(el);
      setScrollTop((at) => Math.abs(el.scrollTop - at) < stride * 3 ? at : el.scrollTop);
    });
  };
  useEffect(() => () => cancelAnimationFrame(rafRef.current), []);
  // Rows that just appeared, or moved, take their place in the tilt before they are painted.
  useLayoutEffect(() => tiltRows(listRef.current), [start, end, extra, stride, viewH, postings]);
  // A row opening or closing slides the ones below it, so their tilt follows until it settles.
  useEffect(() => {
    const until = performance.now() + 300;
    let frame = 0;
    const follow = (): void => { tiltRows(listRef.current); if (performance.now() < until) frame = requestAnimationFrame(follow); };
    frame = requestAnimationFrame(follow);
    return () => cancelAnimationFrame(frame);
  }, [openId]);
  const hasList = loaded && postings.length > 0;
  useEffect(() => {
    const el = listRef.current;
    if (!el) return;
    setViewH(el.clientHeight);
    const ro = new ResizeObserver(() => setViewH(el.clientHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, [hasList]);
  // Restore the scroll position once when the list remounts.
  const scrollRestored = useRef(false);
  useLayoutEffect(() => {
    if (scrollRestored.current || !hasList) return;
    const el = listRef.current;
    if (!el) return;
    if (feed.scrollTop > 0) { el.scrollTop = feed.scrollTop; setScrollTop(feed.scrollTop); }
    scrollRestored.current = true;
  }, [hasList, feed.scrollTop]);
  // Measure the real row height and how much the open row adds.
  useLayoutEffect(() => {
    const closed = innerRef.current?.querySelector<HTMLElement>('.jrow:not(.open)');
    if (!closed) return;
    const measure = (): void => {
      if (closed.offsetHeight > 0) setStride(closed.offsetHeight + 4);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(closed);
    return () => observer.disconnect();
  }, [hasList, density, start, end, openId]);
  useEffect(() => {
    const row = openId ? innerRef.current?.querySelector<HTMLElement>(rowSelector(openId)) : null;
    if (!row) { setExtra(0); return; }
    const measure = (): void => { if (row.offsetHeight) setExtra(Math.max(0, row.offsetHeight + 4 - stride)); };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(row);
    return () => ro.disconnect();
  }, [openId, stride, start, end]);

  const resetListPosition = useCallback((): void => {
    setFeed({ selectedIndex: 0 });
    setScrollTopSilent(0);
    cancelScroll.current();
    if (listRef.current) listRef.current.scrollTop = 0;
    setScrollTop(0);
  }, []);
  // A new search from the header starts the list at the top.
  const lastSearch = useRef(search);
  useEffect(() => {
    if (lastSearch.current === search) return;
    lastSearch.current = search;
    resetListPosition();
  }, [search, resetListPosition]);

  /** Apply a filter change: surviving rows slide to their new place, new rows rise in. */
  const refilter = useCallback((patch: Partial<FeedState>): void => {
    const rows = Array.from(innerRef.current?.querySelectorAll<HTMLElement>('.jrow') ?? []);
    flipSnap.current = snapshotRows(innerRef.current, '.jrow');
    glide.hide();
    setEntrance((e) => ({ prev: new Set(rows.map((r) => r.dataset.id!)), name: e?.name === 'rowIn' ? 'rowIn2' : 'rowIn' }));
    setFeed(patch);
    resetListPosition();
    afterRender(() => { if (flipSnap.current && playFlip(innerRef.current, '.jrow', flipSnap.current)) flipSnap.current = null; });
  }, [glide, resetListPosition]);

  const toggleIn = (key: 'selectedCategories' | 'selectedDomains' | 'selectedModes', value: string): void => {
    const next = new Set<string>(feedSnapshot()[key]);
    if (next.has(value)) next.delete(value); else next.add(value);
    refilter({ [key]: next });
  };
  // The view and the search are their own choices, so clearing filters leaves both alone.
  const clearFilters = (): void => refilter(NO_FILTERS());
  const pickView = (mode: 'for-you' | 'all'): void => refilter({ viewMode: mode, leftOut: null });
  const [savedOpen, setSavedOpen] = useState(false);
  const alertOn = useSearchAlert();
  const applySaved = (item: SavedSearch): void => { setSavedOpen(false); refilter({ ...filtersOf(item), newFrom: null }); };

  // ── Actions ────────────────────────────────────────────────────────────────
  // Jobs the user hid, listed in Filters so none is gone for good.
  const [hidden, setHidden] = useState<HiddenJob[] | null>(null);
  const loadHidden = useCallback((): void => { void hiddenJobs(db).then(setHidden).catch(() => setHidden(null)); }, [db]);
  useEffect(() => { if (filtersOpen) loadHidden(); }, [filtersOpen, loadHidden]);
  const bringBack = useCallback((ids: string[]): void => {
    void showAgain(db, ids).then(() => {
      revealNextLoad(); bumpReload(); loadHidden();
      if (ids.length > 1) toast(`${ids.length.toLocaleString('en-US')} jobs are back in the list`, 'success', { duration: 8000, actions: [{ label: 'Undo', onClick: () => {
        void hideJobs(db, ids).then(() => { bumpReload(); loadHidden(); }).catch(() => toast('Couldn’t hide those again. Please try again.', 'error'));
      } }] });
    })
      .catch(() => toast('Couldn’t bring that back. Please try again.', 'error'));
  }, [db, bumpReload, loadHidden, toast]);

  const handleAction = useCallback((id: string, action: PostingAction): void => {
    const posting = rawRows.find((candidate) => candidate.id === id);
    if (!posting) return;
    const now = new Date().toISOString();
    if (action === 'open') {
      noteApplyOpened(posting);
      void openExternal(posting.url).then((opened) => { if (!opened) toast('Couldn’t open this job link.', 'error'); });
      return;
    }
    if (action === 'save' || action === 'apply') {
      void (action === 'save' ? saveJob(db, id) : markJobApplied(db, id)).then(() => {
        bumpReload();
        toast(action === 'save' ? 'Saved to your tracker' : 'Application recorded', 'success',
          action === 'apply' ? { dot: 'var(--st-applied)' } : {});
      }).catch(() => toast('Couldn’t save this change. Please try again.', 'error'));
      return;
    }
    if (isTracked(posting.application_status)) {
      toast('Manage this saved application in Tracker.', 'info');
      return;
    }
    // Hide it right away. In the full posting, move on to the next one.
    const s = feedSnapshot();
    if (s.detailId === id) {
      const at = idsRef.current.indexOf(id);
      const next = idsRef.current[at + 1] ?? idsRef.current[at - 1] ?? null;
      setFeed({ detailId: next, openId: next });
    } else if (s.openId === id) setFeed({ openId: null });
    setFeed({ rawRows: s.rawRows.filter((row) => row.id !== id) });
    void db.run(
      `INSERT OR REPLACE INTO applications (posting_id, status, created_at, updated_at)
       VALUES (?, 'skipped', COALESCE((SELECT created_at FROM applications WHERE posting_id = ?), ?), ?)`,
      [id, id, now, now],
    ).then(() => {
      bumpReload();
      toast(`Hidden: ${posting.title}`, 'info', { actions: [{ label: 'Undo', onClick: () => bringBack([id]) }] });
    }).catch(() => { revealNextLoad(); bumpReload(); toast('Couldn’t hide this job. Please try again.', 'error'); });
  }, [db, rawRows, toast, bumpReload, bringBack]);
  const hidePosting = useCallback((id: string): void => handleAction(id, 'skip'), [handleAction]);

  /** The Studio does the work, then brings them back to this list. The jobs after this one go along, so the next is a key away there. */
  // The Studio can take a moment to open. Keys pressed meanwhile (Enter to hurry it along) belong to it, not to this list.
  const [leaving, setLeaving] = useState(false), leavingRef = useRef(false);
  const tailor = useCallback((id: string): void => { leavingRef.current = true; setLeaving(true); void navigate(`/studio?job=${encodeURIComponent(id)}`, { state: { from: '/jobs', next: upNext(visibleRef.current, id) } satisfies StudioFrom }); }, [navigate]);

  const applyPosting = useCallback((id: string): void => handleAction(id, 'open'), [handleAction]);

  /** The bookmark saves a role, or un-saves one that is only saved. */
  const toggleSave = useCallback((id: string): void => {
    const posting = rawRows.find((candidate) => candidate.id === id);
    if (!posting) return;
    if (isTracked(posting.application_status) && posting.application_status !== 'saved') {
      toast('Manage this application in Tracker.', 'info');
      return;
    }
    const on = posting.application_status !== 'saved';
    setPop((p) => ({ id, on, n: (p?.n ?? 0) + 1 }));
    markOpened(id);
    // Show the new state right away; the reload confirms it.
    setFeed({ rawRows: feedSnapshot().rawRows.map((row) => row.id === id ? { ...row, application_status: on ? 'saved' : null } : row) });
    // Un-saving takes the job's notes and dates with it, so Undo has to bring those back too.
    const write = on ? saveJob(db, id).then(() => null) : removeApplication(db, id);
    void write.then((removed) => {
      bumpReload();
      toast(on ? 'Saved to your tracker' : 'Removed from your tracker', 'success', removed ? {
        actions: [{ label: 'Undo', onClick: () => {
          void restoreRemovedApplication(db, removed).then(bumpReload)
            .catch(() => toast('Couldn’t bring that back. Please try again.', 'error'));
        } }],
      } : {});
    }).catch(() => { bumpReload(); toast('Couldn’t save this change. Please try again.', 'error'); });
  }, [db, rawRows, toast, bumpReload]);

  // ── Sheet ──────────────────────────────────────────────────────────────────
  /** Container transform: an empty card grows from the row into the sheet. */
  const morphFrom = (row: HTMLElement | null): boolean => {
    const page = pageRef.current, sheet = sheetRef.current, shell = shellRef.current;
    if (!page || !sheet || !shell || !row) return false;
    const P = page.getBoundingClientRect(), r = row.getBoundingClientRect();
    if (!r.width || !P.width || !sheet.offsetWidth) return false;
    const a = { x: r.left - P.left, y: r.top - P.top, w: r.width, h: r.height };
    const b = { x: (page.clientWidth - sheet.offsetWidth) / 2, y: sheet.offsetTop, w: sheet.offsetWidth, h: sheet.offsetHeight };
    const [fill, mid, , foot] = [...shell.children] as HTMLElement[];
    if (!fill || !mid || !foot) return false;
    const pieces = [shell, fill, mid, foot];
    const put = (q: typeof a): void => {
      shell.style.transform = `translate3d(${String(q.x - b.x)}px, ${String(q.y - b.y)}px, 0) scaleX(${String(q.w / b.w)})`;
      fill.style.transform = `scaleY(${String(Math.max(0, q.h - 20) / (b.h - 20))})`;
      mid.style.transform = `scaleY(${String(Math.max(0, q.h - 56) / (b.h - 56))})`;
      foot.style.transform = `translate3d(0, ${String(q.h - b.h)}px, 0)`;
    };
    for (const piece of pieces) piece.style.transition = 'none';
    Object.assign(shell.style, { left: `${String(b.x)}px`, top: `${String(b.y)}px`, width: `${String(b.w)}px`, height: `${String(b.h)}px`, opacity: '1' });
    put(a);
    // The sheet starts just under its resting place and fades in over the shell.
    sheet.style.transition = 'none';
    sheet.style.transform = 'translate3d(0,14px,0)';
    // The first frames after the click are the slow ones. The card sets off after them: started
    // at the click, it would be a third of the way there before anything was drawn.
    afterFrames(3, () => {
      for (const piece of pieces) piece.style.transition = `transform 380ms var(--out)${piece === shell ? ', opacity 140ms ease 280ms' : ''}`;
      put(b);
      shell.style.opacity = '0';
      sheet.style.transition = ''; sheet.style.transform = '';
    });
    return true;
  };
  const primedRef = useRef(primedId);
  primedRef.current = primedId;
  const openSheet = useCallback((id: string, row: HTMLElement | null, from?: string): void => {
    const morphed = morphFrom(row);
    glide.hide();
    setSheetMode(morphed ? 'morph' : 'depth');
    setRising(morphed && primedRef.current !== id);
    setSheetAnim((a) => (a === 'fwdA' ? 'fwdB' : 'fwdA'));
    setFeed({ detailId: id, openId: id, quote: from ?? null });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [glide]);
  const closeSheet = useCallback((): void => {
    const id = feedSnapshot().detailId;
    setSheetMode('depth');
    setFeed({ detailId: null });
    if (id) requestAnimationFrame(() => innerRef.current?.querySelector<HTMLElement>(`${rowSelector(id)} .jrow-main`)?.focus({ preventScroll: true }));
  }, []);

  /** Keeps the open row near the middle of the list's clear area. */
  const runCenter = useCallback((): void => {
    const id = pendingCenter.current, L = listRef.current;
    if (!id || !L) return;
    const idx = postingIds.indexOf(id);
    const row = L.querySelector<HTMLElement>(rowSelector(id));
    if (idx < 0 || !row || !row.classList.contains('open')) return;
    pendingCenter.current = null;
    const body = row.querySelector<HTMLElement>('[data-body]');
    const h = stride - 4 + (body?.offsetHeight ?? 160);
    const top = LIST_PAD + idx * stride;
    cancelScroll.current();
    cancelScroll.current = animateScroll(L, top - (L.clientHeight * 0.4 - h / 2), 260);
  }, [postingIds, stride]);

  const step = useCallback((dir: number): void => {
    const idx = postingIds.indexOf(feedSnapshot().detailId ?? '');
    const n = idx + dir;
    if (idx < 0 || n < 0 || n >= postingIds.length) return;
    setSheetAnim((a) => dir > 0 ? (a === 'fwdA' ? 'fwdB' : 'fwdA') : (a === 'backA' ? 'backB' : 'backA'));
    pendingCenter.current = postingIds[n]!;
    setFeed({ detailId: postingIds[n]!, openId: postingIds[n]!, selectedIndex: n, quote: null });
    afterRender(runCenter);
  }, [postingIds, runCenter]);
  useEffect(() => { sheetScrollRef.current?.scrollTo?.(0, 0); setReading(false); }, [detailId]);
  // Back from tailoring several in a row: the last one tailored is the open row, in view.
  const back = (useLocation().state as BackFrom | null)?.tailored, backDone = useRef<string | null>(null);
  useEffect(() => {
    if (!back || backDone.current === back) return;
    const idx = postingIds.indexOf(back);
    if (idx < 0) return;
    backDone.current = back;
    if (feedSnapshot().openId === back) return;
    pendingCenter.current = back;
    setFeed({ openId: back, selectedIndex: idx });
    afterRender(runCenter);
  }, [back, postingIds, runCenter]);
  // Past the title and Apply button, the bar takes over both.
  const onSheetScroll = (e: React.UIEvent<HTMLDivElement>): void => {
    sheetThumb.onScroll(e);
    const el = e.currentTarget;
    const actions = el.querySelector<HTMLElement>('.post-actions');
    if (actions) setReading(el.scrollTop > 0 && actions.getBoundingClientRect().bottom < el.getBoundingClientRect().top + 8);
  };

  /** Scrolls just enough to keep a row comfortably inside the list. */
  const ensureVisible = (index: number): void => {
    const L = listRef.current;
    if (!L) return;
    const top = LIST_PAD + index * stride;
    const bottom = top + stride + 180;
    cancelScroll.current();
    if (top < L.scrollTop + 30) cancelScroll.current = animateScroll(L, top - 30, 180);
    else if (bottom > L.scrollTop + L.clientHeight * 0.8) cancelScroll.current = animateScroll(L, bottom - L.clientHeight * 0.8, 180);
  };

  const toggleRow = useCallback((id: string): void => {
    glide.hide();
    const open = feedSnapshot().openId === id;
    setFeed({ openId: open ? null : id, selectedIndex: Math.max(0, postingIds.indexOf(id)) });
  }, [glide, postingIds]);

  const handleEscape = useCallback((): void => {
    if (savedOpen) { setSavedOpen(false); return; }
    if (feedSnapshot().detailId) { closeSheet(); return; }
    if (filtersOpen) { setFiltersOpen(false); return; }
    if (feedSnapshot().openId) setFeed({ openId: null });
  }, [filtersOpen, savedOpen, closeSheet]);

  useKeyboard({
    postingIds,
    selectedIndex: openIdx >= 0 ? openIdx : selectedIndex,
    onSelectIndex: (index) => {
      const sheetId = feedSnapshot().detailId;
      if (sheetId) { step(index - postingIds.indexOf(sheetId)); return; }
      setFeed({ selectedIndex: index, openId: postingIds[index] ?? null });
      ensureVisible(index);
    },
    onAction: (id, action) => {
      if (action === 'save') toggleSave(id);
      else handleAction(id, action === 'apply' ? 'open' : action);
    },
    onSearchFocus: focusHeaderSearch,
    onEscape: handleEscape,
    disabled: filtersOpen || leaving,
  });
  useDialogFocus(sheetRef, sheetOpen);
  useDialogFocus(filtersRef, filtersOpen);
  // Arrows step through postings while the sheet is open; Enter opens the open row.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (leavingRef.current) return;
      const el = document.activeElement as HTMLElement | null;
      if (el && ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName)) return;
      if (e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return;
      const s = feedSnapshot();
      if (s.detailId && e.key === 'ArrowRight') { e.preventDefault(); step(1); }
      if (s.detailId && e.key === 'ArrowLeft') { e.preventDefault(); step(-1); }
      const on = s.detailId ?? s.openId;
      if (on && !filtersOpen && e.key.toLowerCase() === 't' && !s.rawRows.find((row) => row.id === on)?.closed_at) { e.preventDefault(); tailor(on); return; }
      if (!s.detailId && !filtersOpen && e.key === 'Enter' && s.openId && (!el || el === document.body)) {
        e.preventDefault();
        openSheet(s.openId, innerRef.current?.querySelector<HTMLElement>(rowSelector(s.openId)) ?? null);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [step, openSheet, filtersOpen]);
  useEffect(() => {
    if (filtersOpen) requestAnimationFrame(() => filtersRef.current?.querySelector<HTMLElement>('.seg button, button.chip')?.focus({ preventScroll: true }));
  }, [filtersOpen]);

  // ── Labels ─────────────────────────────────────────────────────────────────
  const companyName = companyFilter ? rawRows.find((r) => r.company_slug === companyFilter || companyKey(r.company) === companyFilter)?.company ?? companyFilter : null;
  const chips = activeFilters(filters, companyName);
  const hasAnything = chips.length > 0 || Boolean(search);
  const countLabel = `${shownCount.toLocaleString('en-US')}${newFrom === null ? '' : ' new'} ${shownCount === 1 ? 'role' : 'roles'}`;
  const alreadySaved = hasAnything ? findSaved({ ...filters, search }, saved) : undefined;
  // Counted only for people who look: it reads the whole list again.
  const excluded = useMemo(() => {
    if (!filtersOpen || !profile) return null;
    const counts = new Map<Why, number>();
    for (const { why } of jobsLeftOut(rawRows, profile, { watched })) counts.set(why, (counts.get(why) ?? 0) + 1);
    return [...counts].sort((a, b) => b[1] - a[1]);
  }, [filtersOpen, profile, rawRows, watched]);
  const savedNew = useMemo(() => savedOpen ? new Map(saved.map((item) => [item.id, filterPostings(rawRows, { ...filtersOf(item), newFrom: Date.now() }, { profile, watched, seen }).length])) : null,
    [savedOpen, saved, rawRows, profile, watched, seen]);
  const sheetPosting = detailId ? postings.find((p) => p.id === detailId) ?? rawRows.find((p) => p.id === detailId) ?? null : null;
  // Keep the last posting rendered while the sheet falls back into depth.
  const lastSheetPosting = useRef<PostingRowData | null>(null);
  if (sheetPosting) lastSheetPosting.current = sheetPosting;
  const primed = !detailId && primedId && primedId === openId ? postings.find((p) => p.id === primedId) ?? null : null;
  const shownSheet = sheetPosting ?? primed ?? lastSheetPosting.current;
  const sheetIdx = sheetPosting ? postingIds.indexOf(sheetPosting.id) : -1;
  // Only the arrivals these filters would show: "12 new roles" that can't be seen would be a broken promise.
  const newPostingTotal = useMemo(() => {
    if (!pendingRows) return 0;
    const known = new Set(rawRows.map((row) => row.id));
    return filterPostings(pendingRows.filter((row) => !known.has(row.id)), filters, { profile, watched, seen: NOTHING_SEEN }).length;
  }, [pendingRows, rawRows, filters, profile, watched]);

  // "A little too narrow": find the one filter whose removal brings roles back.
  const narrow = useMemo(() => {
    if (matching.length || !rawRows.length) return null;
    const count = (patch: Partial<FilterState>): number => filterPostings(rawRows, { ...filters, ...patch }, { profile, watched, seen: NOTHING_SEEN }).length;
    const options = [...activeFilters(filters, companyName).map((item) => ({ label: item.label, off: item.off })),
      ...(filters.search ? [{ label: `“${filters.search}”`, off: { search: '' } }] : []),
      ...(viewMode === 'for-you' && !leftOut ? [{ label: 'For you', off: { viewMode: 'all' as const } }] : [])]
      .map((item) => ({ ...item, count: count(item.off as Partial<FilterState>) }));
    return { chips: options.map((o) => o.label), best: options.filter((o) => o.count > 0).sort((a, b) => b.count - a.count)[0] ?? null };
  }, [matching.length, rawRows, filters, profile, watched, companyName, viewMode, leftOut]);
  const picked = (profile?.locations ?? []).filter((place) => !/^(?:us|usa|united states|any|anywhere)$/i.test(place.trim()));
  const [hiddenQuery, setHiddenQuery] = useState('');
  const [hiddenLimit, setHiddenLimit] = useState(HIDDEN_PAGE);
  const hiddenShown = (hidden ?? []).filter((job) => `${job.title} ${job.company}`.toLowerCase().includes(hiddenQuery.trim().toLowerCase()));

  const loading = !loaded || (syncStatus === 'syncing' && rawRows.length === 0);
  let fresh = 0;

  return (
    <div ref={pageRef} className="page page-enter">
      <Panel className={`jobs-panel depth ${layerOpen ? 'behind' : ''}`} aria-label="Jobs" {...(layerOpen && behindInert ? { inert: true } : {})}>
        <div className="list-head">
          <div className="title">
            <h1 className="h1">Jobs</h1>
            <span className="count" aria-live="polite">{loading ? '' : countLabel}</span>
            {match.resume === null && !loading && <Link to="/studio" className="count match-progress match-add">Add your resume to see how well you match</Link>}
            {match.progress && match.progress.total > 300 && <span className="count match-progress" title="Reading each posting against your resume, on this computer">Matching to your resume · {Math.round((100 * match.progress.done) / match.progress.total)}%</span>}
          </div>
          <div className="tools">
            {saved.length > 0 && <div className="saved-wrap">
              <button type="button" className="icb pillbtn" aria-haspopup="menu" aria-expanded={savedOpen} onClick={() => setSavedOpen(!savedOpen)}><Glyph name="search" size={13} />Saved</button>
              {savedOpen && <SavedMenu saved={saved} counts={savedNew} current={alreadySaved?.id} onPick={applySaved} onClose={() => setSavedOpen(false)}
                onManage={() => { setSavedOpen(false); setFiltersOpen(true); }} />}
            </div>}
            <button type="button" className="icb pillbtn" onClick={() => { glide.hide(); setFiltersOpen(true); }} aria-haspopup="dialog" aria-label="Filters"
              style={{ paddingRight: chips.length ? 8 : 18, gap: 10 }}>
              <span>Filters</span>{chips.length > 0 && <span className="badge" key={chips.length}>{chips.length}</span>}
            </button>
          </div>
        </div>
        <div className="jobs-mode-bar" aria-label="Job view">
          {profile && <div className="seg">
            <button type="button" aria-pressed={viewMode === 'for-you' && !leftOut} onClick={() => pickView('for-you')}>For you</button>
            <button type="button" aria-pressed={viewMode === 'all' && !leftOut} onClick={() => pickView('all')}>All jobs</button>
          </div>}
          <button type="button" className="chip bar-chip" aria-pressed={newFrom !== null} onClick={() => refilter({ newFrom: newFrom === null ? Date.now() : null })}
            title="Arrived since you last looked, and not opened yet">New{newCount > 0 && <span className="n tnum">{newCount.toLocaleString('en-US')}</span>}</button>
          {(strongCount > 0 || strongOnly) && <button type="button" className="chip bar-chip" aria-pressed={strongOnly} title="Jobs your resume fits strongly: 70 and up" onClick={() => refilter({ strongOnly: !strongOnly })}>Strong match<span className="n tnum">{strongCount.toLocaleString('en-US')}</span></button>}
          {newFrom !== null && newCount > 0 && <button type="button" className="txt" onClick={() => { const back = markAllSeen(); toast('Everything is marked as seen', 'success', { actions: [{ label: 'Undo', onClick: back }] }); }}>Mark all as seen</button>}
          {chips.map((item) => <button key={item.key} type="button" className="chip bar-chip on" onClick={() => refilter(item.off)} aria-label={`Remove filter: ${item.label}`}>
            <span>{item.label}</span><Glyph name="close" size={9} width={2} /></button>)}
          {chips.length > 1 && <button type="button" className="txt" onClick={clearFilters}>Clear filters</button>}
          {hasAnything && !leftOut && !alreadySaved && <button type="button" className="txt" onClick={() => {
            const item = saveSearch({ ...filters, search }, companyName);
            toast(`Search saved: ${item.name}`, 'success', { duration: 8000, actions: [{ label: 'Alert me', onClick: () => alertOn(item) }, { label: 'Undo', onClick: () => writeSavedSearches(readSavedSearches().filter((other) => other.id !== item.id)) }] });
          }}>Save search</button>}
        </div>
        {companyFilter && companyName && <CompanyBar rows={rawRows} name={companyName} canFit={profile !== null} />}
        <div className="colhead-wrap">
          <div className={`colhead cols jobs-cols${match.resume ? ' with-match' : ''}`}>
            <span>Role</span>{match.resume && <span className="c-match"><button type="button" aria-pressed={matchSort} title={matchSort ? 'Back to the usual order' : 'Best match to your resume first'} onClick={() => { settleNow(); setFeed({ matchSort: !matchSort }); resetListPosition(); }}>Match{matchSort && <Glyph name="down" size={10} />}</button></span>}<span className="c-loc">Location</span><span className="c-pay">Pay</span><span style={{ textAlign: 'right' }}>Posted</span>
          </div>
          <span />
        </div>
        <div className="list-area">
          {pendingRows && newPostingTotal > 0 && <button type="button" className="new-pill" onClick={() => {
            const prev = new Set(postingIds);
            setFeed({ rawRows: feedSnapshot().pendingRows ?? [], pendingRows: null });
            resetListPosition();
            setEntrance({ prev, name: 'rowIn2' });
          }}>
            {newPostingTotal} new {newPostingTotal === 1 ? 'role' : 'roles'} available <span>Show <Glyph name="go" size={12} /></span>
          </button>}
          {loadFailed && !rawRows.length ? <div className="empty" role="alert">
            <h2>Couldn’t load your jobs.</h2>
            <p>Nothing is lost. If this keeps happening, close Nightjar and open it again.</p>
            <div className="acts"><button type="button" className="solid" onClick={bumpReload}>Try again</button></div>
          </div> : loading ? <div className="list-scroll scroll" role="status" aria-label="Loading jobs">
            {Array.from({ length: 10 }, (_, i) => <div className="skel-row" key={i} style={i ? undefined : { borderTop: 0 }}>
              <span className="mark" /><span className="sk" style={{ width: `${String(30 + ((i * 37) % 30))}%` }} /><span className="sk" style={{ width: '12%', marginLeft: 'auto', opacity: 0.6 }} />
            </div>)}
          </div> : postings.length === 0 ? (
            newFrom !== null && matching.length > 0 ? <div className="empty">
              <h2>You’re caught up.</h2>
              <p>You’ve seen everything new{hasAnything ? ' that matches these filters' : profile && viewMode === 'for-you' ? ' that fits you' : ''}. Jobs come in every hour.</p>
              <div className="acts">
                <button type="button" className="ghost" onClick={() => refilter({ newFrom: null })}>{viewMode === 'for-you' && !leftOut ? 'Back to For you' : 'Back to all jobs'}</button>
                <button type="button" className="ghost" onClick={() => refilter({ newFrom: null, postedWithin: 1 })}>Posted in the last 24 hours</button>
              </div>
            </div> : narrow && (hasAnything || viewMode === 'for-you') ? <div className="empty">
              <div className="chips">{narrow.chips.map((label) => <span key={label} className="chip" aria-pressed="true" style={{ display: 'inline-flex', alignItems: 'center' }}>{label}</span>)}</div>
              <h2>A little too narrow.</h2>
              <p>{narrow.best ? `No roles match all of these. Dropping ${narrow.best.label} brings back ${narrow.best.count.toLocaleString('en-US')}.` : 'No roles match these filters right now.'}</p>
              <div className="acts">
                {narrow.best && <button type="button" className="solid" onClick={() => refilter(narrow.best!.off)}>Drop {narrow.best.label}</button>}
                <button type="button" className="ghost" onClick={() => refilter({ ...NO_FILTERS(), viewMode: 'all', search: '', newFrom: null })}>Show all jobs</button>
              </div>
            </div> : <div className="empty">
              <h2>{emptyState.title}</h2>
              <p>{emptyState.detail ?? 'Try another view, or check back after the next update.'}</p>
            </div>
          ) : (
            <div ref={listRef} role="list" aria-label="Job postings" className="list-scroll scroll"
              onScroll={onListScroll} onMouseMove={glide.onMouseMove} onMouseLeave={glide.onMouseLeave}>
              <div ref={innerRef} className="list-inner">
                <div ref={glide.glideRef} className="glide" aria-hidden="true" />
                <div style={{ height: offsetOf(start) }} aria-hidden="true" />
                {postings.slice(start, end).map((posting, offset) => {
                  const index = start + offset;
                  let anim: string | null = null;
                  if (entrance) {
                    if (!entrance.prev) { if (index < 9) anim = `rowIn 200ms var(--out) ${String(index * 16)}ms backwards`; }
                    else if (!entrance.prev.has(posting.id)) anim = `${entrance.name} 220ms var(--out) ${String(Math.min(fresh++, 8) * 20)}ms backwards`;
                  }
                  return <PostingRow key={posting.id} posting={posting} open={posting.id === openId} anim={anim} pop={pop}
                    dataToken={dataToken} fresh={isNew(posting, seen)} viewed={seen.opened.has(posting.id)} note={notes.get(posting.id)} query={deferredSearch} fitOf={fitOf} match={match.resume ? match.fits.get(posting.id) ?? null : undefined}
                    onToggle={toggleRow} onSave={toggleSave} onApply={applyPosting} onTailor={tailor} onHide={hidePosting} onReadFull={openSheet} />;
                })}
                <div style={{ height: Math.max(0, total - offsetOf(end)) }} aria-hidden="true" />
                {newFrom !== null && end === postings.length && <div className="list-end"><span>{newCount ? 'That’s everything new.' : 'You’re caught up.'}</span>
                  <button type="button" className="link" onClick={() => refilter({ newFrom: null })}><span className="u">{viewMode === 'for-you' && !leftOut ? 'Back to For you' : 'Back to all jobs'}</span></button></div>}
              </div>
            </div>
          )}
          <div className="thumb-track" aria-hidden="true"><div ref={listThumb.thumbRef} className="thumb" /></div>
        </div>
      </Panel>

      {layerOpen && <button type="button" className="scrim" aria-label="Close" tabIndex={-1} onClick={() => { if (filtersOpen) setFiltersOpen(false); else closeSheet(); }} />}

      <div className={`ghost-card g2 ${sheetOpen ? 'on' : ''}`} aria-hidden="true" />
      <div className={`ghost-card g1 ${sheetOpen ? 'on' : ''}`} aria-hidden="true" />
      <div ref={shellRef} className="shell" aria-hidden="true"><i className="fill" /><i className="mid" /><i className="cap-t" /><i className="cap-b" /></div>

      <div ref={sheetRef} role="dialog" aria-modal="true" aria-label="Posting" className={`sheet posting-sheet ${sheetOpen ? 'on' : ''} ${sheetMode === 'morph' ? 'morph' : ''}`}
        {...(!sheetOpen ? { inert: true } : {})}>
        <div className="sheet-in">
          <div className="sheet-bar">
            <div>
              <button type="button" className="icb round" onClick={() => step(-1)} disabled={sheetIdx <= 0} aria-label="Previous posting"><Glyph name="prev" size={14} /></button>
              <button type="button" className="icb round" onClick={() => step(1)} disabled={sheetIdx < 0 || sheetIdx >= postingIds.length - 1} aria-label="Next posting"><Glyph name="next" size={14} /></button>
              {reading && shownSheet ? <span className="reading-title fadein">{shownSheet.title}</span> : sheetIdx >= 0 && <span className="dim tnum" style={{ fontSize: 14, marginLeft: 6 }}>{(sheetIdx + 1).toLocaleString('en-US')} of {postingIds.length.toLocaleString('en-US')}</span>}
            </div>
            <div>
              {reading && shownSheet && <Bookmark posting={shownSheet} pop={pop} keyed onToggle={() => toggleSave(shownSheet.id)} />}
              {reading && shownSheet && !shownSheet.closed_at && <button type="button" className="solid sm fadein" onClick={() => applyPosting(shownSheet.id)}>{shownSheet.openings ? 'See openings' : 'Apply'} <Glyph name="ext" size={12} className="ext" /></button>}
              <button type="button" className="icb round" onClick={closeSheet} aria-label="Close posting"><Glyph name="close" size={13} /></button>
            </div>
          </div>
          <div className="sheet-scroll-wrap">
            <div ref={sheetScrollRef} className="sheet-scroll scroll" onScroll={onSheetScroll}>
              {shownSheet && <div key={shownSheet.id} className="sheet-body" style={{ animation: `${sheetAnim} 220ms var(--out) both` }}>
                <JobDetail posting={shownSheet} fitOf={fitOf} quote={sheetOpen ? quote : null} active={sheetOpen} hold={rising} dataToken={dataToken} onAction={handleAction} pop={pop} onSave={() => toggleSave(shownSheet.id)}
                  onCompany={(job) => { closeSheet(); refilter({ ...NO_FILTERS(), viewMode: 'all', search: '', newFrom: null, companyFilter: companyKey(job.company) }); }}
                  onTailor={(job) => tailor(job.id)} />
              </div>}
            </div>
            <div className="thumb-track" aria-hidden="true"><div ref={sheetThumb.thumbRef} className="thumb" /></div>
          </div>
        </div>
      </div>

      <div ref={filtersRef} role="dialog" aria-modal="true" aria-label="Filters" className={`sheet filters-sheet ${filtersOpen ? 'on' : ''}`} {...(!filtersOpen ? { inert: true } : {})}>
        <div className="filters-head">
          <h2 className="sheet-title">Filters</h2>
          <button type="button" className="icb round" onClick={() => setFiltersOpen(false)} aria-label="Close filters"><Glyph name="close" size={13} /></button>
        </div>
        <div className="filters-body scroll">
          {saved.length > 0 && <section style={{ gap: 6 }} aria-label="Saved searches">
            <h3>Saved searches</h3>
            <ul className="hidden-list">{saved.map((item) => <SavedRow key={item.id} item={item} onPick={() => { setFiltersOpen(false); applySaved(item); }} />)}</ul>
          </section>}
          <section>
            <h3>For you</h3>
            {profile ? <>
              <p className="basis">{basisOf(profile)}</p>
              {picked.length > 0 && <div className="switch-row"><span>Leave out jobs outside {picked.join(', ')}</span>
                <button type="button" className="sw" role="switch" aria-checked={profile.only_locations === true} aria-label={`Leave out jobs outside ${picked.join(', ')}`}
                  onClick={() => updateProfile({ only_locations: profile.only_locations ? undefined : true })}><span className="k" /></button></div>}
              {excluded && excluded.length > 0 && <div className="left-out">
                <span className="chip-group-label">Left out. Pick one to see those jobs.</span>
                <div className="chips">{excluded.map(([why, count]) => <button key={why} type="button" className="chip" aria-pressed={leftOut === why}
                  onClick={() => refilter({ leftOut: leftOut === why ? null : why })}>{WHY_LABEL[why]} <span className="n tnum">{count.toLocaleString('en-US')}</span></button>)}</div>
              </div>}
              <Link className="link filter-profile-link" to="/settings#you" onClick={() => setFiltersOpen(false)}>Edit your preferences <Glyph name="go" size={13} /></Link>
            </> : <>
              <p className="dim filter-help">Answer a few questions and Nightjar puts the jobs that fit you first. You can still browse every job.</p>
              <button type="button" className="ghost sm" style={{ alignSelf: 'flex-start' }} onClick={() => { setFiltersOpen(false); beginProfileSetup(); }}>Personalize your jobs</button>
            </>}
          </section>
          <section style={{ gap: 18 }}>
            <h3>Roles</h3>
            {CATEGORY_FILTER_GROUPS.map((group) => <div key={group.label} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <span className="chip-group-label">{group.label}</span>
              <div className="chips">{group.options.map((option) => <button key={option.value} type="button" className="chip"
                aria-pressed={selectedCategories.has(option.value)} onClick={() => toggleIn('selectedCategories', option.value)}>{option.shortLabel}</button>)}</div>
            </div>)}
          </section>
          <section style={{ gap: 12 }}>
            <h3>Fields</h3>
            <div className="chips">{DOMAIN_OPTIONS.map((option) => <button key={option.value} type="button" className="chip"
              aria-pressed={selectedDomains.has(option.value)} onClick={() => toggleIn('selectedDomains', option.value)}>{option.label}</button>)}</div>
          </section>
          <section style={{ gap: 12 }}>
            <h3>Work mode</h3>
            <div className="chips">{MODES.map(([mode, label]) => <button key={mode} type="button" className="chip"
              aria-pressed={selectedModes.has(mode)} onClick={() => toggleIn('selectedModes', mode)}>{label}</button>)}</div>
            {selectedModes.size > 0 && <p className="dim filter-help">Jobs that don’t say are left out while this is on.</p>}
          </section>
          <section style={{ gap: 12 }}>
            <h3>Posted</h3>
            <div className="chips">{POSTED_OPTIONS.map((option) => <button key={option.value} type="button" className="chip" aria-pressed={postedWithin === option.value}
              onClick={() => refilter({ postedWithin: postedWithin === option.value ? null : option.value })}>{option.label}</button>)}</div>
          </section>
          <section style={{ gap: 10 }}>
            <h3>Location</h3>
            <div className="filter-location-row">
              <input className="filter-location" type="search" aria-label="Filter by location" placeholder="City, state or Remote" {...AS_TYPED}
                value={locationFilter} onChange={event => { setFeed({ locationFilter: event.target.value }); resetListPosition(); }} />
              {locationFilter && <button type="button" className="ghost sm" onClick={() => { setFeed({ locationFilter: '' }); resetListPosition(); }}>Clear</button>}
            </div>
          </section>
          {hidden && hidden.length > 0 && <section style={{ gap: 10 }} aria-label="Hidden jobs">
            <h3>Hidden jobs <span className="tnum">{hidden.length}</span></h3>
            {hidden.length > 8 && <input className="filter-location" type="search" aria-label="Search hidden jobs" placeholder="Search hidden jobs" {...AS_TYPED} value={hiddenQuery}
              onChange={(e) => { setHiddenQuery(e.target.value); setHiddenLimit(HIDDEN_PAGE); }} />}
            <ul className="hidden-list">{hiddenShown.slice(0, hiddenLimit).map((job) => <li key={job.id}>
              <span><span className="hidden-title">{job.title}</span> <span className="dim">{job.company}</span></span>
              <button type="button" className="txt" onClick={() => bringBack([job.id])} aria-label={`Show ${job.title} at ${job.company} again`}>Show again</button>
            </li>)}</ul>
            {hiddenShown.length === 0 && <p className="dim filter-help">No hidden job by that name.</p>}
            <div className="chips">
              {hiddenShown.length > hiddenLimit && <button type="button" className="ghost sm" onClick={() => setHiddenLimit(hiddenLimit + HIDDEN_PAGE)}>Show more</button>}
              {hiddenShown.length > 1 && <button type="button" className="ghost sm" onClick={() => bringBack(hiddenShown.map((job) => job.id))}>Show {hiddenQuery.trim() ? `these ${String(hiddenShown.length)}` : 'all'} again</button>}
            </div>
          </section>}
        </div>
        <div className="filters-foot">
          <button type="button" className="txt" style={{ fontSize: 15, color: 'rgba(var(--fg-rgb),.6)' }} disabled={!chips.length}
            onClick={clearFilters}>Clear filters</button>
          <button type="button" className="solid lg" onClick={() => setFiltersOpen(false)}>Show {postings.length.toLocaleString('en-US')} {postings.length === 1 ? 'role' : 'roles'}</button>
        </div>
      </div>
    </div>
  );
}

/** What For you goes by, in the user's own answers. */
function basisOf(profile: Profile): string {
  const roles = CATEGORY_GROUPS.flatMap((group) => group.options).filter((option) => profile.target_categories.includes(option.value)).map((option) => option.label);
  const graduation = /^(\d{4})-(\d\d)/.exec(profile.graduation);
  return [
    roles.length > 4 ? `${roles.slice(0, 3).join(', ')} and ${String(roles.length - 3)} more` : roles.join(', '),
    graduation ? `graduating ${new Date(Number(graduation[1]), Number(graduation[2]) - 1, 1).toLocaleDateString('en-US', { month: 'long', year: 'numeric' })}` : '',
    WORK_AUTH_OPTIONS.find((option) => option.value === profile.work_auth && option.value !== 'other')?.label ?? '',
    profile.locations.join(', '),
  ].filter(Boolean).join(' · ') || 'Add your roles and graduation date in Settings for a better match.';
}

/** Saved searches, one click away. */
function SavedMenu({ saved, counts, current, onPick, onManage, onClose }: { saved: SavedSearch[]; counts: ReadonlyMap<string, number> | null; current: string | undefined;
  onPick: (item: SavedSearch) => void; onManage: () => void; onClose: () => void }): React.ReactNode {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus({ preventScroll: true });
    const away = (e: MouseEvent): void => { if (!(e.target as Element).closest('.saved-wrap')) onClose(); };
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const onKey = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    if (e.key === 'Tab') { onClose(); return; }
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(); ref.current?.parentElement?.querySelector('button')?.focus(); return; }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault(); e.stopPropagation();
    const items = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]')];
    items[(items.indexOf(document.activeElement as HTMLElement) + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus({ preventScroll: true });
  };
  return <div ref={ref} role="menu" aria-label="Saved searches" className="menu saved-menu" onKeyDown={onKey}>
    {saved.map((item) => <button key={item.id} type="button" role="menuitem" tabIndex={-1} className="mi" onClick={() => onPick(item)}>
      <span className="mi-name">{item.name}</span>{(counts?.get(item.id) ?? 0) > 0 ? <span className="n tnum">{counts!.get(item.id)} new</span> : item.id === current ? <Glyph name="check" size={12} width={1.8} /> : null}
    </button>)}
    <button type="button" role="menuitem" tabIndex={-1} className="mi dim" onClick={onManage}><span>Rename or remove</span></button>
  </div>;
}

/** Turns a saved search's alert on, and off again. */
function useSearchAlert(): (item: SavedSearch) => void {
  const { toast } = useToast();
  return useCallback((item) => {
    if (item.alertSince && alertsOn()) { updateSavedSearch(item.id, { alertSince: undefined }); toast(`No more alerts for ${item.name}`); return; }
    void turnOnAlerts().then((problem) => {
      if (problem) { toast(problem, 'info'); return; }
      updateSavedSearch(item.id, { alertSince: new Date().toISOString() });
      toast(`You’ll hear about new jobs for ${item.name}`);
    });
  }, [toast]);
}
function SavedRow({ item, onPick }: { item: SavedSearch; onPick: () => void }): React.ReactNode {
  const [name, setName] = useState(item.name);
  useEffect(() => setName(item.name), [item.name]);
  const toggleAlert = useSearchAlert();
  const alerting = useAlertsOn() && item.alertSince !== undefined;
  const { toast } = useToast();
  return <li className="saved-row">
    <input className="filter-location" aria-label={`Name of saved search ${item.name}`} {...AS_TYPED} value={name} maxLength={60} onChange={(e) => setName(e.target.value)}
      onBlur={() => { if (name.trim() && name.trim() !== item.name) updateSavedSearch(item.id, { name }); else setName(item.name); }}
      onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} />
    <span className="saved-acts">
      <button type="button" className="txt" onClick={onPick}>Show</button>
      <button type="button" className="txt" aria-pressed={alerting} aria-label={`Alerts for ${item.name}`} onClick={() => toggleAlert(item)}>{alerting ? 'Alerts on' : 'Alert me'}</button>
      <button type="button" className="txt" aria-label={`Remove saved search ${item.name}`} onClick={() => {
        const before = readSavedSearches();
        writeSavedSearches(before.filter((other) => other.id !== item.id));
        toast(`Removed ${item.name}`, 'success', { actions: [{ label: 'Undo', onClick: () => writeSavedSearches(before) }] });
      }}>Remove</button>
    </span>
  </li>;
}
