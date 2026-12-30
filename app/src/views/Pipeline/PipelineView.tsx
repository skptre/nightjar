import { CompanyMark } from '@/components/CompanyMark';
import { AS_TYPED } from '@/lib/input';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { findResume, matchAll, useMatch } from '@/match/match-store';
import { useDatabase } from '@/providers/DatabaseProvider';
import { useToast } from '@/components/Toast';
import { Glyph } from '@/components/Icon';
import { DateField, NotesField, TextField } from '@/components/SavedFields';
import { DescriptionBlocks } from '@/components/JobDetail';
import { ImportSheet } from '@/import/ImportSheet';
import { onTrackerFile, takeTrackerFile } from '@/lib/file-drop';
import { OutcomeDialog } from '@/outcomes/OutcomeDialog';
import {
  annotateLatestOutcome, removeApplication, restoreApplicationStatus, restoreRemovedApplication, snapshotApplicationStatus,
  stageEvent, stageHistory, transitionApplicationStatus, updateManualApplication, type StageEvent,
} from '@/outcomes/outcome-service';
import { statusNeedsOutcomePrompt, type OutcomeDetails, type PipelineStatus } from '@/outcomes/types';
import { useDialogFocus } from '@/hooks/useDialogFocus';
import { isReadable, pruneHeadings } from '@/details/format';
import { useJobDetails } from '@/details/useJobDetails';
import { dayOf } from '@/lib/dates';
import { calendarEntries, calendarFile } from '@/export/calendar';
import { saveFile, savedName } from '@/export/file-save';
import { CompareSheet } from './CompareSheet';
import { Prepare } from './Prepare';
import { postingChanges, type ShownChange } from '@/sync/posting-changes';
import { openExternal } from '@/lib/platform';
import { noteApplyOpened } from '@/lib/apply-return';
import { setTrackerQuery, trackerQuerySnapshot, useTrackerQuery } from '@/lib/search';
import { Panel } from '@/motion/Panel';
import { afterRender, playFlip, snapshotRows, tilt, useGlide, useLayer } from '@/motion/motion';
import type { PostingRowData } from '@/views/Feed/PostingRow';
import { trackerChanged } from '@/views/Feed/feed-store';
import { nextDate, relativeDue, shortDate, realSteps, stageOf, stepWords, STAGES, TONE_DOT, toastDot } from './stages';

type Tab = 'All' | 'Saved' | 'Active' | 'Offer' | 'Closed';
const TABS: { tab: Tab; test: (status: string) => boolean }[] = [
  { tab: 'All', test: () => true },
  { tab: 'Saved', test: (s) => s === 'saved' },
  { tab: 'Active', test: (s) => ['applied', 'oa', 'phone', 'onsite'].includes(s) },
  { tab: 'Offer', test: (s) => s === 'offer' },
  { tab: 'Closed', test: (s) => ['rejected', 'ghosted'].includes(s) },
];
const MENU_H = STAGES.length * 40 + 12;
/** Rows drawn at first, and added each time the list nears its end. */
const PAGE = 120;
type EditableField = 'notes' | 'applied_at' | 'next_action' | 'next_action_at' | 'deadline';
const dueOf = (row: Row): string => nextDate(row)?.at ?? '';
/** What the row's date is for, in the user's words when they gave some. */
const stepOf = (row: Row): string | null => nextDate(row)?.kind === 'deadline' ? 'Apply before it closes' : row.next_action;
const isManual = (row: Row): boolean => row.id.startsWith('local-');
const byId = (id: string): string => `[data-id="${id.replace(/["\\]/g, '\\$&')}"]`;

interface Row {
  id: string; data: string; company: string; title: string; url: string; closed_at: string | null;
  status: PipelineStatus; applied_at: string | null; next_action: string | null;
  next_action_at: string | null; deadline: string | null; notes: string | null;
  interview_count: number; offer_count: number;
}

export function PipelineView(): React.ReactNode {
  const { db } = useDatabase();
  const match = useMatch();
  const { toast } = useToast();
  const query = useTrackerQuery();
  const [rows, setRows] = useState<Row[]>([]);
  // Score the jobs in the tracker against the resume, so the next one to apply to stands out.
  useEffect(() => { if (match.resume === undefined) void findResume(db); }, [db, match.resume]);
  useEffect(() => { if (match.resume && rows.length) void matchAll(db, rows.filter((r) => !r.closed_at).map((r) => ({ id: r.id, title: r.title }))); }, [db, match.resume, rows]);
  const [loading, setLoading] = useState(true);
  const [revision, setRevision] = useState(0);
  const [failed, setFailed] = useState(false);
  const [tab, setTab] = useState<Tab>(() => {
    const view = new URLSearchParams(window.location.search).get('view');
    return TABS.find(t => t.tab.toLowerCase() === view)?.tab ?? 'All';
  });
  const [sort, setSort] = useState<'recent' | 'company' | 'due'>('recent');
  const [expanded, setExpanded] = useState<string | null>(() => new URLSearchParams(window.location.search).get('job'));
  const [menu, setMenu] = useState<{ id: string; x: number; y: number; up: boolean } | null>(null);
  const [bump, setBump] = useState<{ id: string; n: number } | null>(null);
  const [adding, setAdding] = useState(false);
  const [importing, setImporting] = useState(() => new URLSearchParams(window.location.search).has('import'));
  // A tracker file dropped on the window opens the import with it.
  const [dropped, setDropped] = useState<File | null>(null);
  useEffect(() => {
    const take = (): void => { const file = takeTrackerFile(); if (file) { setDropped(file); setImporting(true); } };
    take();
    return onTrackerFile(take);
  }, []);
  const [editing, setEditing] = useState<Row | null>(null);
  const [limit, setLimit] = useState(PAGE);
  const [outcome, setOutcome] = useState<{ row: Row; status: PipelineStatus } | null>(null);
  const lastOutcome = useRef<{ row: Row; status: PipelineStatus } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [entrance, setEntrance] = useState<{ prev: Set<string> | null; name: string } | null>({ prev: null, name: 'rowIn' });
  const panelRef = useRef<HTMLElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const tabsRef = useRef<HTMLDivElement>(null);
  const segiRef = useRef<HTMLSpanElement>(null);
  const segFrom = useRef<{ x: number; w: number } | null>(null);
  const flipSnap = useRef<Map<string, number> | null>(null);
  const glide = useGlide();
  const formOpen = adding || editing !== null;
  const [comparing, setComparing] = useState<{ first: string | null } | null>(null);
  const openCompare = useCallback((id: string): void => setComparing({ first: id }), []);
  const closeCompare = useCallback((): void => setComparing(null), []);
  const comparable = useMemo(() => rows.filter(row => row.status === 'saved' && !row.closed_at && !isManual(row)), [rows]);
  const layerOpen = formOpen || importing || outcome !== null || comparing !== null;
  useLayer(layerOpen);
  if (outcome) lastOutcome.current = outcome;
  /** Reread the tracker, and let Home and Jobs know. */
  const refresh = useCallback((statuses?: Record<string, string | null>): void => { setRevision(n => n + 1); trackerChanged(statuses); }, []);

  useEffect(() => {
    let cancelled = false;
    void db.query<Row>(`SELECT p.id,p.data,p.closed_at,a.status,a.applied_at,a.next_action,a.next_action_at,a.deadline,a.notes,
      (SELECT COUNT(*) FROM application_outcome_events e WHERE e.posting_id=p.id AND e.outcome='interview') AS interview_count,
      (SELECT COUNT(*) FROM application_outcome_events e WHERE e.posting_id=p.id AND e.outcome='offer') AS offer_count
      FROM applications a INNER JOIN postings_cache p ON p.id=a.posting_id
      WHERE a.status NOT IN ('new','skipped') ORDER BY a.created_at DESC, p.id`).then(result => {
        if (cancelled) return;
        setFailed(false);
        setRows(result.flatMap(row => {
          try { const data = JSON.parse(row.data) as Record<string, string>;
            return [{ ...row, company: data.company ?? '', title: data.title ?? '', url: data.url ?? '' }];
          } catch { return []; }
        })); setLoading(false);
      }).catch(() => { if (!cancelled) { setFailed(true); setLoading(false); } });
    return () => { cancelled = true; };
  }, [db, revision]);
  useEffect(() => {
    if (!entrance) return;
    const timer = setTimeout(() => setEntrance(null), 500);
    return () => clearTimeout(timer);
  }, [entrance]);
  // A link from Home lands on its application, opened and in view, whatever was being searched before.
  const scrollTo = useRef<string | null>(expanded);
  useLayoutEffect(() => { if (scrollTo.current && trackerQuerySnapshot()) setTrackerQuery(''); }, []);

  const searched = useMemo(() => rows.filter(row => `${row.company} ${row.title}`.toLowerCase().includes(query.trim().toLowerCase())), [rows, query]);
  const filtered = useMemo(() => searched.filter(row => TABS.find(t => t.tab === tab)!.test(row.status))
    .sort((a, b) => sort === 'company' ? a.company.localeCompare(b.company)
      : sort === 'due' ? (dueOf(a) || '9999').localeCompare(dueOf(b) || '9999') : 0), [searched, tab, sort]);
  const upcoming = useMemo(() => rows.filter(row => dueOf(row))
    .sort((a, b) => dueOf(a).localeCompare(dueOf(b))).slice(0, 3), [rows]);
  // Draw a long list a page at a time; the row being opened is always included.
  const expandedIndex = expanded ? filtered.findIndex(row => row.id === expanded) : -1;
  const shown = filtered.slice(0, Math.max(limit, expandedIndex + 20));
  useEffect(() => {
    const id = scrollTo.current;
    if (!id || loading || expandedIndex < 0) return;
    scrollTo.current = null;
    requestAnimationFrame(() => listRef.current?.querySelector(byId(id))?.scrollIntoView?.({ block: 'center', behavior: 'smooth' }));
  }, [loading, expandedIndex]);

  const update = useCallback(async (id: string, field: EditableField, value: string): Promise<boolean> => {
    try {
      await db.run(`UPDATE applications SET ${field}=?, updated_at=? WHERE posting_id=?`, [value || null, new Date().toISOString(), id]);
      setRows(current => current.map(row => row.id === id ? { ...row, [field]: value || null } : row));
      return true;
    } catch { toast('Couldn’t save your change. It’s still here, so you can try again.', 'error'); return false; }
  }, [db, toast]);

  const remove = useCallback(async (row: Row): Promise<void> => {
    try {
      const removed = await removeApplication(db, row.id);
      setExpanded(null);
      setRows(current => current.filter(r => r.id !== row.id));
      trackerChanged({ [row.id]: null });
      toast(`Removed ${row.company} from your tracker`, 'success', { duration: 8000, actions: [{ label: 'Undo', onClick: () => {
        void restoreRemovedApplication(db, removed).then(() => { refresh({ [row.id]: row.status }); toast(`${row.company} is back in your tracker`); })
          .catch(() => toast('Couldn’t bring that back. Please try again.', 'error'));
      } }] });
    } catch { toast('Couldn’t remove this application. Please try again.', 'error'); }
  }, [db, toast, refresh]);
  const toggle = useCallback((id: string): void => { glide.hide(); setExpanded(current => current === id ? null : id); }, [glide]);

  /** Tab change: the indicator travels to the new tab, rows that stay slide into place. */
  const pickTab = (next: Tab): void => {
    if (next === tab) return;
    const cur = tabsRef.current?.querySelector<HTMLElement>('[aria-pressed="true"]');
    segFrom.current = cur ? { x: cur.offsetLeft, w: cur.offsetWidth } : null;
    flipSnap.current = snapshotRows(listRef.current, '.trow');
    // A shorter list left scrolled down stays blank on a Mac until the next scroll.
    if (listRef.current) listRef.current.scrollTop = 0;
    glide.hide();
    setMenu(null);
    setLimit(PAGE);
    setEntrance(e => ({ prev: new Set(filtered.map(r => r.id)), name: e?.name === 'rowIn' ? 'rowIn2' : 'rowIn' }));
    setTab(next);
    afterRender(() => { if (flipSnap.current && playFlip(listRef.current, '.trow', flipSnap.current, 300)) flipSnap.current = null; });
  };
  useLayoutEffect(() => { if (listRef.current) listRef.current.scrollTop = 0; }, [query]);
  useLayoutEffect(() => {
    const from = segFrom.current, c = tabsRef.current, i = segiRef.current;
    const b = c?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (!from || !c || !i || !b || !b.offsetWidth) return;
    segFrom.current = null;
    i.style.transition = 'none';
    i.style.transform = `translateX(${String(from.x)}px)`;
    i.style.width = `${String(from.w)}px`;
    i.style.opacity = '1';
    c.classList.add('sliding');
    void i.getBoundingClientRect();
    i.style.transition = 'transform 220ms var(--out), width 220ms var(--out)';
    i.style.transform = `translateX(${String(b.offsetLeft)}px)`;
    i.style.width = `${String(b.offsetWidth)}px`;
    const timer = setTimeout(() => { c.classList.remove('sliding'); i.style.opacity = '0'; }, 230);
    return () => clearTimeout(timer);
  }, [tab]);

  /** The stage menu lives at panel level, under its pill (or above it near the bottom). */
  const menuFrom = useRef<HTMLElement | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const closeMenu = useCallback((focus = true): void => {
    setMenu(null);
    if (focus) menuFrom.current?.focus({ preventScroll: true });
  }, []);
  const toggleMenu = useCallback((e: React.MouseEvent<HTMLElement>, id: string): void => {
    e.stopPropagation();
    const panel = panelRef.current;
    if (!panel || menuFrom.current?.getAttribute('aria-expanded') === 'true' && menuFrom.current === e.currentTarget) { setMenu(null); return; }
    menuFrom.current = e.currentTarget;
    const pr = e.currentTarget.getBoundingClientRect(), mr = panel.getBoundingClientRect();
    let y = pr.bottom - mr.top + 8;
    const up = panel.offsetHeight > 0 && y + MENU_H > panel.offsetHeight - 12;
    if (up) y = pr.top - mr.top - 8 - MENU_H;
    setMenu({ id, x: pr.left - mr.left, y: Math.max(8, y), up });
  }, []);
  // The menu opens on the current stage and follows the arrow keys.
  const menuId = menu?.id;
  useLayoutEffect(() => {
    if (menuId) menuRef.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus({ preventScroll: true });
  }, [menuId]);
  const onMenuKey = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); e.stopPropagation(); closeMenu(); return; }
    const items = [...e.currentTarget.querySelectorAll<HTMLElement>('[role="menuitemradio"]')];
    const at = items.indexOf(document.activeElement as HTMLElement);
    const next = e.key === 'ArrowDown' ? (at + 1) % items.length : e.key === 'ArrowUp' ? (at - 1 + items.length) % items.length
      : e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1
        : e.key.length === 1 && /\S/.test(e.key) ? items.findIndex((item, i) => i !== at && item.textContent?.toLowerCase().startsWith(e.key.toLowerCase())) : -1;
    if (next < 0) return;
    e.preventDefault();
    items[next]?.focus({ preventScroll: true });
  };

  /** Stage changes apply at once; the toast offers Undo, and notes for outcomes worth keeping. */
  const pickStage = async (row: Row, status: PipelineStatus): Promise<void> => {
    closeMenu();
    if (row.status === status || busy) return;
    setBusy(true); setError(null);
    try {
      const snapshot = await snapshotApplicationStatus(db, row.id);
      await transitionApplicationStatus(db, row.id, status);
      setBump(b => ({ id: row.id, n: (b?.n ?? 0) + 1 }));
      setRows(current => current.map(r => r.id === row.id ? { ...r, status } : r));
      refresh({ [row.id]: status });
      toast(`${row.company} moved to ${stageOf(status).label}`, 'success', {
        dot: toastDot(status),
        actions: [
          ...(statusNeedsOutcomePrompt(status) ? [{ label: 'Add notes', onClick: () => setOutcome({ row, status }) }] : []),
          { label: 'Undo', onClick: () => {
            void restoreApplicationStatus(db, snapshot).then(() => {
              setBump(b => ({ id: row.id, n: (b?.n ?? 0) + 1 }));
              refresh({ [row.id]: snapshot.status });
              toast(`Moved back to ${stageOf(snapshot.status).label}`, 'success', { dot: toastDot(snapshot.status) });
            }).catch(() => toast('Couldn’t undo that move.', 'error'));
          } },
        ],
      });
    } catch { setError('Couldn’t change the stage. Please try again.'); }
    finally { setBusy(false); }
  };

  const saveOutcome = async (details: OutcomeDetails): Promise<void> => {
    if (!outcome || busy) return;
    setBusy(true);
    try {
      await annotateLatestOutcome(db, outcome.row.id, details);
      toast(`Notes saved for ${outcome.row.company}`, 'success', { dot: toastDot(outcome.status) });
      setOutcome(null); refresh();
    } catch { toast('Couldn’t save those notes. Please try again.', 'error'); }
    finally { setBusy(false); }
  };

  const saveCalendar = async (): Promise<void> => {
    try {
      const entries = await calendarEntries(db);
      if (!entries.length) { toast('Nothing is coming up. Every date in your tracker has passed.'); return; }
      const saved = await saveFile({ content: calendarFile(entries), defaultName: 'nightjar-dates.ics', filters: [{ name: 'Calendar', extensions: ['ics'] }] });
      if (saved) toast(`${String(entries.length)} ${entries.length === 1 ? 'date' : 'dates'} saved. Open ${savedName(saved)} to add ${entries.length === 1 ? 'it' : 'them'} to your calendar.`, 'success', { duration: 8000 });
    } catch { toast('Couldn’t save the calendar file. Please try again.', 'error'); }
  };

  /** Opens an application from a card, clearing a search or tab that would hide it. */
  const focusRow = (row: Row): void => {
    if (!filtered.some(r => r.id === row.id)) { setTrackerQuery(''); setTab('All'); }
    scrollTo.current = expanded === row.id ? null : row.id;
    setExpanded(row.id);
    if (expanded === row.id) listRef.current?.querySelector(byId(row.id))?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
  };
  // "?import" opens the sheet once; coming back to this page shouldn't open it again.
  useEffect(() => {
    const url = new URL(window.location.href);
    if (!url.searchParams.has('import')) return;
    url.searchParams.delete('import');
    window.history.replaceState(window.history.state, '', url);
  }, []);
  const closeImport = useCallback((): void => setImporting(false), []);
  const closeForm = useCallback((): void => { setAdding(false); setEditing(null); }, []);
  const showAll = (): void => { setTrackerQuery(''); pickTab('All'); };
  const menuRow = menu ? rows.find(r => r.id === menu.id) : null;
  const sheetOutcome = outcome ?? lastOutcome.current;
  let fresh = 0;

  return <div className="page page-enter">
    <Panel ref={panelRef} className={`tracker-panel depth ${layerOpen ? 'behind-soft' : ''}`} aria-label="Tracker" {...(layerOpen ? { inert: true } : {})}>
      {menu && <button type="button" aria-label="Close menu" tabIndex={-1} onClick={() => closeMenu()}
        style={{ all: 'unset', position: 'absolute', inset: 0, zIndex: 10, cursor: 'default' }} />}
      <div className="list-head tracker-head" style={{ paddingBottom: 0 }}>
        <div className="title">
          <h1 className="h1">Applications</h1>
          <span className="count">{loading || (tab === 'Saved' && comparable.length > 1) ? '' : `${String(filtered.length)} ${filtered.length === 1 ? 'application' : 'applications'}`}</span>
        </div>
        <div className="tools" style={{ gap: 12 }}>
          <div ref={tabsRef} className="tabs" aria-label="Application views">
            <span ref={segiRef} className="segi" aria-hidden="true" />
            {TABS.map(({ tab: t, test }) => <button key={t} type="button" className="tab" aria-pressed={tab === t} onClick={() => pickTab(t)}>
              <span>{t}</span><span className="n">{searched.filter(r => test(r.status)).length}</span>
            </button>)}
          </div>
          {tab === 'Saved' && comparable.length > 1 && <button type="button" className="icb" onClick={() => setComparing({ first: null })} aria-haspopup="dialog" style={{ height: 42, padding: '0 18px' }}>Compare</button>}
          <button type="button" className="icb" onClick={() => setAdding(true)} aria-haspopup="dialog" style={{ height: 42, padding: '0 18px' }}>
            <Glyph name="plus" size={13} />Add
          </button>
        </div>
      </div>
      {error && <p role="alert" className="kicker" style={{ padding: '12px 36px 0', position: 'relative', zIndex: 1 }}>{error}</p>}

      {(loading || upcoming.length > 0) && <section className="upnext" aria-label="Up next">
        <div className="home-head"><h2 className="kicker">Up next</h2>{!loading && <button type="button" className="link" onClick={() => void saveCalendar()}><span className="u">Add to calendar</span></button>}</div>
        <div className="cards3">{loading ? [0, 1, 2].map(i => <div key={i} className="card" style={{ height: 132 }}><span className="sk" style={{ width: '40%' }} /><span className="sk" style={{ width: '80%', height: 14 }} /><span className="sk" style={{ width: '50%' }} /></div>)
          : upcoming.map((row, i) => {
            const rel = relativeDue(dueOf(row));
            return <button key={row.id} type="button" className="card tilt" onMouseMove={tilt.onMouseMove} onMouseLeave={tilt.onMouseLeave}
              onClick={() => focusRow(row)} style={{ cursor: 'pointer' }}>
              <span className={`card-when ${rel.hot ? 'hot' : ''}`}>{rel.label}</span>
              <span className="card-next">{stepOf(row) || stepWords(row.status).card}</span>
              <span className="card-co"><CompanyMark name={row.company} size="sm" /><span className="card-who"><span>{row.title}</span><span>{row.company}</span></span></span>
            </button>;
          })}</div>
      </section>}

      <div className="tcolhead" style={{ paddingTop: upcoming.length || loading ? 0 : 20 }}>
        <div className="colhead cols tracker-cols">
          <span aria-sort={sort === 'company' ? 'ascending' : 'none'}><button type="button" onClick={() => setSort(sort === 'company' ? 'recent' : 'company')}>Role{sort === 'company' && <Glyph name="down" size={11} />}</button></span>
          <span>Stage</span><span className="c-next">Next step</span>
          <span className="c-due" style={{ textAlign: 'right' }} aria-sort={sort === 'due' ? 'ascending' : 'none'}><button type="button" onClick={() => setSort(sort === 'due' ? 'recent' : 'due')}>{sort === 'due' && <Glyph name="down" size={11} />}Due</button></span>
        </div>
      </div>

      <div className="list-area">
        {loading ? <div className="list-scroll scroll" role="status" aria-label="Loading applications">
          {Array.from({ length: 6 }, (_, i) => <div className="skel-row" key={i}><span className="mark" /><span className="sk" style={{ width: `${String(30 + i * 5)}%` }} /><span className="sk" style={{ width: '12%', marginLeft: 'auto' }} /></div>)}
        </div> : failed && !rows.length ? <div className="empty" role="alert">
          <h2>Couldn’t load your applications.</h2>
          <p>Nothing is lost. If this keeps happening, close Nightjar and open it again.</p>
          <div className="acts"><button type="button" className="solid" onClick={() => { setLoading(true); setRevision(n => n + 1); }}>Try again</button></div>
        </div> : filtered.length === 0 ? (rows.length === 0 ? <div className="empty">
          <div className="stack-art" aria-hidden="true">
            <span style={{ left: 22, right: 22, top: 0, height: 60, border: '1px solid rgba(var(--fg-rgb),.1)' }} />
            <span style={{ left: 10, right: 10, top: 14, height: 62, border: '1px solid rgba(var(--fg-rgb),.18)' }} />
            <span style={{ left: 0, right: 0, top: 30, height: 64, border: '1px solid rgba(var(--fg-rgb),.32)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}><Glyph name="bookmark" size={20} width={1.4} /></span>
          </div>
          <h2>Your next chapter starts with a save.</h2>
          <p>Bookmark roles in Jobs and they land here, ready to track from saved to offer.</p>
          <div className="acts"><Link className="solid" to="/jobs" style={{ height: 42 }}>Browse jobs</Link><button type="button" className="ghost" onClick={() => setAdding(true)}>Add one yourself</button></div>
          <button type="button" className="link" style={{ marginTop: 22 }} onClick={() => setImporting(true)}><span className="u">Import from Simplify, Huntr, Teal or a spreadsheet</span></button>
        </div> : <div className="empty">
          <h2>{query ? 'Nothing matches that search.' : 'Nothing here yet.'}</h2>
          <p>{query ? 'Try a company or role name.' : `No applications are ${tab === 'Offer' ? 'at the offer stage' : tab === 'Closed' ? 'closed' : tab === 'Saved' ? 'only saved' : 'in progress'} right now.`}</p>
          <div className="acts"><button type="button" className="ghost" onClick={showAll}>{query ? 'Clear search' : 'Show all'}</button></div>
        </div>) : <div ref={listRef} className="list-scroll scroll" style={{ paddingBottom: 160 }}
          onScroll={e => {
            if (menu) setMenu(null);
            const el = e.currentTarget;
            if (limit < filtered.length && el.scrollTop + el.clientHeight * 2 > el.scrollHeight) setLimit(n => n + PAGE);
          }} onMouseMove={glide.onMouseMove} onMouseLeave={glide.onMouseLeave}>
          <div className="list-inner">
            <div ref={glide.glideRef} className="glide" aria-hidden="true" />
            {shown.map((row, i) => {
              let anim: string | undefined;
              if (entrance) {
                if (!entrance.prev) { if (i < 9) anim = `rowIn 200ms var(--out) ${String(i * 16)}ms backwards`; }
                else if (!entrance.prev.has(row.id)) anim = `${entrance.name} 220ms var(--out) ${String(Math.min(fresh++, 8) * 20)}ms backwards`;
              }
              return <TrackerRow key={row.id} fit={match.resume ? match.fits.get(row.id)?.score ?? null : undefined} row={row} open={expanded === row.id} anim={anim} menuOpen={menu?.id === row.id}
                pop={bump?.id === row.id ? bump.n : 0} onToggle={toggle} onMenu={toggleMenu} onUpdate={update} onRemove={remove} onEdit={setEditing} onCompare={comparable.length > 1 ? openCompare : undefined} />;
            })}
          </div>
        </div>}
      </div>

      {menu && menuRow && <div ref={menuRef} role="menu" aria-label={`Stage for ${menuRow.company}`} className="menu" onKeyDown={onMenuKey}
        style={{ left: menu.x, top: menu.y, transformOrigin: menu.up ? '22px 100%' : '22px 0' }}>
        {STAGES.map((s, k) => <button key={s.value} type="button" role="menuitemradio" tabIndex={-1} aria-checked={s.value === menuRow.status} className="mi"
          style={{ animationDelay: `${String(40 + k * 24)}ms` }} onClick={() => void pickStage(menuRow, s.value)}>
          <span><span className="stdot" style={{ width: 7, height: 7, background: TONE_DOT[s.tone] }} />{s.label}</span>
          <Glyph name="check" size={12} width={1.8} className={s.value === menuRow.status ? 'tick' : ''} style={{ opacity: s.value === menuRow.status ? 1 : 0 }} />
        </button>)}
      </div>}
    </Panel>

    {layerOpen && <button type="button" className="scrim" aria-label="Close" tabIndex={-1} onClick={() => { if (!busy) { setAdding(false); setEditing(null); setOutcome(null); setImporting(false); setComparing(null); } }} />}
    <CompareSheet open={comparing !== null} first={comparing?.first ?? null} jobs={comparable} onClose={closeCompare} />
    <ImportSheet open={importing} dropped={dropped} onClose={closeImport} onChanged={() => refresh()} />
    <ApplicationSheet open={formOpen} onImport={() => { setAdding(false); setImporting(true); }} editing={editing} onClose={closeForm} onEdited={company => { closeForm(); refresh(); toast(`${company} updated`); }} onAdded={(company, status) => {
      setAdding(false);
      setEntrance(e => ({ prev: new Set(filtered.map(r => r.id)), name: e?.name === 'rowIn' ? 'rowIn2' : 'rowIn' }));
      refresh();
      toast(`${company} added to your tracker`, 'success', { dot: toastDot(status) });
    }} />
    {sheetOutcome && <OutcomeDialog open={outcome !== null} company={sheetOutcome.row.company} title={sheetOutcome.row.title} status={sheetOutcome.status} busy={busy}
      onCancel={() => setOutcome(null)} onSubmit={details => void saveOutcome(details)} />}
  </div>;
}

interface TrackerRowProps {
  row: Row; open: boolean; anim: string | undefined; menuOpen: boolean; pop: number;
  onToggle: (id: string) => void; onMenu: (e: React.MouseEvent<HTMLElement>, id: string) => void;
  onUpdate: (id: string, field: EditableField, value: string) => Promise<boolean>;
  onRemove: (row: Row) => Promise<void>; onEdit: (row: Row) => void;
  /** Set when there is something to compare with. */
  onCompare: ((id: string) => void) | undefined;
  /** How well the resume fits it, when worked out. */
  fit?: number | null | undefined;
}

const TrackerRow = memo(function TrackerRow({ row, open, anim, menuOpen, pop, onToggle, onMenu, onUpdate, onRemove, onEdit, onCompare, fit }: TrackerRowProps): React.ReactNode {
  const stage = stageOf(row.status);
  const d = dueOf(row);
  const rel = d ? relativeDue(d) : null;
  return <div className={`trow ${open ? 'open' : ''}`} data-id={row.id} data-glide data-noglide={open ? '' : undefined} style={anim ? { animation: anim } : undefined}>
    <div className="trow-line cols tracker-cols" onClick={() => onToggle(row.id)}>
      <button type="button" className="trow-title" aria-expanded={open} onClick={e => { e.stopPropagation(); onToggle(row.id); }}>
        <CompanyMark name={row.company} />
        <span><span className="jrow-title">{row.title}</span><span className="sr-only"> at </span><span className="jrow-co">{row.company}{fit != null && <span title="How well your resume fits it">{` · ${String(fit)} match`}</span>}</span>{row.closed_at && <span className="closed-tag">Closed</span>}</span>
      </button>
      <div>
        <button type="button" className={`pill st-${stage.tone}`} aria-haspopup="menu" aria-expanded={menuOpen}
          aria-label={`Stage for ${row.company}: ${stage.label}`} onClick={e => onMenu(e, row.id)}
          style={{ animation: pop ? `pillPop${pop % 2 ? 'A' : 'B'} 180ms var(--out)` : undefined }}>
          <span className="stdot" style={{ background: TONE_DOT[stage.tone] }} />{stage.label}<Glyph name="down" size={10} width={1.5} />
        </button>
      </div>
      <span className={`trow-next c-next ${stepOf(row) ? '' : 'empty-next'}`}>{stepOf(row) || (stage.tone === 'closed' ? '' : 'Add a next step')}</span>
      <span className={`trow-due c-due ${rel?.hot ? 'hot' : ''}`}>{rel ? `${shortDate(d)} · ${rel.rel}` : ''}</span>
    </div>
    <div className="exp" style={{ gridTemplateRows: open ? '1fr' : '0fr' }}><div>
      {open && <RowDetails row={row} onUpdate={onUpdate} onRemove={onRemove} onEdit={onEdit} onCompare={onCompare} />}
    </div></div>
  </div>;
});

function RowDetails({ row, onUpdate, onRemove, onEdit, onCompare }: { row: Row } & Pick<TrackerRowProps, 'onUpdate' | 'onRemove' | 'onEdit' | 'onCompare'>): React.ReactNode {
  const { toast } = useToast();
  const [reading, setReading] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const interviewing = stageOf(row.status).tone === 'interview';
  const manual = isManual(row);
  const closed = stageOf(row.status).tone === 'closed';
  const words = stepWords(row.status);
  const openPosting = (): void => {
    if (row.status === 'saved' && !row.closed_at) noteApplyOpened(row);
    void openExternal(row.url).then(ok => { if (!ok) toast('Couldn’t open this job link.', 'error'); });
  };
  return <div className="trow-body fadein">
    {/* Each stage asks for what matters then. A closed application keeps what was written, and stops asking for more. */}
    {row.status === 'saved' && <DateField id={`deadline-${row.id}`} name="Apply by" label={`Application deadline for ${row.company}`} value={dayOf(row.deadline)} onSave={v => onUpdate(row.id, 'deadline', v)} />}
    {row.status !== 'saved' && (!closed || row.next_action) && <TextField id={`next-${row.id}`} name="Next step" label={`Next step for ${row.company}`} value={row.next_action} placeholder={words.step}
      onSave={v => onUpdate(row.id, 'next_action', v)} />}
    {(!closed || row.next_action_at) && <DateField id={`due-${row.id}`} name={words.date} label={`${words.date} for ${row.company}`} value={dayOf(row.next_action_at)} quick={words.date === 'Remind me on'}
      onSave={v => onUpdate(row.id, 'next_action_at', v)} />}
    {row.status === 'saved' && <TextField id={`next-${row.id}`} name="Next step" label={`Next step for ${row.company}`} value={row.next_action} placeholder={words.step} wide
      onSave={v => onUpdate(row.id, 'next_action', v)} />}
    <NotesField id={`notes-${row.id}`} label={`Notes for ${row.company}`} value={row.notes} onSave={v => onUpdate(row.id, 'notes', v)} />
    {row.status !== 'saved' && <DateField id={`applied-${row.id}`} name="Applied" label={`Applied date for ${row.company}`} value={dayOf(row.applied_at)} onSave={v => onUpdate(row.id, 'applied_at', v)} />}
    <History row={row} />
    {!manual && <PostingChanges row={row} />}
    {(row.interview_count > 0 || row.offer_count > 0 || row.closed_at) && <div className="trow-facts" aria-label="Application milestones">
      {row.interview_count > 0 && <span>{row.interview_count} {row.interview_count === 1 ? 'interview' : 'interviews'}</span>}
      {row.offer_count > 0 && <span>{row.offer_count} {row.offer_count === 1 ? 'offer' : 'offers'}</span>}
      {row.closed_at && <span>The posting has closed. Everything here stays.</span>}
    </div>}
    {interviewing && preparing && <Prepare row={row} />}
    {reading && <SavedDescription row={row} />}
    <div className="trow-meta full">
      <span className="trow-links">
        {!closed && <Link className="link" to={`/studio?job=${encodeURIComponent(row.id)}`} state={{ from: '/applications' }}><span className="u">{row.status === 'saved' ? 'Tailor resume' : 'Resume'}</span></Link>}
        {interviewing && <button type="button" className="link" aria-expanded={preparing} onClick={() => setPreparing(!preparing)}><span className="u">{preparing ? 'Hide interview notes' : 'Prepare for the interview'}</span></button>}
        {onCompare && row.status === 'saved' && !row.closed_at && !manual && <button type="button" className="link" onClick={() => onCompare(row.id)}><span className="u">Compare</span></button>}
        {!manual && <button type="button" className="link" aria-expanded={reading} onClick={() => setReading(!reading)}><span className="u">{reading ? 'Hide description' : 'Read description'}</span></button>}
        {row.url && <button type="button" className="link" onClick={openPosting}><span className="u">Open posting</span><Glyph name="ext" size={13} /></button>}
        {manual && <button type="button" className="link" onClick={() => onEdit(row)}><span className="u">Edit details</span></button>}
      </span>
      <button type="button" className="txt" onClick={() => void onRemove(row)} aria-label={`Remove ${row.title} at ${row.company} from your tracker`}>Remove</button>
    </div>
  </div>;
}

/** The stages this application really went through, with their dates. */
function History({ row }: { row: Row }): React.ReactNode {
  const { db } = useDatabase();
  const [events, setEvents] = useState<StageEvent[]>([]);
  useEffect(() => {
    let left = false;
    void stageHistory(db, row.id).then(found => { if (!left) setEvents(found); }).catch(() => undefined);
    return () => { left = true; };
  }, [db, row.id, row.status]);
  // The applied date is the user's to correct, so it wins over when the stage was set.
  const kept = realSteps(events);
  const applied = kept.map(event => event.status).lastIndexOf('applied');
  const steps = kept.map((event, i) => ({ ...event, at: i === applied && dayOf(row.applied_at) ? row.applied_at! : event.at }));
  if (!steps.length) return null;
  return <ol className="trow-history full" aria-label={`History of ${row.title} at ${row.company}`}>{steps.map((step, i) => <li key={i}>
    <span className="stdot" style={{ background: TONE_DOT[stageOf(step.status).tone] }} /><span>{stageOf(step.status).label}</span><span className="dim tnum">{shortDate(step.at)}</span>
  </li>)}</ol>;
}

const CHANGED: Record<ShownChange['kind'], string> = { title: 'Title changed', place: 'Location changed', pay: 'Pay changed', text: 'Description edited', reopened: 'Opened again' };

/** What the company has changed on the posting since it was saved. */
function PostingChanges({ row }: { row: Row }): React.ReactNode {
  const { db } = useDatabase();
  const [changes, setChanges] = useState<ShownChange[]>([]);
  const [reading, setReading] = useState<number | null>(null);
  useEffect(() => {
    let left = false;
    void postingChanges(db, row.id).then(found => { if (!left) setChanges(found); }).catch(() => undefined);
    return () => { left = true; };
  }, [db, row.id]);
  if (!changes.length) return null;
  return <section className="full"><h3 className="flab">Changes to the posting</h3><ul className="post-changes">{changes.map((change, i) => <li key={i}>
    <span className="dim tnum">{shortDate(change.at)}</span>
    <span>{change.kind === 'pay' && !change.before ? 'Pay added' : CHANGED[change.kind]}{change.kind !== 'text' && change.after && <>: {change.before && <><del>{change.before}</del>{' '}<span className="sr-only">is now </span></>}{change.after}</>}
      {change.diff && <> · <button type="button" className="link" aria-expanded={reading === i} onClick={() => setReading(reading === i ? null : i)}><span className="u">{reading === i ? 'Hide' : 'See what changed'}</span></button></>}</span>
    {reading === i && change.diff && <ul className="diff">
      {change.diff.added.map((line, n) => <li key={`in${String(n)}`} className="in"><span className="sr-only">Added: </span>{line}</li>)}
      {change.diff.removed.map((line, n) => <li key={`out${String(n)}`}><span className="sr-only">Removed: </span><del>{line}</del></li>)}
    </ul>}
  </li>)}</ul></section>;
}

/** The description Nightjar kept, readable offline and after the posting closes. */
function SavedDescription({ row }: { row: Row }): React.ReactNode {
  const posting = useMemo(() => ({ id: row.id, compensation: null }) as unknown as PostingRowData, [row.id]);
  const { details, blocks, failed } = useJobDetails(posting);
  const readable = pruneHeadings(blocks);
  return <div className="trow-desc full scroll" tabIndex={0} role="region" aria-label={`Description of ${row.title}`}>
    {!details && !failed ? <div role="status" aria-label="Loading description" style={{ display: 'grid', gap: 12, padding: '8px 0' }}>
      {['92%', '80%', '64%'].map(w => <span key={w} className="sk" style={{ width: w }} />)}</div>
      : isReadable(readable) ? <DescriptionBlocks blocks={readable} />
        : <p className="desc-note" style={{ marginTop: 0 }}>{row.closed_at ? 'There’s no saved copy of this description.' : `No saved description yet. Read it on ${row.company}’s page.`}</p>}
  </div>;
}

/** Add an application found elsewhere, or correct one that was added by hand. */
function ApplicationSheet({ open, editing, onClose, onImport, onAdded, onEdited }: { open: boolean; editing: Row | null; onClose: () => void; onImport: () => void;
  onAdded: (company: string, status: PipelineStatus) => void; onEdited: (company: string) => void }): React.ReactNode {
  const { db } = useDatabase(); const { toast } = useToast();
  const [form, setForm] = useState({ company: '', title: '', url: '' });
  const [stage, setStage] = useState<'saved' | 'applied'>('applied');
  const [busy, setBusy] = useState(false);
  const firstRef = useRef<HTMLInputElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  // Keep the wording steady while the sheet falls away.
  const mode = useRef<Row | null>(null);
  if (open) mode.current = editing;
  const target = mode.current;
  useDialogFocus(sheetRef, open, onClose);
  useEffect(() => {
    if (!open) return;
    setForm(editing ? { company: editing.company, title: editing.title, url: editing.url } : { company: '', title: '', url: '' });
    setStage('applied');
    requestAnimationFrame(() => firstRef.current?.focus({ preventScroll: true }));
  }, [open, editing]);
  const locked = !form.company.trim() || !form.title.trim() || busy;
  const submit = (): void => {
    if (locked) return;
    const company = form.company.trim(), title = form.title.trim(), url = form.url.trim();
    if (url) {
      try { if (!['https:', 'http:'].includes(new URL(url).protocol)) throw new Error(); } catch { toast('Enter a full link, starting with https://', 'error'); return; }
    }
    if (target) {
      setBusy(true);
      void updateManualApplication(db, target.id, { company, title, url }).then(() => onEdited(company))
        .catch(() => toast('Couldn’t save those details. Please try again.', 'error')).finally(() => setBusy(false));
      return;
    }
    const id = `local-${crypto.randomUUID()}`; const now = new Date().toISOString();
    const data = JSON.stringify({ id, company, title, url, source: 'manual', company_slug: '', location: '', locations: [], first_seen_at: now, closed_at: null });
    setBusy(true);
    void db.batch([{ sql: 'INSERT INTO postings_cache (id,data,first_seen_at,synced_at) VALUES (?,?,?,?)', params: [id, data, now, now] },
      { sql: 'INSERT INTO applications (posting_id,status,applied_at,created_at,updated_at) VALUES (?,?,?,?,?)', params: [id, stage, stage === 'applied' ? now : null, now, now] }, stageEvent(id, stage, now)])
      .then(() => onAdded(company, stage)).catch(() => toast('Couldn’t add the application. Please try again.', 'error')).finally(() => setBusy(false));
  };
  return <div ref={sheetRef} role="dialog" aria-modal="true" aria-label={target ? 'Edit application' : 'Add an application'} className={`sheet form-sheet ${open ? 'on' : ''}`} {...(!open ? { inert: true } : {})}>
    <form onSubmit={e => { e.preventDefault(); submit(); }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
        <h2 className="sheet-title">{target ? 'Edit application' : 'Add an application'}</h2>
        <button type="button" className="icb round" onClick={onClose} aria-label="Close"><Glyph name="close" size={13} /></button>
      </div>
      <p className="sheet-sub">{target ? 'Fix a typo or add the link.' : 'For roles you found somewhere else. Fill in the rest later.'}</p>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 16 }}>
        <label><span className="flab">Company</span><input ref={firstRef} className="fld" name="company" placeholder="Company name" {...AS_TYPED} value={form.company} onChange={e => setForm({ ...form, company: e.target.value })} /></label>
        <label><span className="flab">Role</span><input className="fld" name="title" placeholder="Position title" {...AS_TYPED} value={form.title} onChange={e => setForm({ ...form, title: e.target.value })} /></label>
      </div>
      <label style={{ display: 'block', marginTop: 16 }}><span className="flab">Link to the posting <span className="dim">(optional)</span></span>
        <input className="fld" name="url" type="url" placeholder="https://" {...AS_TYPED} value={form.url} onChange={e => setForm({ ...form, url: e.target.value })} /></label>
      {!target && <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: 22, gap: 16, flexWrap: 'wrap' }}>
        <span className="flab" style={{ margin: 0 }}>Where are you with it?</span>
        <div className="seg soft">
          {(['saved', 'applied'] as const).map(value => <button key={value} type="button" aria-pressed={stage === value} onClick={() => setStage(value)} style={{ height: 34, fontSize: 14 }}>
            <span className="stdot" style={{ width: 7, height: 7, background: TONE_DOT[value] }} />{value === 'saved' ? 'Saved' : 'Applied'}
          </button>)}
        </div>
      </div>}
      <div className="sheet-actions">
        {!target && <button type="button" className="link" style={{ marginRight: 'auto' }} onClick={onImport}><span className="u">Import a whole tracker</span></button>}
        <button type="button" className="ghost" onClick={onClose}>Cancel</button>
        <button type="submit" className="solid" style={{ height: 42 }} disabled={locked}>{busy ? 'Saving…' : target ? 'Save changes' : 'Add to tracker'}</button>
      </div>
    </form>
  </div>;
}
