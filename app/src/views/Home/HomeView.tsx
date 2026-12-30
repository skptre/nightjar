import { CompanyMark } from '@/components/CompanyMark';
import { AS_TYPED } from '@/lib/input';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useDatabase } from '@/providers/DatabaseProvider';
import { useProfile } from '@/providers/ProfileProvider';
import { useSync } from '@/providers/SyncProvider';
import { readWatchlist, restoreWatchlist, useWatchedKeys, useWatchlist, toggleWatch } from '@/hooks/useWatchlist';
import { Glyph } from '@/components/Icon';
import { useToast } from '@/components/Toast';
import { forYou } from '@/match/match';
import { findResume, matchAll, useMatch } from '@/match/match-store';
import { withFit } from '@/views/Feed/filters';
import { Panel } from '@/motion/Panel';
import { tilt, useGlide } from '@/motion/motion';
import { removeApplication } from '@/outcomes/outcome-service';
import { saveJob } from '@/views/Feed/job-actions';
import { Bookmark, cityLabel, hasPostedDate, isTracked, postedAt, type BookmarkPop, type PostingRowData } from '@/views/Feed/PostingRow';
import { feedSnapshot, feedSubscribe, markStatuses, trackerChanged } from '@/views/Feed/feed-store';
import { companyKey, sameCompany } from '@/lib/company-key';
import { HOT_WATCH_EVENT, HOT_WATCH_NOW_EVENT, hotWatchPreparing, watchStatuses, type WatchStatus } from '@/sync/hot-watch';
import { useAwaySince } from '@/lib/last-visit';
import { laterChoices, timeAgo } from '@/lib/dates';
import { useAlertsOn } from '@/lib/alerts';
import { openTarget, showJobs } from '@/lib/open-target';
import type { Database } from '@/db/database';
import { nextSteps, stageCounts, type NextStep, type TrackedJob } from './next-steps';
import { isNew, useSeen } from '@/views/Feed/seen';

interface CompanyCount { name: string; slug: string; count: number }

const RECENT_DAYS = 7;
const NEWS_SHOWN = 4;
const PICKS_SHOWN = 5;
const STEPS_SHOWN = 3;
const READING_DAYS = 2;
const IDEAS_SHOWN = 5;

function loadTracked(db: Database): Promise<TrackedJob[]> {
  return db.query<Omit<TrackedJob, 'closed'> & { closed: number }>(`SELECT p.id, a.status,
    COALESCE(CASE WHEN json_valid(p.data) THEN json_extract(p.data,'$.company') END, '') AS company,
    COALESCE(CASE WHEN json_valid(p.data) THEN json_extract(p.data,'$.title') END, '') AS title,
    a.next_action AS next, a.next_action_at AS nextAt, a.deadline, a.updated_at AS updated,
    CASE WHEN p.closed_at IS NULL THEN 0 ELSE 1 END AS closed, p.closed_at AS closedAt
    FROM applications a JOIN postings_cache p ON p.id = a.posting_id WHERE a.status NOT IN ('new','skipped')`)
    .then((rows) => rows.map((row) => ({ ...row, closed: row.closed === 1 })));
}

export function HomeView(): React.ReactNode {
  const { db } = useDatabase();
  const { toast } = useToast();
  const { profile, beginProfileSetup } = useProfile();
  const { lastSyncedAt, status: syncStatus, dataRevision } = useSync();
  const navigate = useNavigate();
  const watched = useWatchlist();
  const watchedKeys = useWatchedKeys();
  const awaySince = useAwaySince();
  const feed = useSyncExternalStore(feedSubscribe, feedSnapshot);
  const [tracked, setTracked] = useState<TrackedJob[] | null>(null);
  const [error, setError] = useState(false);
  const [retry, setRetry] = useState(0);
  const [adding, setAdding] = useState(false);
  const [query, setQuery] = useState('');
  const [leaving, setLeaving] = useState<string | null>(null);
  const [pop, setPop] = useState<BookmarkPop | null>(null);
  // Jobs saved from here stay in place, bookmarked, instead of vanishing under the cursor.
  const [kept, setKept] = useState<ReadonlySet<string>>(new Set());
  const leaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const picksGlide = useGlide();
  const newsGlide = useGlide();
  const watchGlide = useGlide();
  useEffect(() => () => { if (leaveTimer.current) clearTimeout(leaveTimer.current); }, []);
  const [, setHotTick] = useState(0);
  const [retrying, setRetrying] = useState(false);
  useEffect(() => {
    const ran = (): void => { setHotTick(tick => tick + 1); setRetrying(false); };
    window.addEventListener(HOT_WATCH_EVENT, ran);
    const minute = setInterval(() => setHotTick(tick => tick + 1), 60_000);
    return () => { window.removeEventListener(HOT_WATCH_EVENT, ran); clearInterval(minute); };
  }, []);
  useEffect(() => {
    let cancelled = false;
    loadTracked(db).then(next => { if (!cancelled) { setTracked(next); setError(false); } })
      .catch(() => { if (!cancelled) { setError(true); setTracked(current => current ?? []); } });
    return () => { cancelled = true; };
  }, [db, dataRevision, feed.reloadKey, retry]);

  const rows = feed.pendingRows ?? feed.rawRows;
  // An empty list right after launch usually means the first jobs are still arriving.
  const loadingJobs = !feed.loaded || (rows.length === 0 && syncStatus === 'syncing');

  // Keyed by company name: one company can reach the feed under several slugs.
  const companies = useMemo(() => {
    const map = new Map<string, CompanyCount>();
    for (const row of rows) {
      const key = companyKey(row.company);
      if (!row.company_slug || !key) continue;
      const entry = map.get(key);
      if (entry) entry.count++; else map.set(key, { name: row.company, slug: row.company_slug, count: 1 });
    }
    return map;
  }, [rows]);
  const openAt = (company: { slug: string; name: string }): number =>
    companies.get(companyKey(company.name))?.count ?? [...companies.values()].find(c => c.slug === company.slug)?.count ?? 0;
  const seen = useSeen();
  const steps = useMemo(() => nextSteps(tracked ?? []), [tracked]);
  // The job they were reading last and haven't decided about.
  const reading = useMemo(() => {
    const last = [...seen.opened].at(-1);
    return last && Date.now() - last[1] < READING_DAYS * 86400000 ? rows.find((row) => row.id === last[0] && !isTracked(row.application_status)) ?? null : null;
  }, [seen, rows]);
  const counts = useMemo(() => stageCounts(tracked ?? []), [tracked]);

  const newRoles = useMemo(() => {
    if (!watched.length) return [];
    const since = new Date(Date.now() - RECENT_DAYS * 86400000).toISOString();
    return rows.filter(role => role.first_seen_at > since
      && watched.some(company => role.first_seen_at > company.since && sameCompany(company, role)))
      .sort((a, b) => postedAt(b).localeCompare(postedAt(a)));
  }, [rows, watched]);
  const whileAway = useMemo(() => awaySince ? newRoles.filter(role => role.first_seen_at > awaySince) : [], [newRoles, awaySince]);
  const news = whileAway.length ? whileAway : newRoles;

  // The best open jobs for this person that they haven't dealt with yet.
  const match = useMatch();
  const settled = match.settled;
  const fitScore = useMemo(() => (match.resume && settled.size ? (id: string): number | null => settled.get(id)?.score ?? null : undefined), [match.resume, settled]);
  const matches = useMemo(() => profile ? withFit(forYou(rows, profile, { watched: watchedKeys }), fitScore) : [], [rows, profile, watchedKeys, fitScore]);
  // Score against the resume from here too, best picks first, so Jobs is ready when they get there.
  useEffect(() => { if (match.resume === undefined) void findResume(db); }, [db, match.resume]);
  useEffect(() => {
    if (!match.resume || !rows.length) return;
    const first = matches.map((item) => item.posting);
    void matchAll(db, first.filter((r) => !r.closed_at), Math.min(first.length, 300));
  }, [db, match.resume, rows]); // once per list, not on every reorder
  const fresh = useMemo(() => matches.filter(({ posting }) => isNew(posting, seen)).length, [matches, seen]);
  const picks = useMemo(() => {
    const inNews = new Set(news.slice(0, NEWS_SHOWN).map(role => role.id));
    const open = matches.filter(({ posting }) => (!isTracked(posting.application_status) || kept.has(posting.id)) && !inNews.has(posting.id));
    const first = reading && !inNews.has(reading.id) ? [reading] : [];
    return [...first, ...open.map(({ posting }) => posting).filter((posting) => posting.id !== reading?.id)].slice(0, PICKS_SHOWN);
  }, [matches, news, kept, reading]);

  // Something to start from while the list is short: who has the most roles this person could take.
  const ideas = useMemo(() => {
    if (loadingJobs) return [];
    const count = new Map<string, CompanyCount>();
    for (const row of profile ? matches.map((item) => item.posting) : rows) {
      const key = companyKey(row.company);
      if (!row.company_slug || !key || watchedKeys.has(key)) continue;
      const entry = count.get(key);
      if (entry) entry.count++; else count.set(key, { name: row.company, slug: row.company_slug, count: 1 });
    }
    return [...count.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)).slice(0, IDEAS_SHOWN);
  }, [matches, rows, profile, watchedKeys, loadingJobs]);
  const suggestions = [...companies.values()]
    .filter(c => !watched.some(w => sameCompany(w, { company_slug: c.slug, company: c.name })) && c.name.toLowerCase().includes(query.trim().toLowerCase()))
    .sort((a, b) => query ? a.name.localeCompare(b.name) : b.count - a.count).slice(0, query ? 6 : 3);
  const statusOf = watchStatuses();
  const watchStates = watched.map(company => statusOf(company.slug));
  const tryAgain = (): void => { setRetrying(true); window.dispatchEvent(new Event(HOT_WATCH_NOW_EVENT)); };
  const alertsOn = useAlertsOn();
  const goCompany = (name: string): void => openTarget({ kind: 'company', name }, navigate);
  const openRole = (role: PostingRowData, viewMode: 'all' | 'for-you'): void => {
    showJobs({ companyFilter: viewMode === 'all' ? companyKey(role.company) : null, viewMode, detailId: role.id, openId: role.id });
    navigate('/jobs');
  };
  const seeAll = (): void => showJobs({ viewMode: profile ? 'for-you' : 'all' });
  const toggleSave = (role: PostingRowData): void => {
    if (isTracked(role.application_status) && role.application_status !== 'saved') { toast('Manage this application in Tracker.', 'info'); return; }
    const on = role.application_status !== 'saved';
    setPop(p => ({ id: role.id, on, n: (p?.n ?? 0) + 1 }));
    setKept(ids => new Set(ids).add(role.id));
    // The bookmark answers the click; the reload after the save confirms it.
    markStatuses({ [role.id]: on ? 'saved' : null });
    void (on ? saveJob(db, role.id) : removeApplication(db, role.id)).then(() => { trackerChanged(); toast(on ? 'Saved to your tracker' : 'Removed from your tracker'); })
      .catch(() => { trackerChanged({ [role.id]: role.application_status ?? null }); toast('Couldn’t save this change. Please try again.', 'error'); });
  };
  const putOff = (step: NextStep, day: string, label: string): void => {
    const { id, was } = step.later!;
    const write = (value: string | null): Promise<void> => db.run('UPDATE applications SET next_action_at=?, updated_at=? WHERE posting_id=?', [value, new Date().toISOString(), id]).then(() => trackerChanged());
    void write(day).then(() => toast(`${step.company ?? 'That'} is back ${label.toLowerCase()}`, 'success', { duration: 8000, actions: [{ label: 'Undo', onClick: () => { void write(was).catch(() => toast('Couldn’t undo that. You can change it in Tracker.', 'error')); } }] }))
      .catch(() => toast('Couldn’t save this change. Please try again.', 'error'));
  };
  const unwatch = (slug: string, name: string): void => {
    watchGlide.hide();
    setLeaving(slug);
    leaveTimer.current = setTimeout(() => {
      const before = readWatchlist();
      toggleWatch(slug, name); setLeaving(null);
      toast(`Stopped watching ${name}`, 'success', { actions: [{ label: 'Undo', onClick: () => restoreWatchlist(before) }] });
    }, 220);
  };
  // Worth saying only when the list may be behind; otherwise the page speaks for itself.
  const checking = syncStatus === 'syncing' && Date.now() - (Date.parse(lastSyncedAt ?? '') || 0) > 60 * 60 * 1000;
  const today = new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });

  return <div className="page page-enter">
    <div className="home">
      <Panel className="home-main" aria-label="Home">
        <div className="home-scroll scroll">
          <div className="home-top">
            <h1 className="h1">{today}</h1>
            {checking && <span>Checking for new jobs…</span>}
          </div>
          {error && <p role="alert" className="kicker">Couldn’t load your tracker. <button type="button" className="link" onClick={() => setRetry(n => n + 1)}><span className="u">Try again</span></button></p>}

          {tracked && tracked.length > 0 && <nav className="stages" aria-label="Your applications">
            {counts.map(stage => <Link key={stage.label} to={stage.to} className={stage.count ? '' : 'none'}>
              <strong className="tnum">{stage.count.toLocaleString('en-US')}</strong><span>{stage.label}</span>
            </Link>)}
          </nav>}

          {steps.length > 0 && <section aria-label="Needs attention" className="home-sec">
            <div className="home-head"><h2 className="kicker">Needs attention</h2>
              {steps.length > STEPS_SHOWN && <Link className="link" to="/applications"><span className="u">{steps.length - STEPS_SHOWN} more in Tracker</span></Link>}</div>
            <div className="cards3">{steps.slice(0, STEPS_SHOWN).map(step => <div key={step.key} className="card-wrap"><Link className="card tilt" to={step.to}
              onMouseMove={tilt.onMouseMove} onMouseLeave={tilt.onMouseLeave}>
              <span className={`card-when ${step.hot ? 'hot' : ''}`}>{step.when}</span>
              <span className="card-next">{step.what}</span>
              {step.company !== null && <span className="card-co"><CompanyMark name={step.company} size="sm" /><span className="card-who"><span>{step.title}</span><span>{step.company}</span></span></span>}
            </Link>{step.later && <Later step={step} onPick={putOff} />}</div>)}</div>
          </section>}

          {news.length > 0 && <section aria-label={whileAway.length ? 'While you were away' : 'New at companies you watch'} className="home-sec rows" onMouseMove={newsGlide.onMouseMove} onMouseLeave={newsGlide.onMouseLeave}>
            <div className="home-head"><h2 className="kicker">{whileAway.length ? 'While you were away' : 'New at companies you watch'}</h2></div>
            <div ref={newsGlide.glideRef} className="glide" aria-hidden="true" style={{ left: -16, right: -16 }} />
            {news.slice(0, NEWS_SHOWN).map(role => <button key={role.id} type="button" className="hrow" data-glide onClick={() => openRole(role, 'all')}>
              <CompanyMark name={role.company} size="lg" />
              <span className="hrow-text two"><span>{role.title}</span>
                <span>{role.company} · {hasPostedDate(role) ? 'posted' : 'found'} {timeAgo(postedAt(role))}</span></span>
              <Glyph name="go" className="go" />
            </button>)}
            {news.length > NEWS_SHOWN && <p className="dsc more">And {news.length - NEWS_SHOWN} more. Pick a company under Watching to see them all.</p>}
          </section>}

          <section aria-label="For you" className="home-sec rows" onMouseMove={picksGlide.onMouseMove} onMouseLeave={picksGlide.onMouseLeave}>
            <div className="home-head"><h2 className="kicker">For you</h2>
              {(matches.length > 0 || !profile) && rows.length > 0 && <span className="home-links">
                {fresh > 0 && <Link className="link" to="/jobs" onClick={() => showJobs({ viewMode: 'for-you', newFrom: Date.now() })}><span className="u">{fresh.toLocaleString('en-US')} new</span></Link>}
                <Link className="link" to="/jobs" onClick={seeAll}>
                  <span className="u">{profile ? `See all ${matches.length.toLocaleString('en-US')}` : `Browse all ${rows.length.toLocaleString('en-US')}`}</span></Link></span>}</div>
            <div ref={picksGlide.glideRef} className="glide" aria-hidden="true" style={{ left: -16, right: -16 }} />
            {!profile ? <div className="quiet">
              <div><strong>See the jobs that fit you first.</strong><p>Three quick questions: what you want to do, when you graduate, and where you’d like to be.</p></div>
              <button type="button" className="solid" onClick={beginProfileSetup}>Get started</button>
            </div> : loadingJobs ? <div role="status" aria-label="Loading jobs">{Array.from({ length: 4 }, (_, i) => <div key={i} className="hrow">
              <span className="mark lg" /><span className="hrow-text two" style={{ gap: 9 }}><span className="sk" style={{ width: `${String(34 + (i * 13) % 24)}%` }} /><span className="sk" style={{ width: '18%' }} /></span></div>)}</div>
              : picks.length ? picks.map((posting) => <div key={posting.id} className="hrow pick" data-glide>
                <button type="button" className="pick-main" onClick={() => openRole(posting, posting.id === reading?.id && !matches.some((item) => item.posting.id === posting.id) ? 'all' : 'for-you')}>
                  <CompanyMark name={posting.company} size="lg" />
                  <span className="hrow-text two"><span>{posting.title}</span><span>{[match.fits.get(posting.id)?.score != null ? `${String(match.fits.get(posting.id)!.score)} match` : null, posting.company, cityLabel(posting), posting.pay_label].filter(Boolean).join(' · ')}</span></span>
                  <span className="pick-when">{posting.id === reading?.id ? 'You were reading' : timeAgo(postedAt(posting))}</span>
                </button>
                <Bookmark posting={posting} pop={pop} onToggle={() => toggleSave(posting)} />
              </div>)
                : <div className="quiet"><div><strong>{matches.length ? 'You’re all caught up.' : 'Nothing fits all of that today.'}</strong>
                  <p>{matches.length ? 'Every job that fits you is already in your tracker.' : 'New jobs arrive every hour. Fewer roles or a wider search in Settings brings more in.'}</p></div>
                <Link className="link" to="/settings#you"><span className="u">Edit preferences</span><Glyph name="go" size={14} /></Link></div>}
          </section>
        </div>
      </Panel>

      <Panel as="aside" className="watch" aria-label="Watching">
        <div style={{ position: 'relative', display: 'flex', alignItems: 'center', justifyContent: 'space-between', zIndex: 1 }}>
          <h2 className="h2">Watching</h2>
          <button type="button" className="icb" onClick={() => { setAdding(!adding); setQuery(''); }} aria-label={adding ? 'Close company search' : 'Watch a company'} aria-expanded={adding}
            style={{ width: 36, height: 36, color: 'rgba(var(--fg-rgb),.8)' }}>
            <Glyph name="plus" size={13} width={1.7} style={{ transform: adding ? 'rotate(45deg)' : 'none', transition: 'transform 180ms var(--out)' }} />
          </button>
        </div>
        {adding && <div style={{ position: 'relative', zIndex: 1, display: 'flex', flexDirection: 'column', gap: 6 }}>
          <input className="fld sm" autoFocus aria-label="Find a company to watch" placeholder="Find a company" {...AS_TYPED} value={query}
            onChange={e => setQuery(e.target.value)} onKeyDown={e => { if (e.key === 'Escape') setAdding(false); }} />
          {suggestions.map(company => <button key={company.slug} type="button" className="sug" onClick={() => { toggleWatch(company.slug, company.name); setAdding(false); setQuery(''); }}>
            <span>{company.name}</span><span>{company.count} open</span>
          </button>)}
          {companies.size === 0 && <p className="dsc" style={{ margin: '4px 12px' }}>Companies appear once jobs have loaded.</p>}
          {companies.size > 0 && suggestions.length === 0 && <p className="dsc" style={{ margin: '4px 12px' }}>No company by that name.</p>}
        </div>}
        <div className="watch-list scroll" onMouseMove={e => { if (!leaving) watchGlide.onMouseMove(e); }} onMouseLeave={watchGlide.onMouseLeave}>
          <div ref={watchGlide.glideRef} className="glide" aria-hidden="true" style={{ borderRadius: 14 }} />
          {watched.length === 0 && !adding && <p className="dsc" style={{ margin: '4px 0' }}>New roles from companies you watch show up here.</p>}
          {watched.length < 3 && !adding && ideas.length > 0 && <div className="watch-ideas"><h3 className="kicker">{profile ? 'Hiring for roles like yours' : 'Hiring the most right now'}</h3>
            {ideas.map(company => <button key={company.slug} type="button" className="wrow sug-row" data-glide onClick={() => toggleWatch(company.slug, company.name)} aria-label={`Watch ${company.name}`}>
              <CompanyMark name={company.name} size="md" /><span className="wrow-name"><span>{company.name}</span><span>{profile ? `${String(company.count)} ${company.count === 1 ? 'role' : 'roles'} for you` : `${String(company.count)} open ${company.count === 1 ? 'role' : 'roles'}`}</span></span><Glyph name="plus" size={13} />
            </button>)}</div>}
          {watched.map((company, i) => <div key={company.slug} className="wrow" data-glide
            style={leaving === company.slug ? { animation: 'wFold 220ms var(--out) forwards' } : undefined}>
            <CompanyMark name={company.name} size="md" />
            <button type="button" className="wrow-name" title={watchDetail(watchStates[i]!)} onClick={() => goCompany(company.name)} style={{ border: 0, background: 'transparent', padding: 0, textAlign: 'left' }}>
              <span>{company.name}</span><span>{loadingJobs ? '\u00a0' : `${String(openAt(company))} open ${openAt(company) === 1 ? 'role' : 'roles'}${watchNote(watchStates[i]!)}`}</span>
            </button>
            <button type="button" className="icb x" aria-label={`Stop watching ${company.name}`} onClick={() => unwatch(company.slug, company.name)}>
              <Glyph name="close" size={11} width={1.8} />
            </button>
          </div>)}
        </div>
        {!hotWatchPreparing() && watchStates.some(state => state.kind === 'retrying') && <button type="button" className="link watch-retry" disabled={retrying} onClick={tryAgain}>
          <span className="u">{retrying ? 'Trying again…' : 'Try again now'}</span></button>}
        {watched.length > 0 && <Link className="alert link" to="/settings#alerts" style={{ position: 'relative', zIndex: 1 }}>
          <span style={{ fontSize: 15, lineHeight: 1.45, color: 'var(--fg)', fontWeight: 400 }}>{alertsOn
            ? `Alerts are on for ${String(watched.length)} ${watched.length === 1 ? 'company' : 'companies'}. New roles also land here.`
            : 'Get a heads-up when a company you watch posts a new role.'}</span>
          <span className="dsc" style={{ fontSize: 13 }}>{hotWatchPreparing() ? 'Getting this ready…' : watchLabel(watchStates)}</span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 14, fontWeight: 500, color: 'var(--fg)' }}>
            <span className="u">{alertsOn ? 'Manage alerts' : 'Set up alerts'}</span><Glyph name="go" size={13} />
          </span>
        </Link>}
      </Panel>
    </div>
  </div>;
}

/** Puts a card off until another day. */
function Later({ step, onPick }: { step: NextStep; onPick: (step: NextStep, day: string, label: string) => void }): React.ReactNode {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const choices = laterChoices();
  useEffect(() => { if (open) ref.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus({ preventScroll: true }); }, [open]);
  return <div ref={ref} className="card-later" onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false); }} onKeyDown={e => {
    if (e.key === 'Escape') { setOpen(false); ref.current?.querySelector('button')?.focus(); }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const items = [...ref.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []];
    items[(items.indexOf(document.activeElement as HTMLElement) + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
  }}>
    <button type="button" className="txt" aria-haspopup="menu" aria-expanded={open} aria-label={`Put off ${step.what}${step.company ? ` at ${step.company}` : ''}`} onClick={() => setOpen(!open)}>Later</button>
    {open && <div className="menu" role="menu">{choices.map(([label, day]) => <button key={label} type="button" role="menuitem" className="mi" onClick={() => { setOpen(false); onPick(step, day, label); }}><span>{label}</span></button>)}</div>}
  </div>;
}

/** What a watched company's row adds when it isn't simply being checked. */
function watchNote({ kind, partial }: WatchStatus): string {
  return kind === 'feed' ? ' · slower updates' : kind !== 'retrying' ? '' : partial ? ' · one job board isn’t answering' : ' · job board isn’t answering';
}
function watchDetail({ kind, checkedAt }: WatchStatus): string | undefined {
  if (kind === 'feed') return 'Nightjar can’t read this company’s job board directly, so its roles arrive with the job list.';
  return checkedAt ? `Last checked ${timeAgo(checkedAt)}` : kind === 'retrying' ? 'Not checked yet' : undefined;
}

/** Speaks only for the companies whose boards are really read, and says when only while that is recent. */
function watchLabel(states: WatchStatus[]): string {
  if (states.every(state => state.kind === 'feed')) return 'New roles at these companies arrive with the job list.';
  const oldest = states.filter(state => state.kind === 'direct').map(state => state.checkedAt ?? '').sort()[0];
  const some = states.some(state => state.kind === 'feed') ? 'Nightjar keeps watch on the job boards it can read.' : 'Nightjar keeps watch on their job boards.';
  return oldest && Date.now() - Date.parse(oldest) < 60 * 60_000 ? `${some} Last look ${timeAgo(oldest)}.` : some;
}
