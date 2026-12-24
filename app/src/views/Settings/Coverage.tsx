import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { CompanyMark } from '@/components/CompanyMark';
import { useToast } from '@/components/Toast';
import { toggleWatch, useWatchedKeys } from '@/hooks/useWatchlist';
import { companyKey } from '@/lib/company-key';
import { AS_TYPED } from '@/lib/input';
import { showJobs } from '@/lib/open-target';
import { openExternal } from '@/lib/platform';
import { useDatabase } from '@/providers/DatabaseProvider';

interface Covered { key: string; name: string; slug: string; open: number; /** Its own job page is read, not only a community list. */ direct: boolean }
const SHOWN = 6;

export function requestUrl(company: string): string {
  return `https://github.com/skptre/nightjar/issues/new?title=${encodeURIComponent(`Add ${company}`)}&body=${encodeURIComponent(`Company: ${company}\nLink to its jobs page:\n`)}`;
}

/** Which companies Nightjar reads, and what it says about the one you're looking for. */
export async function readCoverage(read: <T>(sql: string) => Promise<T[]>): Promise<Covered[]> {
  const [listed, open] = [await read<{ slug: string; name: string }>('SELECT slug, name FROM companies_meta'),
    await read<{ name: string | null; slug: string | null; n: number }>(
      `SELECT json_extract(data, '$.company') AS name, json_extract(data, '$.company_slug') AS slug, COUNT(*) AS n FROM postings_cache
       WHERE closed_at IS NULL AND id NOT LIKE 'local-%' GROUP BY 1`)];
  const found = new Map<string, Covered>();
  for (const { slug, name } of listed) { const key = companyKey(name); if (key && !found.has(key)) found.set(key, { key, name, slug, open: 0, direct: true }); }
  for (const { name, slug, n } of open) {
    const key = companyKey(name);
    if (!key || !name) continue;
    const entry = found.get(key);
    if (entry) entry.open += n; else found.set(key, { key, name, slug: slug ?? '', open: n, direct: false });
  }
  return [...found.values()];
}

export function Coverage(): React.ReactNode {
  const { db } = useDatabase(); const { toast } = useToast(); const navigate = useNavigate();
  const [companies, setCompanies] = useState<Covered[] | null>(null);
  const [query, setQuery] = useState('');
  const watched = useWatchedKeys();
  useEffect(() => {
    let left = false;
    void readCoverage((sql) => db.query(sql)).then((found) => { if (!left) setCompanies(found); }).catch(() => undefined);
    return () => { left = true; };
  }, [db]);
  const wanted = companyKey(query);
  const matches = useMemo(() => !wanted ? [] : (companies ?? []).filter((item) => ` ${item.key}`.includes(` ${wanted}`))
    .sort((a, b) => Number(b.key === wanted) - Number(a.key === wanted) || Number(b.key.startsWith(wanted)) - Number(a.key.startsWith(wanted)) || b.open - a.open || a.name.localeCompare(b.name)), [companies, wanted]);
  if (!companies?.length) return null;
  const direct = companies.filter((item) => item.direct).length;
  return <div className="srow coverage">
    <div><label className="lbl" htmlFor="coverage-search">Companies covered</label>
      <div className="dsc">{direct.toLocaleString('en-US')} companies, read from their own job pages, plus community lists. {companies.filter((item) => item.open).length.toLocaleString('en-US')} have something open now.</div></div>
    <input id="coverage-search" className="fld sm" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Look up a company" {...AS_TYPED} />
    {wanted && <div role="status">
      {matches.length ? <ul className="coverage-list">{matches.slice(0, SHOWN).map((item) => <li key={item.key}>
        <CompanyMark name={item.name} size="sm" /><span className="coverage-name"><span>{item.name}</span>
          <span className="dim">{item.open ? `${item.open.toLocaleString('en-US')} open ${item.open === 1 ? 'role' : 'roles'}${item.direct ? '' : ', from a community list'}` : 'Nothing open for students right now'}</span></span>
        {item.open > 0 && <button type="button" className="link" onClick={() => { showJobs({ viewMode: 'all', companyFilter: item.key }); void navigate('/jobs'); }}><span className="u">See jobs</span></button>}
        {item.slug && <button type="button" className="txt" aria-label={`${watched.has(item.key) ? 'Stop watching' : 'Watch'} ${item.name}`} onClick={() => toggleWatch(item.slug, item.name)}>{watched.has(item.key) ? 'Watching' : 'Watch'}</button>}
      </li>)}</ul> : <p className="dsc">Nightjar doesn’t read {query.trim()} yet.</p>}
      {!matches.some((item) => item.key === wanted) && <button type="button" className="link" onClick={() => void openExternal(requestUrl(query.trim())).then((ok) => { if (!ok) toast('Couldn’t open GitHub. Please try again.', 'error'); })}>
        <span className="u">Ask for {query.trim()} on GitHub</span></button>}
    </div>}
  </div>;
}
