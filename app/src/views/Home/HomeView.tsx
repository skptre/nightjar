import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useDatabase } from '@/providers/DatabaseProvider';
import { useSync } from '@/providers/SyncProvider';
import { useWatchlist, toggleWatch } from '@/hooks/useWatchlist';
import { Glyph } from '@/components/Icon';
import { Panel } from '@/motion/Panel';
import { tilt, useGlide } from '@/motion/motion';
import { hasPostedDate, initial, postedAt } from '@/views/Feed/PostingRow';
import { setFeed } from '@/views/Feed/feed-store';
import { relativeDue, dueDate } from '@/views/Pipeline/stages';
import { companyKey, sameCompany } from '@/lib/company-key';
import { feedOnlyCompanies, HOT_WATCH_EVENT, hotWatchCheckedAt, hotWatchPreparing } from '@/sync/hot-watch';
import { useAwaySince } from '@/lib/last-visit';
import { dayOf, timeAgo } from '@/lib/dates';
import type { Database } from '@/db/database';

interface CompanyCount { name: string; slug: string; count: number }
interface TrackedJob { id: string; company: string; status: string; next: string | null; due: string | null }
interface NewRole { id: string; company: string; slug: string; title: string; first_seen_at: string; posted_at: string | null; status: string | null }
interface HomeData { companies: CompanyCount[]; tracked: TrackedJob[]; recent: NewRole[] }

const RECENT_DAYS = 7;
const ROLES_SHOWN = 6;
const text = (path: string): string => `json_extract(p.data,'$.${path}')`;

async function loadHome(db: Database, since: string): Promise<HomeData> {
  const valid = "json_valid(p.data) AND p.id NOT LIKE 'local-%'";
  const [companies, tracked, recent] = await Promise.all([
    db.query<CompanyCount>(`SELECT ${text('company')} AS name, ${text('company_slug')} AS slug, COUNT(*) AS count
      FROM postings_cache p WHERE p.closed_at IS NULL AND ${valid} GROUP BY 1, 2`),
    db.query<TrackedJob>(`SELECT p.id, CASE WHEN json_valid(p.data) THEN ${text('company')} END AS company, a.status,
      a.next_action AS next, COALESCE(NULLIF(a.next_action_at,''), a.deadline) AS due
      FROM applications a JOIN postings_cache p ON p.id = a.posting_id`),
    db.query<NewRole>(`SELECT p.id, ${text('company')} AS company, ${text('company_slug')} AS slug, ${text('title')} AS title,
      ${text('posted_at')} AS posted_at, p.first_seen_at, a.status
      FROM postings_cache p LEFT JOIN applications a ON a.posting_id = p.id
      WHERE p.first_seen_at > ? AND p.closed_at IS NULL AND ${valid} ORDER BY p.first_seen_at DESC`, [since]),
  ]);
  return { companies, tracked, recent };
}

export function HomeView(): React.ReactNode {
  const { db } = useDatabase();
  const { lastSyncedAt, status: syncStatus, dataRevision } = useSync();
  const dataToken = dataRevision ?? lastSyncedAt;
  const navigate = useNavigate();
  const watched = useWatchlist();
  const awaySince = useAwaySince();
  const [data, setData] = useState<HomeData | null>(null);
  const loading = data === null;
  const [error, setError] = useState(false);
  const [adding, setAdding] = useState(false);
  const [query, setQuery] = useState('');
  const [leaving, setLeaving] = useState<string | null>(null);
  const leaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const updates = useGlide();
  const watchGlide = useGlide();
  useEffect(() => () => { if (leaveTimer.current) clearTimeout(leaveTimer.current); }, []);
  const [, setHotTick] = useState(0);
  useEffect(() => {
    const ran = (): void => setHotTick(tick => tick + 1);
    window.addEventListener(HOT_WATCH_EVENT, ran);
    const minute = setInterval(ran, 60_000);
    return () => { window.removeEventListener(HOT_WATCH_EVENT, ran); clearInterval(minute); };
  }, []);
  const watching = watched.length > 0;
  useEffect(() => {
    let cancelled = false;
    // Nothing recent to read when no company is watched.
    const since = watching ? new Date(Date.now() - RECENT_DAYS * 86400000).toISOString() : '9999';
    loadHome(db, since).then(next => { if (!cancelled) { setData(next); setError(false); } })
      .catch(() => { if (!cancelled) { setError(true); setData(current => current ?? { companies: [], tracked: [], recent: [] }); } });
    return () => { cancelled = true; };
  }, [db, dataToken, watching]);

  // Keyed by company name: one company can reach the feed under several slugs.
  const companies = useMemo(() => {
    const map = new Map<string, CompanyCount>();
    for (const row of data?.companies ?? []) {
      const key = companyKey(row.name);
      if (!row.slug || !key) continue;
      const entry = map.get(key);
      if (entry) entry.count += row.count; else map.set(key, { ...row });
    }
    return map;
  }, [data]);
  const openAt = (company: { slug: string; name: string }): number =>
    companies.get(companyKey(company.name))?.count ?? [...companies.values()].find(c => c.slug === company.slug)?.count ?? 0;
  const attention = useMemo(() => (data?.tracked ?? []).filter(job => dayOf(job.due) && !['rejected', 'ghosted', 'skipped', 'new'].includes(job.status))
    .filter(job => dueDate(job.due!).getTime() < Date.now() + 8 * 86400000)
    .sort((a, b) => a.due!.localeCompare(b.due!)).slice(0, 3), [data]);
  const newRoles = useMemo(() => (data?.recent ?? []).filter(role => role.status !== 'skipped'
    && watched.some(company => role.first_seen_at > company.since && sameCompany(company, { company_slug: role.slug, company: role.company })))
    .sort((a, b) => postedAt(b).localeCompare(postedAt(a))), [data, watched]);
  const whileAway = useMemo(() => awaySince ? newRoles.filter(role => role.first_seen_at > awaySince) : [], [newRoles, awaySince]);
  const roles = whileAway.length ? whileAway : newRoles;
  const saved = useMemo(() => (data?.tracked ?? []).filter(job => job.status === 'saved').length, [data]);
  const openCount = useMemo(() => (data?.companies ?? []).reduce((sum, row) => sum + row.count, 0), [data]);
  const suggestions = [...companies.values()]
    .filter(c => !watched.some(w => sameCompany(w, { company_slug: c.slug, company: c.name })) && c.name.toLowerCase().includes(query.trim().toLowerCase()))
    .sort((a, b) => query ? a.name.localeCompare(b.name) : b.count - a.count).slice(0, query ? 6 : 3);
  const alertsOn = localStorage.getItem('nightjar_watch_alerts') === 'true';
  const goCompany = (name: string): void => { setFeed({ companyFilter: companyKey(name), search: '' }); navigate('/jobs'); };
  const openRole = (role: NewRole): void => {
    setFeed({ companyFilter: companyKey(role.company), search: '', viewMode: 'all', detailId: role.id, openId: role.id });
    navigate('/jobs');
  };
  const feedOnly = feedOnlyCompanies();
  const unwatch = (slug: string, name: string): void => {
    watchGlide.hide();
    setLeaving(slug);
    leaveTimer.current = setTimeout(() => { toggleWatch(slug, name); setLeaving(null); }, 220);
  };
  const today = new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });

  return <div className="page page-enter">
    <div className="home">
      <Panel className="home-main" aria-label="Home">
        <div className="home-scroll scroll">
          <div className="home-top">
            <h1 className="h1">{today}</h1>
            <span>{updatedLabel(lastSyncedAt, syncStatus)}</span>
          </div>
          {error && <p role="alert" className="kicker">Couldn’t load your workspace. Reopen this page to try again.</p>}

          <section aria-label="Needs attention" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <h2 className="kicker">Needs attention this week</h2>
            {loading ? <div className="cards3">{[0, 1, 2].map(i => <div key={i} className="card" style={{ height: 132 }}><span className="sk" style={{ width: '40%' }} /><span className="sk" style={{ width: '80%', height: 14 }} /><span className="sk" style={{ width: '50%' }} /></div>)}</div>
              : attention.length ? <div className="cards3">{attention.map(job => {
                const rel = relativeDue(job.due!);
                return <Link key={job.id} className="card tilt" to={`/applications?job=${encodeURIComponent(job.id)}`}
                  onMouseMove={tilt.onMouseMove} onMouseLeave={tilt.onMouseLeave}>
                  <span className={`card-when ${rel.hot ? 'hot' : ''}`}>{rel.label}</span>
                  <span className="card-next">{job.next || 'Application deadline'}</span>
                  <span className="card-co"><span className="mark sm" aria-hidden="true">{initial(job.company)}</span><span>{job.company}</span></span>
                </Link>;
              })}</div>
              : <div className="quiet">
                <div><strong>You have room to explore.</strong><p>Nothing due in your tracker this week.</p></div>
                <Link className="link" to="/jobs"><span className="u">Browse jobs</span><Glyph name="go" size={14} /></Link>
              </div>}
          </section>

          <section aria-label={whileAway.length ? 'While you were away' : 'New at companies you watch'} onMouseMove={updates.onMouseMove} onMouseLeave={updates.onMouseLeave}
            style={{ position: 'relative', display: 'flex', flexDirection: 'column', gap: 4, perspective: 900 }}>
            <h2 className="kicker" style={{ marginBottom: 8 }}>{whileAway.length ? 'While you were away' : roles.length ? 'New at companies you watch' : 'Pick up where you left off'}</h2>
            <div ref={updates.glideRef} className="glide" aria-hidden="true" style={{ left: -16, right: -16 }} />
            {roles.slice(0, ROLES_SHOWN).map(role => <button key={role.id} type="button" className="hrow" data-glide onClick={() => openRole(role)}>
              <span className="mark lg" aria-hidden="true">{initial(role.company)}</span>
              <span className="hrow-text"><span>{role.title}</span>
                <span>{role.company} · {hasPostedDate(role) ? 'posted' : 'found'} {timeAgo(postedAt(role))}</span></span>
              <Glyph name="go" className="go" />
            </button>)}
            {roles.length > ROLES_SHOWN && <p className="dsc more">And {roles.length - ROLES_SHOWN} more. Pick a company under Watching to see them all.</p>}
            {saved > 0 && <Link className="hrow" data-glide to="/applications?view=saved">
              <span className="mark lg" aria-hidden="true"><Glyph name="bookmark" width={1.5} /></span>
              <span className="hrow-text"><span>{saved} saved {saved === 1 ? 'role' : 'roles'}</span><span>Ready when you are</span></span>
              <Glyph name="go" className="go" />
            </Link>}
            <Link className="hrow" data-glide to="/jobs" onClick={() => setFeed({ companyFilter: null })}>
              <span className="mark lg" aria-hidden="true"><Glyph name="lines" width={1.5} /></span>
              <span className="hrow-text"><span className="tnum">{loading || !openCount ? 'All open roles' : `${openCount.toLocaleString('en-US')} open roles`}</span><span>Browse, or narrow to your field</span></span>
              <Glyph name="go" className="go" />
            </Link>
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
          <input className="fld sm" autoFocus aria-label="Find a company to watch" placeholder="Find a company" value={query}
            onChange={e => setQuery(e.target.value)} onKeyDown={e => { if (e.key === 'Escape') setAdding(false); }} />
          {suggestions.map(company => <button key={company.slug} type="button" className="sug" onClick={() => { toggleWatch(company.slug, company.name); setAdding(false); setQuery(''); }}>
            <span>{company.name}</span><span>{company.count} open</span>
          </button>)}
          {companies.size === 0 && <p className="dsc" style={{ margin: '4px 12px' }}>Companies appear once jobs have loaded.</p>}
          {companies.size > 0 && suggestions.length === 0 && <p className="dsc" style={{ margin: '4px 12px' }}>No company by that name.</p>}
        </div>}
        <div className="watch-list scroll" onMouseMove={e => { if (!leaving) watchGlide.onMouseMove(e); }} onMouseLeave={watchGlide.onMouseLeave}>
          <div ref={watchGlide.glideRef} className="glide" aria-hidden="true" style={{ borderRadius: 14 }} />
          {watched.length === 0 && !adding && <p className="dsc" style={{ margin: '4px 0' }}>Keep the companies you care about close. Their new roles show up here.</p>}
          {watched.map(company => <div key={company.slug} className="wrow" data-glide
            style={leaving === company.slug ? { animation: 'wFold 220ms var(--out) forwards' } : undefined}>
            <span className="mark md" aria-hidden="true">{initial(company.name)}</span>
            <button type="button" className="wrow-name" onClick={() => goCompany(company.name)} style={{ border: 0, background: 'transparent', padding: 0, textAlign: 'left' }}>
              <span>{company.name}</span><span>{openAt(company)} open {openAt(company) === 1 ? 'role' : 'roles'}{feedOnly.has(company.slug) ? ' · updates with the feed' : ''}</span>
            </button>
            <button type="button" className="icb x" aria-label={`Stop watching ${company.name}`} onClick={() => unwatch(company.slug, company.name)}>
              <Glyph name="close" size={11} width={1.8} />
            </button>
          </div>)}
        </div>
        {watched.length > 0 && <Link className="alert link" to="/settings#alerts" style={{ position: 'relative', zIndex: 1 }}>
          <span style={{ fontSize: 15, lineHeight: 1.45, color: 'var(--fg)', fontWeight: 400 }}>{alertsOn
            ? `Alerts are on for ${String(watched.length)} ${watched.length === 1 ? 'company' : 'companies'}. New roles also land here.`
            : 'Get a heads-up when a company you watch posts a new role.'}</span>
          <span className="dsc" style={{ fontSize: 13 }}>{hotWatchPreparing() ? 'Getting this ready…' : hotWatchLabel(hotWatchCheckedAt())}</span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 14, fontWeight: 500, color: 'var(--fg)' }}>
            <span className="u">{alertsOn ? 'Manage alerts' : 'Set up alerts'}</span><Glyph name="go" size={13} />
          </span>
        </Link>}
      </Panel>
    </div>
  </div>;
}

/** Says when the boards were last read only while that is recent enough to mean something. */
function hotWatchLabel(iso: string | null): string {
  const minutes = iso ? (Date.now() - Date.parse(iso)) / 60000 : Infinity;
  return minutes < 60 ? `Nightjar keeps watch on their job boards. Last look ${timeAgo(iso)}.` : 'Nightjar keeps watch on their job boards.';
}

function updatedLabel(iso: string | null, status: string): string {
  if (!iso) return status === 'error' ? 'Couldn’t check for jobs' : status === 'syncing' ? 'Checking for jobs…' : 'No job check yet';
  const ago = timeAgo(iso);
  return ago ? `Jobs updated ${/^[A-Z]/.test(ago) ? `on ${ago}` : ago}` : '';
}
