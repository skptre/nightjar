import { useEffect, useMemo, useRef, useState } from 'react';
import { CompanyMark } from '@/components/CompanyMark';
import { Glyph } from '@/components/Icon';
import { useToast } from '@/components/Toast';
import { permissionNote, payLine, whoCanApply } from '@/details/highlights';
import { useDialogFocus } from '@/hooks/useDialogFocus';
import { noteApplyOpened } from '@/lib/apply-return';
import { openExternal } from '@/lib/platform';
import { postingLocations } from '@/lib/location';
import { MODE_LABEL } from '@/details/highlights';
import { explainFit } from '@/match/match';
import { useDatabase } from '@/providers/DatabaseProvider';
import { useProfile } from '@/providers/ProfileProvider';
import { CURRENT_JOBS_QUERY, parsePostingRow, type PostingQueryRow } from '@/views/Feed/feed-load';
import { ageLong, hasPostedDate, postedAt, workMode, type PostingRowData } from '@/views/Feed/PostingRow';
import { shortDate } from './stages';

export interface Comparable { id: string; company: string; title: string; deadline: string | null; notes: string | null }
const MOST = 3;

/** Two or three saved jobs next to each other, on the things people choose by. */
export function CompareSheet({ open, first, jobs, onClose }: { open: boolean; first: string | null; jobs: Comparable[]; onClose: () => void }): React.ReactNode {
  const { db } = useDatabase(); const { toast } = useToast(); const { profile } = useProfile();
  const [picked, setPicked] = useState<string[]>([]);
  const [postings, setPostings] = useState<Map<string, PostingRowData>>(new Map());
  const [failed, setFailed] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useDialogFocus(ref, open, onClose);
  useEffect(() => {
    if (!open) return;
    const start = first && jobs.some((job) => job.id === first) ? [first] : [];
    setPicked([...start, ...jobs.map((job) => job.id).filter((id) => id !== first)].slice(0, first ? 2 : MOST));
    requestAnimationFrame(() => (ref.current?.querySelector<HTMLElement>('select') ?? ref.current?.querySelector<HTMLElement>('.compare-tools .round'))?.focus({ preventScroll: true }));
  }, [open, first]);
  const missing = picked.filter((id) => !postings.has(id)).join('\n');
  useEffect(() => {
    if (!open || !missing) return;
    let left = false;
    setFailed(false);
    const ids = missing.split('\n');
    void db.query<PostingQueryRow>(`${CURRENT_JOBS_QUERY} AND p.id IN (${ids.map(() => '?').join(',')})`, ids).then((rows) => {
      if (!left) setPostings((had) => new Map([...had, ...rows.flatMap((row) => { const posting = parsePostingRow(row); return posting ? [[row.id, posting] as const] : []; })]));
    }).catch(() => { if (!left) setFailed(true); });
    return () => { left = true; };
  }, [db, open, missing]);

  const columns = picked.flatMap((id) => { const job = jobs.find((item) => item.id === id); return job ? [{ job, posting: postings.get(id) ?? null }] : []; });
  const rows = useMemo(() => {
    const list = (lines: string[] | undefined): React.ReactNode => lines?.length ? <ul>{lines.map((line) => <li key={line}>{line}</li>)}</ul> : null;
    const make: [string, (job: Comparable, posting: PostingRowData) => React.ReactNode][] = [
      ['Check this first', (_, posting) => { const fit = profile ? explainFit(posting, profile) : null; const text = fit ? [...fit.against, ...(fit.ask ? [fit.ask] : [])].join(' · ') : ''; return text ? <span className={fit!.against.length ? 'warn' : ''}>{text}</span> : null; }],
      ['Pay', (_, posting) => payLine(posting.highlights?.pay) ?? posting.pay_label ?? null],
      ['Where', (_, posting) => { const mode = workMode(posting); return [postingLocations(posting.locations, posting.location).slice(0, 4).join('; '), mode && mode !== 'remote' ? MODE_LABEL[mode] : ''].filter(Boolean).join(' · ') || null; }],
      ['Apply by', (job) => job.deadline ? shortDate(job.deadline) : null],
      ['Posted', (_, posting) => `${hasPostedDate(posting) ? '' : 'Found '}${hasPostedDate(posting) ? ageLong(postedAt(posting)) : ageLong(postedAt(posting)).toLowerCase()}`],
      ['Who can apply', (_, posting) => [whoCanApply(posting.highlights), permissionNote(posting.highlights)?.text].filter(Boolean).join(' · ') || null],
      ['What you’d do', (_, posting) => list(posting.highlights?.responsibilities)],
      ['What they look for', (_, posting) => list(posting.highlights?.looks_for)],
      ['Your notes', (job) => job.notes?.trim() || null],
    ];
    return make.map(([label, cell]) => ({ label, cells: columns.map(({ job, posting }) => posting ? cell(job, posting) : null) })).filter((row) => row.cells.some(Boolean));
  }, [columns, profile]);

  const choose = (at: number, id: string): void => setPicked((had) => { const next = [...had]; if (id) next[at] = id; else next.splice(at, 1); return next; });
  const apply = (posting: PostingRowData): void => { noteApplyOpened(posting); void openExternal(posting.url).then((ok) => { if (!ok) toast('Couldn’t open this job link.', 'error'); }); };
  const spare = jobs.filter((job) => !picked.includes(job.id));
  const loading = columns.some((column) => !column.posting);
  return <div ref={ref} role="dialog" aria-modal="true" aria-labelledby="compare-title" className={`sheet form-sheet compare-sheet ${open ? 'on' : ''}`} {...(!open ? { inert: true } : {})}>
    <div className="compare-top"><h2 id="compare-title" className="sheet-title">Compare</h2>
      <span className="compare-tools">{picked.length < MOST && spare.length > 0 && <button type="button" className="icb pillbtn" onClick={() => setPicked([...picked, spare[0]!.id])}><Glyph name="plus" size={13} />Add another</button>}
        <button type="button" className="icb round" aria-label="Close" onClick={onClose}><Glyph name="close" size={13} /></button></span></div>
    <div className="compare-scroll scroll" tabIndex={0} role="region" aria-label="Jobs side by side">
      <table className="compare" style={{ '--n': columns.length } as React.CSSProperties}>
        <thead><tr><td />{columns.map(({ job, posting }, at) => <th key={job.id} scope="col">
          <span className="compare-co"><CompanyMark name={job.company} size="md" /><span>{job.company}</span></span>
          <span className="compare-role">{job.title}</span>
          {(spare.length > 0 || picked.length > 2) && <select className="fld sm" value={job.id} aria-label={`Job ${String(at + 1)}`} onChange={(e) => choose(at, e.target.value)}>
            {[job, ...spare].map((item) => <option key={item.id} value={item.id}>{item.company} · {item.title}</option>)}
            {picked.length > 2 && <option value="">Take this one out</option>}
          </select>}
          {posting && <button type="button" className="link" onClick={() => apply(posting)}><span className="u">Apply</span><Glyph name="ext" size={12} /></button>}
        </th>)}</tr></thead>
        <tbody>{rows.map((row) => <tr key={row.label}><th scope="row">{row.label}</th>{row.cells.map((cell, i) => <td key={columns[i]!.job.id}>{cell ?? <span className="dim">{!columns[i]!.posting ? '' : row.label === 'Your notes' || row.label === 'Apply by' ? '–' : row.label === 'Check this first' ? 'Nothing found' : 'Not stated'}</span>}</td>)}</tr>)}</tbody>
      </table>
      {loading && <p className="desc-note" role="status">{failed ? 'Couldn’t load these jobs. Close this and try again.' : 'Loading…'}</p>}
    </div>
  </div>;
}
