import { useMemo } from 'react';
import { CompanyMark } from '@/components/CompanyMark';
import { Glyph } from '@/components/Icon';
import { findWatched, setWatchKind, toggleWatch, useWatchlist } from '@/hooks/useWatchlist';
import { companyKey } from '@/lib/company-key';
import { timeAgo } from '@/lib/dates';
import { isTracked, postedAt, type PostingRowData } from './PostingRow';

/** One company, at the top of its own list: what it has open, where the user stands with it, and what to hear about. */
export function CompanyBar({ rows, name, canFit }: { rows: PostingRowData[]; name: string; canFit: boolean }): React.ReactNode {
  const watched = useWatchlist();
  const key = companyKey(name);
  const { open, tracked, newest, slug } = useMemo(() => {
    const own = rows.filter((row) => companyKey(row.company) === key);
    return { open: own.length, tracked: own.filter((row) => isTracked(row.application_status)).length, slug: own[0]?.company_slug ?? '',
      newest: own.map(postedAt).sort((a, b) => Date.parse(b) - Date.parse(a))[0] };
  }, [rows, key]);
  if (!open || !slug) return null;
  const entry = findWatched(watched, slug, name);
  return <section className="company-bar" aria-label={name}>
    <CompanyMark name={name} size="lg" />
    <div className="company-text"><h2>{name}</h2>
      <p>{[`${String(open)} open ${open === 1 ? 'role' : 'roles'}`, newest && `newest ${timeAgo(newest)}`, tracked && `${String(tracked)} in your tracker`].filter(Boolean).join(' · ')}</p></div>
    <div className="company-acts">
      {entry && canFit && <><span className="company-alerts">Alerts for</span><div className="seg soft" role="group" aria-label={`Which roles at ${name} to hear about`}>
        <button type="button" aria-pressed={entry.only !== 'fit'} onClick={() => setWatchKind(slug, name, undefined)}>every role</button>
        <button type="button" aria-pressed={entry.only === 'fit'} onClick={() => setWatchKind(slug, name, 'fit')}>ones that fit me</button>
      </div></>}
      <button type="button" className="icb pillbtn" aria-pressed={Boolean(entry)} aria-label={`${entry ? 'Stop watching' : 'Watch'} ${name}`} onClick={() => toggleWatch(slug, name)}>
        <Glyph name={entry ? 'check' : 'watch'} size={13} />{entry ? 'Watching' : 'Watch'}</button>
    </div>
  </section>;
}
