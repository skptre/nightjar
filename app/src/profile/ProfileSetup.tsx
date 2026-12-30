import { CompanyMark } from '@/components/CompanyMark';
import { AS_TYPED } from '@/lib/input';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useNavigate } from 'react-router-dom';
import { Glyph } from '@/components/Icon';
import { readWatchlist, watchAll } from '@/hooks/useWatchlist';
import { companyKey } from '@/lib/company-key';
import { postingLocations } from '@/lib/location';
import { forYou } from '@/match/match';
import { fromResume } from '@/match/from-resume';
import { useMatch } from '@/match/match-store';
import { useProfile } from '@/providers/ProfileProvider';
import { feedSnapshot, feedSubscribe } from '@/views/Feed/feed-store';
import { type PostingRowData } from '@/views/Feed/PostingRow';
import {
  CATEGORY_GROUPS, computeGradWindow, DEGREE_TYPE_OPTIONS, hasGraduation, inferRequiresSponsorship, LOOKING_FOR_OPTIONS, NOT_SAID, WORK_AUTH_OPTIONS, type Profile,
} from './types';

const STEPS = ['What are you looking for?', 'A little about you', 'Where and who'] as const;
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const PREVIEW = 3;

const blank = (): Profile => ({
  looking_for: 'internship', graduation: NOT_SAID, grad_window: [NOT_SAID, NOT_SAID], current_class_year: NOT_SAID, work_auth: NOT_SAID,
  requires_sponsorship: false, target_categories: [], locations: [], excluded_companies: [], tiers: {}, contacts: {},
});

/** The most common value of something across jobs, most frequent first. */
function common<T>(rows: readonly PostingRowData[], values: (row: PostingRowData) => T[], limit: number): T[] {
  const counts = new Map<T, number>();
  for (const row of rows) for (const value of values(row)) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1]).slice(0, limit).map(([value]) => value);
}

export function ProfileSetup(): React.ReactNode {
  const { settingUp } = useProfile();
  return settingUp ? <Setup /> : null;
}

function Setup(): React.ReactNode {
  const { profile, finishSetup } = useProfile();
  const navigate = useNavigate();
  const rootRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const [step, setStep] = useState(0);
  const [draft, setDraft] = useState<Profile>(() => profile ?? blank());
  const [place, setPlace] = useState('');
  const [company, setCompany] = useState('');
  const [watching, setWatching] = useState<{ slug: string; name: string }[]>(() => readWatchlist());
  const feed = useSyncExternalStore(feedSubscribe, feedSnapshot);
  const rows = feed.rawRows;
  const patch = (next: Partial<Profile>): void => setDraft((current) => ({ ...current, ...next }));
  // A resume in Studio fills in what it says plainly, once, for someone starting fresh.
  // Read already where setup opens from (Home, Jobs, Studio); nothing is loaded here for it.
  const match = useMatch();
  const [filled, setFilled] = useState(false);
  const tried = useRef(false);
  useEffect(() => {
    if (tried.current || profile || !match.resume) return;
    tried.current = true;
    const byId = new Map(rows.map((r) => [r.id, r.category as never]));
    const got = fromResume(match.resume.lines, match.resume.text, new Date(), match.fits, (id) => byId.get(id) ?? null);
    const next: Partial<Profile> = {};
    if (got.degree) next.degree_type = got.degree;
    if (got.graduation) { next.graduation = got.graduation; next.grad_window = computeGradWindow(got.graduation); }
    if (got.roles?.length) next.target_categories = got.roles;
    if (Object.keys(next).length) { patch(next); setFilled(true); }
  }, [profile, match.resume, match.fits, rows]);
  const skip = (): void => finishSetup(null);
  // The header stays live over setup: following one of its links, or searching from it, leaves setup.
  const leave = useRef(skip);
  leave.current = skip;
  useEffect(() => {
    const onClick = (e: MouseEvent): void => { if ((e.target as Element | null)?.closest?.('.nj-header a')) leave.current(); };
    document.addEventListener('click', onClick);
    return () => document.removeEventListener('click', onClick);
  }, []);
  const searched = useRef(feed.search);
  useEffect(() => { if (feed.search !== searched.current) leave.current(); }, [feed.search]);
  useEffect(() => { titleRef.current?.focus({ preventScroll: true }); rootRef.current?.querySelector('.setup-form')?.scrollTo?.(0, 0); }, [step]);

  const watchedKeys = useMemo(() => new Set(watching.map((c) => companyKey(c.name))), [watching]);
  const matches = useMemo(() => forYou(rows, draft, { watched: watchedKeys }), [rows, draft, watchedKeys]);
  const fitting = useMemo(() => matches.map((item) => item.posting), [matches]);
  const cities = useMemo(() => common(fitting, (row) => postingLocations(row.locations, row.location).filter((p) => /, [A-Z]{2}$/.test(p) && !p.startsWith('Remote')), 11), [fitting]);
  const companies = useMemo(() => {
    const bySlug = new Map<string, { slug: string; name: string; count: number }>();
    for (const row of company.trim() ? rows : fitting) {
      const key = companyKey(row.company);
      const entry = bySlug.get(key);
      if (entry) entry.count++; else if (row.company_slug && key) bySlug.set(key, { slug: row.company_slug, name: row.company, count: 1 });
    }
    const query = company.trim().toLowerCase();
    return [...bySlug.values()].filter((c) => !watchedKeys.has(companyKey(c.name)) && c.name.toLowerCase().includes(query))
      .sort((a, b) => (query ? Number(b.name.toLowerCase().startsWith(query)) - Number(a.name.toLowerCase().startsWith(query)) : 0) || b.count - a.count).slice(0, 10);
  }, [rows, fitting, company, watchedKeys]);

  const known = hasGraduation(draft.graduation);
  const [year, month] = known ? draft.graduation.split('-') as [string, string] : ['', '05'];
  const thisYear = new Date().getFullYear();
  const setGraduation = (y: string, m: string): void => {
    const graduation = y ? `${y}-${m}` : NOT_SAID;
    patch({ graduation, grad_window: computeGradWindow(graduation) });
  };
  const addPlace = (value: string): void => {
    const next = value.trim();
    if (next && !draft.locations.some((l) => l.toLowerCase() === next.toLowerCase())) patch({ locations: [...draft.locations, next] });
    setPlace('');
  };
  const flip = (field: 'target_categories' | 'locations', value: string): void => setDraft((current) => ({ ...current,
    [field]: current[field].includes(value) ? current[field].filter((v) => v !== value) : [...current[field], value] }));
  const finish = (): void => {
    const typed = place.trim();
    watchAll(watching);
    finishSetup(typed && !draft.locations.includes(typed) ? { ...draft, locations: [...draft.locations, typed] } : draft);
    navigate('/jobs');
  };
  const auth = WORK_AUTH_OPTIONS.find((o) => o.value === draft.work_auth);

  return <div ref={rootRef} className="setup" role="dialog" aria-labelledby="setup-title">
    <div className="setup-main">
      <form className="setup-form scroll" onSubmit={(e) => { e.preventDefault(); if (step < 2) setStep(step + 1); else finish(); }}>
        <div key={step} className="setup-step">
          <h1 id="setup-title" ref={titleRef} tabIndex={-1} className="setup-title">{STEPS[step]}</h1>
          {filled && step < 2 && <p className="setup-from">Filled in from your resume. Change anything that’s off.</p>}

          {step === 0 && <>
            <div className="seg lg" role="group" aria-label="Kind of role">{LOOKING_FOR_OPTIONS.map((o) =>
              <button key={o.value} type="button" aria-pressed={draft.looking_for === o.value} onClick={() => patch({ looking_for: o.value })}>{o.label}</button>)}</div>
            {CATEGORY_GROUPS.map((group) => <div key={group.label} className="setup-group" role="group" aria-label={group.label}>
              <span className="flab">{group.label}</span>
              <div className="chips">{group.options.map((o) => <button key={o.value} type="button" className="chip" aria-pressed={draft.target_categories.includes(o.value)}
                onClick={() => flip('target_categories', o.value)}>{SETUP_LABEL[o.value] ?? o.shortLabel}</button>)}</div>
            </div>)}
          </>}

          {step === 1 && <>
            <div className="setup-group" role="group" aria-label="Degree">
              <span className="flab">Working toward</span>
              <div className="chips">{DEGREE_TYPE_OPTIONS.map((o) => <button key={o.value} type="button" className="chip" aria-pressed={draft.degree_type === o.value}
                onClick={() => patch({ degree_type: draft.degree_type === o.value ? undefined : o.value })}>{o.label}</button>)}</div>
            </div>
            <div className="setup-group" role="group" aria-label="Graduation">
              <span className="flab">Graduating</span>
              <div className="chips">{Array.from({ length: 6 }, (_, i) => String(thisYear + i)).map((y) =>
                <button key={y} type="button" className="chip tnum" aria-pressed={year === y} onClick={() => setGraduation(year === y ? '' : y, month)}>{y}</button>)}</div>
              <div className="exp" style={{ gridTemplateRows: known ? '1fr' : '0fr' }}><div {...(!known ? { inert: true } : {})}>
                <select className="fld sm setup-month" aria-label="Graduation month" value={month} onChange={(e) => setGraduation(year, e.target.value)}>
                  {MONTHS.map((label, i) => <option key={label} value={String(i + 1).padStart(2, '0')}>{label}</option>)}
                </select>
              </div></div>
            </div>
            <div className="setup-group" role="group" aria-label="Work authorization">
              <span className="flab">Working in the US</span>
              <div className="chips">{WORK_AUTH_OPTIONS.map((o) => <button key={o.value} type="button" className="chip" aria-pressed={draft.work_auth === o.value}
                onClick={() => patch(draft.work_auth === o.value ? { work_auth: NOT_SAID, requires_sponsorship: false }
                  : { work_auth: o.value, requires_sponsorship: inferRequiresSponsorship(o.value) ?? false })}>{o.label}</button>)}</div>
              <div className="exp" style={{ gridTemplateRows: auth?.requiresSponsorship === null ? '1fr' : '0fr' }}><div {...(auth?.requiresSponsorship === null ? {} : { inert: true })}>
                <div className="setup-ask"><span>Will you need a company to sponsor a visa?</span>
                  <div className="seg">{([[true, 'Yes'], [false, 'No']] as const).map(([value, label]) =>
                    <button key={label} type="button" aria-pressed={draft.requires_sponsorship === value} onClick={() => patch({ requires_sponsorship: value })}>{label}</button>)}</div></div>
              </div></div>
            </div>
          </>}

          {step === 2 && <>
            <div className="setup-group" role="group" aria-label="Places">
              <label className="flab" htmlFor="setup-place">Places you’d like to be</label>
              <input id="setup-place" className="fld" value={place} placeholder="A city or state, then Enter" {...AS_TYPED} onChange={(e) => setPlace(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter' && place.trim()) { e.preventDefault(); addPlace(place); } }} />
              <div className="chips">
                {[...draft.locations, ...['Remote', ...cities].filter((c) => !draft.locations.includes(c))].map((c) => <button key={c} type="button" className="chip"
                  aria-pressed={draft.locations.includes(c)} onClick={() => flip('locations', c)}>{c}</button>)}
              </div>
            </div>
            <div className="setup-group" role="group" aria-label="Companies to watch">
              <label className="flab" htmlFor="setup-company">Companies to watch</label>
              <input id="setup-company" className="fld" value={company} placeholder="Find a company" {...AS_TYPED} onChange={(e) => setCompany(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter' && company.trim()) { e.preventDefault(); if (companies[0]) { setWatching([...watching, companies[0]]); setCompany(''); } } }} />
              <div className="chips">
                {watching.map((c) => <button key={c.slug} type="button" className="chip" aria-pressed="true" onClick={() => setWatching(watching.filter((w) => w !== c))}>{c.name}</button>)}
                {companies.map((c) => <button key={c.slug} type="button" className="chip" aria-pressed="false" onClick={() => { setWatching([...watching, c]); setCompany(''); }}>{c.name}</button>)}
                {company.trim() && !companies.length && <span className="dim">No company by that name has open roles right now.</span>}
              </div>
            </div>
          </>}
        </div>
      </form>

      <aside className="setup-side" aria-label="Jobs that fit">
        {rows.length ? <>
          <p className="setup-count" role="status"><strong className="tnum">{matches.length.toLocaleString('en-US')}</strong> {matches.length === 1 ? 'job fits' : 'jobs fit'}</p>
          <ul>{matches.slice(0, PREVIEW).map(({ posting }) => <li key={posting.id} className="fadein">
            <CompanyMark name={posting.company} />
            <span><span>{posting.title}</span><span>{posting.company}</span></span>
          </li>)}</ul>
          {!matches.length && <p className="dsc">Nothing open fits all of that today. New jobs arrive every hour, and you can widen this any time.</p>}
        </> : <>
          <p className="setup-count" role="status">Getting today’s jobs…</p>
          <ul aria-hidden="true">{Array.from({ length: PREVIEW }, (_, i) => <li key={i}><span className="mark" /><span style={{ gap: 8 }}><span className="sk" style={{ width: `${String(62 + (i * 17) % 30)}%` }} /><span className="sk" style={{ width: '40%' }} /></span></li>)}</ul>
        </>}
      </aside>
    </div>
    <footer className="setup-foot">
      <button type="button" className="txt setup-skip" onClick={skip}>Skip for now</button>
      <span className="setup-dots" role="img" aria-label={`Step ${String(step + 1)} of 3`}>{STEPS.map((s, i) => <span key={s} className={i === step ? 'on' : ''} />)}</span>
      <div>
        {step > 0 && <button type="button" className="ghost" onClick={() => setStep(step - 1)}>Back</button>}
        <button type="button" className="solid" onClick={() => { if (step < 2) setStep(step + 1); else finish(); }}>{step < 2 ? 'Continue' : 'Show my jobs'}{step === 2 && <Glyph name="go" size={14} />}</button>
      </div>
    </footer>
  </div>;
}

const SETUP_LABEL: Record<string, string> = {
  swe: 'Software', 'data-ml': 'Data & ML', hardware: 'Hardware & embedded', mechE: 'Mechanical', ECE: 'Electrical & computer', aero: 'Aerospace', civil: 'Civil', chemE: 'Chemical', bioE: 'Biomedical',
  quant: 'Quant', product: 'Product management', people: 'HR & recruiting', legal: 'Legal & policy',
};
