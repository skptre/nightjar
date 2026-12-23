import { JobDetail } from '@/components/JobDetail';
import { AS_TYPED } from '@/lib/input';
import { forYou } from '@/match/match';
import { useWatchedKeys } from '@/hooks/useWatchlist';
import { Glyph } from '@/components/Icon';
import { hiddenJobs, saveJob, markJobApplied, showAgain, type HiddenJob } from './job-actions';
import { DOMAIN_OPTIONS, matchesRoleSelection } from '@/classify/role-taxonomy';
import {
  useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore,
} from 'react';
import { useDatabase } from '@/providers/DatabaseProvider';
import { useProfile } from '@/providers/ProfileProvider';
import { useSync } from '@/providers/SyncProvider';
import { useKeyboard } from '@/hooks/useKeyboard';
import { useDialogFocus } from '@/hooks/useDialogFocus';
import { MODE_LABEL, type WorkMode } from '@/details/highlights';
import { removeApplication, restoreRemovedApplication } from '@/outcomes/outcome-service';
import { useDensity } from '@/hooks/useAppearance';
import { openExternal } from '@/lib/platform';
import { locationMatches } from '@/lib/location';
import { companyKey } from '@/lib/company-key';
import { Link } from 'react-router-dom';
import { focusHeaderSearch } from '@/lib/search';
import { useToast } from '@/components/Toast';
import { Panel } from '@/motion/Panel';
import {
  afterRender, animateScroll, playFlip, snapshotRows, tiltRows, useGlide, useLayer, useScrollThumb,
} from '@/motion/motion';
import type { Profile } from '@/profile/types';
import { isTracked, PostingRow, workMode, type BookmarkPop, type PostingAction, type PostingRowData } from './PostingRow';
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

type FilterState = Pick<FeedState, 'viewMode' | 'selectedCategories' | 'selectedDomains' | 'selectedModes' | 'companyFilter' | 'locationFilter'> & { search: string };

function filterPostings(rows: PostingRowData[], f: FilterState, profile: Profile | null, watched: ReadonlySet<string>): PostingRowData[] {
  const query = f.search.trim().toLowerCase();
  // For you starts from the jobs that suit the profile, best first. Roles picked in Filters replace the profile's.
  const from = f.viewMode === 'for-you' && profile
    ? forYou(rows, profile, { watched, anyRole: f.selectedCategories.size > 0 }).map((item) => item.posting) : rows;
  return from.filter((posting) => {
    // A company filter is a slug, or a company key that covers all of a company's slugs.
    if (f.companyFilter && posting.company_slug !== f.companyFilter && companyKey(posting.company) !== f.companyFilter) return false;
    if (!locationMatches(f.locationFilter, posting.locations, posting.location)) return false;
    if (f.selectedModes.size) {
      const mode = workMode(posting);
      if (!mode || !f.selectedModes.has(mode)) return false;
    }
    if (!matchesRoleSelection(posting.category_tags, posting.domain_tags ?? [], f.selectedCategories, f.selectedDomains)) return false;
    return !query || posting.title.toLowerCase().includes(query) || posting.company.toLowerCase().includes(query);
  });
}

const MODES = Object.entries(MODE_LABEL) as [WorkMode, string][];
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
  const { profile, beginProfileSetup } = useProfile();
  const { clearNewPostingCount, status: syncStatus, lastSyncedAt, dataRevision } = useSync();
  const dataToken = dataRevision ?? lastSyncedAt;
  const watched = useWatchedKeys();
  const feed = useSyncExternalStore(feedSubscribe, feedSnapshot);
  const {
    rawRows, pendingRows, loaded, viewMode, selectedCategories, selectedDomains, selectedModes,
    search, locationFilter, companyFilter, detailId, openId, selectedIndex,
  } = feed;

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
  useEffect(() => {
    let left = false;
    // Render imported rows immediately. SyncManager refreshes classification in
    // the background and publishes another signature when it finishes.
    loadFeed(db, loadSignature).catch((error: unknown) => {
      console.error('[nightjar] job list failed to load:', error);
      if (!left) toast('Could not load your jobs. Please reopen this page.', 'error');
    });
    return () => { left = true; };
  }, [db, loadSignature, toast]);

  const postings = useMemo(
    () => filterPostings(rawRows, { viewMode, selectedCategories, selectedDomains, selectedModes, companyFilter, locationFilter, search: deferredSearch }, profile, watched),
    [rawRows, watched, deferredSearch, selectedCategories, selectedDomains, selectedModes, viewMode, profile, companyFilter, locationFilter],
  );
  const postingIds = useMemo(() => postings.map((posting) => posting.id), [postings]);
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
  const clearFilters = (): void => refilter({ viewMode: 'all', selectedCategories: new Set(), selectedDomains: new Set(), selectedModes: new Set(), locationFilter: '', search: '', companyFilter: null });

  // ── Actions ────────────────────────────────────────────────────────────────
  // Jobs the user hid, listed in Filters so none is gone for good.
  const [hidden, setHidden] = useState<HiddenJob[] | null>(null);
  const loadHidden = useCallback((): void => { void hiddenJobs(db).then(setHidden).catch(() => setHidden(null)); }, [db]);
  useEffect(() => { if (filtersOpen) loadHidden(); }, [filtersOpen, loadHidden]);
  const bringBack = useCallback((ids: string[]): void => {
    void showAgain(db, ids).then(() => { revealNextLoad(); bumpReload(); loadHidden(); })
      .catch(() => toast('Could not bring that back. Please try again.', 'error'));
  }, [db, bumpReload, loadHidden, toast]);

  const handleAction = useCallback((id: string, action: PostingAction): void => {
    const posting = rawRows.find((candidate) => candidate.id === id);
    if (!posting) return;
    const now = new Date().toISOString();
    if (action === 'open') {
      void openExternal(posting.url).then((opened) => { if (!opened) toast('Could not open this job link.', 'error'); });
      return;
    }
    if (action === 'save' || action === 'apply') {
      void (action === 'save' ? saveJob(db, id) : markJobApplied(db, id)).then(() => {
        bumpReload();
        toast(action === 'save' ? 'Saved to your tracker' : 'Application recorded', 'success',
          action === 'apply' ? { dot: 'var(--st-applied)' } : {});
      }).catch(() => toast('Could not save this change. Please try again.', 'error'));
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
    }).catch(() => { revealNextLoad(); bumpReload(); toast('Could not hide this job. Please try again.', 'error'); });
  }, [db, rawRows, toast, bumpReload, bringBack]);
  const hidePosting = useCallback((id: string): void => handleAction(id, 'skip'), [handleAction]);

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
    // Show the new state right away; the reload confirms it.
    setFeed({ rawRows: feedSnapshot().rawRows.map((row) => row.id === id ? { ...row, application_status: on ? 'saved' : null } : row) });
    // Un-saving takes the job's notes and dates with it, so Undo has to bring those back too.
    const write = on ? saveJob(db, id).then(() => null) : removeApplication(db, id);
    void write.then((removed) => {
      bumpReload();
      toast(on ? 'Saved to your tracker' : 'Removed from your tracker', 'success', removed ? {
        actions: [{ label: 'Undo', onClick: () => {
          void restoreRemovedApplication(db, removed).then(bumpReload)
            .catch(() => toast('Could not bring that back. Please try again.', 'error'));
        } }],
      } : {});
    }).catch(() => { bumpReload(); toast('Could not save this change. Please try again.', 'error'); });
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
  const openSheet = useCallback((id: string, row: HTMLElement | null): void => {
    const morphed = morphFrom(row);
    glide.hide();
    setSheetMode(morphed ? 'morph' : 'depth');
    setRising(morphed && primedRef.current !== id);
    setSheetAnim((a) => (a === 'fwdA' ? 'fwdB' : 'fwdA'));
    setFeed({ detailId: id, openId: id });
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
    setFeed({ detailId: postingIds[n]!, openId: postingIds[n]!, selectedIndex: n });
    afterRender(runCenter);
  }, [postingIds, runCenter]);
  useEffect(() => { sheetScrollRef.current?.scrollTo?.(0, 0); setReading(false); }, [detailId]);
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
    if (feedSnapshot().detailId) { closeSheet(); return; }
    if (filtersOpen) { setFiltersOpen(false); return; }
    if (feedSnapshot().openId) setFeed({ openId: null });
  }, [filtersOpen, closeSheet]);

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
    disabled: filtersOpen,
  });
  useDialogFocus(sheetRef, sheetOpen);
  useDialogFocus(filtersRef, filtersOpen);
  // Arrows step through postings while the sheet is open; Enter opens the open row.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const el = document.activeElement as HTMLElement | null;
      if (el && ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName)) return;
      if (e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return;
      const s = feedSnapshot();
      if (s.detailId && e.key === 'ArrowRight') { e.preventDefault(); step(1); }
      if (s.detailId && e.key === 'ArrowLeft') { e.preventDefault(); step(-1); }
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
  const summary = [
    ...CATEGORY_OPTIONS.filter((o) => selectedCategories.has(o.value)).map((o) => o.shortLabel),
    ...DOMAIN_OPTIONS.filter((o) => selectedDomains.has(o.value)).map((o) => o.label),
    ...MODES.filter(([mode]) => selectedModes.has(mode)).map(([, label]) => label),
  ];
  const companyName = companyFilter ? rawRows.find((r) => r.company_slug === companyFilter || companyKey(r.company) === companyFilter)?.company ?? companyFilter : null;
  const nFilters = selectedCategories.size + selectedDomains.size + selectedModes.size + (companyFilter ? 1 : 0) + (locationFilter.trim() ? 1 : 0) + (viewMode === 'for-you' ? 1 : 0);
  const hasAnything = nFilters > 0 || Boolean(search);
  const countLabel = `${shownCount.toLocaleString('en-US')} ${shownCount === 1 ? 'role' : 'roles'}`
    + (companyName ? ` at ${companyName}` : '') + (summary.length ? ` · ${summary.join(', ')}` : '');
  const sheetPosting = detailId ? postings.find((p) => p.id === detailId) ?? rawRows.find((p) => p.id === detailId) ?? null : null;
  // Keep the last posting rendered while the sheet falls back into depth.
  const lastSheetPosting = useRef<PostingRowData | null>(null);
  if (sheetPosting) lastSheetPosting.current = sheetPosting;
  const primed = !detailId && primedId && primedId === openId ? postings.find((p) => p.id === primedId) ?? null : null;
  const shownSheet = sheetPosting ?? primed ?? lastSheetPosting.current;
  const sheetIdx = sheetPosting ? postingIds.indexOf(sheetPosting.id) : -1;
  const newPostingTotal = pendingRows ? pendingRows.length - rawRows.length : 0;

  // "A little too narrow": find the one filter whose removal brings roles back.
  const narrow = useMemo(() => {
    if (postings.length || !rawRows.length) return null;
    const base: FilterState = { viewMode, selectedCategories, selectedDomains, selectedModes, companyFilter, locationFilter, search };
    const options: { label: string; patch: Partial<FeedState>; count: number }[] = [];
    const tryPatch = (label: string, patch: Partial<FeedState> & Partial<FilterState>): void => {
      options.push({ label, patch, count: filterPostings(rawRows, { ...base, ...patch } as FilterState, profile, watched).length });
    };
    for (const value of selectedCategories) {
      const next = new Set(selectedCategories); next.delete(value);
      tryPatch(CATEGORY_OPTIONS.find((o) => o.value === value)?.shortLabel ?? value, { selectedCategories: next });
    }
    for (const value of selectedDomains) {
      const next = new Set(selectedDomains); next.delete(value);
      tryPatch(DOMAIN_OPTIONS.find((o) => o.value === value)?.label ?? value, { selectedDomains: next });
    }
    for (const mode of selectedModes) {
      const next = new Set(selectedModes); next.delete(mode);
      tryPatch(MODE_LABEL[mode], { selectedModes: next });
    }
    if (companyFilter) tryPatch(companyName ?? 'the company', { companyFilter: null });
    if (locationFilter.trim()) tryPatch(`Location: ${locationFilter.trim()}`, { locationFilter: '' });
    if (search) tryPatch(`“${search}”`, { search: '' });
    if (viewMode === 'for-you') tryPatch('For you', { viewMode: 'all' });
    const best = options.filter((o) => o.count > 0).sort((a, b) => b.count - a.count)[0] ?? null;
    return { chips: options.map((o) => o.label), best };
  }, [postings.length, rawRows, watched, selectedCategories, selectedDomains, selectedModes, companyFilter, locationFilter, search, viewMode, profile, companyName]);

  const loading = !loaded || (syncStatus === 'syncing' && rawRows.length === 0);
  let fresh = 0;

  return (
    <div ref={pageRef} className="page page-enter">
      <Panel className={`jobs-panel depth ${layerOpen ? 'behind' : ''}`} aria-label="Jobs" {...(layerOpen && behindInert ? { inert: true } : {})}>
        <div className="list-head">
          <div className="title">
            <h1 className="h1">Jobs</h1>
            <span className="count" aria-live="polite">{loading ? '' : countLabel}</span>
          </div>
          <div className="tools">
            {hasAnything && <button type="button" className="txt" onClick={clearFilters}>Show all jobs</button>}
            <button type="button" className="icb pillbtn" onClick={() => { glide.hide(); setFiltersOpen(true); }} aria-haspopup="dialog" aria-label="Filters"
              style={{ paddingRight: nFilters ? 8 : 18, gap: 10 }}>
              <span>Filters</span>{nFilters > 0 && <span className="badge" key={nFilters}>{nFilters}</span>}
            </button>
          </div>
        </div>
        {profile && <div className="jobs-mode-bar" aria-label="Job view">
          <div className="seg">
            <button type="button" aria-pressed={viewMode === 'for-you'} onClick={() => refilter({ viewMode: 'for-you' })}>For you</button>
            <button type="button" aria-pressed={viewMode === 'all'} onClick={() => refilter({ viewMode: 'all' })}>All jobs</button>
          </div>
        </div>}
        <div className="colhead-wrap">
          <div className="colhead cols jobs-cols">
            <span>Role</span><span className="c-loc">Location</span><span className="c-pay">Pay</span><span style={{ textAlign: 'right' }}>Posted</span>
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
          {loading ? <div className="list-scroll scroll" role="status" aria-label="Loading jobs">
            {Array.from({ length: 10 }, (_, i) => <div className="skel-row" key={i} style={i ? undefined : { borderTop: 0 }}>
              <span className="mark" /><span className="sk" style={{ width: `${String(30 + ((i * 37) % 30))}%` }} /><span className="sk" style={{ width: '12%', marginLeft: 'auto', opacity: 0.6 }} />
            </div>)}
          </div> : postings.length === 0 ? (
            narrow && hasAnything ? <div className="empty">
              <div className="chips">{narrow.chips.map((label) => <span key={label} className="chip" aria-pressed="true" style={{ display: 'inline-flex', alignItems: 'center' }}>{label}</span>)}</div>
              <h2>A little too narrow.</h2>
              <p>{narrow.best ? `No roles match all of these. Dropping ${narrow.best.label} brings back ${narrow.best.count.toLocaleString('en-US')}.` : 'No roles match these filters right now.'}</p>
              <div className="acts">
                {narrow.best && <button type="button" className="solid" onClick={() => refilter(narrow.best!.patch)}>Drop {narrow.best.label}</button>}
                <button type="button" className="ghost" onClick={clearFilters}>Show all jobs</button>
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
                    dataToken={dataToken} onToggle={toggleRow} onSave={toggleSave} onApply={applyPosting} onHide={hidePosting} onReadFull={openSheet} />;
                })}
                <div style={{ height: Math.max(0, total - offsetOf(end)) }} aria-hidden="true" />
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
              {reading && shownSheet && <button type="button" className="solid sm fadein" onClick={() => applyPosting(shownSheet.id)}>Apply <Glyph name="ext" size={12} className="ext" /></button>}
              <button type="button" className="icb round" onClick={closeSheet} aria-label="Close posting"><Glyph name="close" size={13} /></button>
            </div>
          </div>
          <div className="sheet-scroll-wrap">
            <div ref={sheetScrollRef} className="sheet-scroll scroll" onScroll={onSheetScroll}>
              {shownSheet && <div key={shownSheet.id} className="sheet-body" style={{ animation: `${sheetAnim} 220ms var(--out) both` }}>
                <JobDetail posting={shownSheet} active={sheetOpen} hold={rising} dataToken={dataToken} onAction={handleAction} pop={pop} onSave={() => toggleSave(shownSheet.id)} />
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
          {profile ? <section>
            <h3>Your profile</h3>
            <Link className="link filter-profile-link" to="/settings#you" onClick={() => setFiltersOpen(false)}>Edit your preferences <Glyph name="go" size={13} /></Link>
          </section> : <section>
            <h3>For you</h3>
            <p className="dim filter-help">Answer a few questions and Nightjar puts the jobs that fit you first. You can still browse every job.</p>
            <button type="button" className="ghost sm" style={{ alignSelf: 'flex-start' }} onClick={() => { setFiltersOpen(false); beginProfileSetup(); }}>Personalize your jobs</button>
          </section>}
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
            <ul className="hidden-list">{hidden.slice(0, 100).map((job) => <li key={job.id}>
              <span><span className="hidden-title">{job.title}</span> <span className="dim">{job.company}</span></span>
              <button type="button" className="txt" onClick={() => bringBack([job.id])} aria-label={`Show ${job.title} at ${job.company} again`}>Show again</button>
            </li>)}</ul>
            {hidden.length > 1 && <button type="button" className="ghost sm" style={{ alignSelf: 'flex-start' }} onClick={() => bringBack(hidden.map((job) => job.id))}>Show all again</button>}
          </section>}
        </div>
        <div className="filters-foot">
          <button type="button" className="txt" style={{ fontSize: 15, color: 'rgba(var(--fg-rgb),.6)' }} disabled={!hasAnything}
            onClick={clearFilters}>Reset all</button>
          <button type="button" className="solid lg" onClick={() => setFiltersOpen(false)}>Show {postings.length.toLocaleString('en-US')} {postings.length === 1 ? 'role' : 'roles'}</button>
        </div>
      </div>
    </div>
  );
}
