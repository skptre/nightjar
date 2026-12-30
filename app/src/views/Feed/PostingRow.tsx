import { CompanyMark } from '@/components/CompanyMark';
import type { DomainValue } from '@/classify/role-taxonomy';
import { Fragment, memo, useMemo, useState } from 'react';
import { Glyph } from '@/components/Icon';
import { type CategoryValue } from '@/classify/types';
import { previewLines, useJobDetails } from '@/details/useJobDetails';
import { permissionNote, MODE_LABEL, whoCanApply, type Highlights, type WorkMode } from '@/details/highlights';
import { locationSummary, postingLocations } from '@/lib/location';
import { findWatched, toggleWatch, useWatchlist } from '@/hooks/useWatchlist';
import { FITS_GRADUATION, type Fit } from '@/match/match';
import type { JobFit } from '@/match/engine';
import { ScoreRing } from '@/components/ScoreRing';
import { BAND_LABEL, band, summarize, showsOf } from '@/match/labels';
import { useMatch } from '@/match/match-store';
import { matchedParts } from './filters';

export interface PostingRowData {
  id: string;
  company: string;
  company_slug: string;
  title: string;
  location: string;
  locations: string[];
  url: string;
  source: string;
  first_seen_at: string;
  /** When the company posted it, from the job board; absent for some sources (Workday). */
  posted_at?: string | null;
  closed_at: string | null;
  category: string | null;
  category_tags: CategoryValue[];
  domain_tags?: DomainValue[];
  term: string | null;
  eligibility: string | null;
  score: number | null;
  score_breakdown: string | null;
  compensation: string | null;
  /** Set when one row stands for a job open at many stores; its link is the employer's own list. */
  openings?: number | null;
  /** Short pay for the list column ("$52/hr"), from the details cache. */
  pay_label?: string | null;
  /** Poller-extracted highlights; absent for listings synced before they existed. */
  highlights?: Highlights | null;
  /** What the community list says, for when the description doesn't. Used for matching only. */
  listed?: Pick<Highlights, 'degrees' | 'auth'> | undefined;
  /** The terms it hires for, when listed. */
  terms?: string[] | undefined;
  description_available?: boolean;
  description_text?: string | null;
  description_status?: string | undefined;
  application_status?: string | null;
}

export type PostingAction = 'save' | 'skip' | 'apply' | 'open';

export function isTracked(status: string | null | undefined): boolean {
  return Boolean(status && !['new', 'skipped'].includes(status));
}

function ageDays(iso: string): number {
  const diff = Date.now() - new Date(iso).getTime();
  return Number.isFinite(diff) ? Math.max(0, Math.floor(diff / 86400000)) : 0;
}

/**
 * When the company posted the job. Falls back to when Nightjar first found it,
 * for sources that don't say (or give a date in the future).
 */
export function postedAt(posting: Pick<PostingRowData, 'posted_at' | 'first_seen_at'>): string {
  return companyDate(posting) ?? posting.first_seen_at;
}

type Dated = Pick<PostingRowData, 'posted_at' | 'first_seen_at'>;
function companyDate(posting: Dated): string | null {
  const posted = posting.posted_at ? Date.parse(posting.posted_at) : NaN;
  return Number.isFinite(posted) && posted <= Date.now() + 86400000 ? new Date(posted).toISOString() : null;
}

/** Whether the date shown is the company's, or only when Nightjar found the job. */
export function hasPostedDate(posting: Dated): boolean {
  return companyDate(posting) !== null;
}

/** "2d", "3w", "4mo". */
export function ageShort(iso: string): string {
  if (!iso) return '';
  const hours = Math.floor((Date.now() - new Date(iso).getTime()) / 3600000);
  if (!Number.isFinite(hours)) return '';
  if (hours < 24) return hours < 1 ? 'now' : `${String(hours)}h`;
  const d = ageDays(iso);
  if (d < 7) return `${String(d)}d`;
  if (d < 60) return `${String(Math.round(d / 7))}w`;
  return `${String(Math.round(d / 30))}mo`;
}

/** "2 days ago", "A week ago". */
export function ageLong(iso: string): string {
  if (!iso) return 'Not listed';
  const d = ageDays(iso);
  if (d === 0) return 'Today';
  if (d === 1) return 'Yesterday';
  if (d < 7) return `${String(d)} days ago`;
  const w = Math.round(d / 7);
  if (d < 60) return w === 1 ? 'A week ago' : `${String(w)} weeks ago`;
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

/** "Dec 21, 2026". Boards that give only a day send midnight UTC, which is the evening before in New York. */
export function calendarDay(at: Date, year = true): string {
  return at.toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(year ? { year: 'numeric' } : {}), ...(at.toISOString().includes('T00:00:00') ? { timeZone: 'UTC' } : {}) });
}

/** "Posted Dec 21, 2026", or "Found" when the company gave no date. */
export function exactDate(posting: Dated): string {
  const at = new Date(postedAt(posting));
  return Number.isFinite(at.getTime()) ? `${hasPostedDate(posting) ? 'Posted' : 'Found'} ${calendarDay(at)}` : 'Date not listed';
}

/** On-site, hybrid or remote: what the posting says, or Remote when that is the only location listed. */
export function workMode(posting: Pick<PostingRowData, 'highlights' | 'locations' | 'location'>): WorkMode | null {
  if (posting.highlights?.mode) return posting.highlights.mode;
  const places = postingLocations(posting.locations, posting.location);
  return places.length && places.every(place => place.startsWith('Remote')) ? 'remote' : null;
}

/** "TX 61 · FL 40 · GA 22 and 38 more states", for a job at hundreds of stores. */
export function placesByState(places: readonly string[]): string {
  const count = new Map<string, number>();
  for (const place of places) { const state = /, ([A-Z]{2})$/.exec(place)?.[1]; if (state) count.set(state, (count.get(state) ?? 0) + 1); }
  const top = [...count].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const more = top.length - 8;
  return top.slice(0, 8).map(([state, n]) => `${state} ${String(n)}`).join('  ·  ') + (more > 0 ? ` and ${String(more)} more ${more === 1 ? 'state' : 'states'}` : '');
}

export function cityLabel(posting: PostingRowData): string {
  if (posting.openings) return `${String(postingLocations(posting.locations, posting.location).length)} cities`;
  const place = locationSummary(posting.locations, posting.location);
  const mode = workMode(posting);
  // "Remote, TX" already says it.
  if (!mode || (mode === 'remote' && place.startsWith('Remote'))) return place;
  // The work mode alone beats "Not listed · On-site" or "Remote · Remote".
  // A board's "Remote" next to a posting that asks people in: the posting is right.
  if (place === 'Not listed' || place === 'Remote') return MODE_LABEL[mode];
  return `${place} · ${MODE_LABEL[mode]}`;
}

interface PreviewGroup { label: string; lines: string[]; /** Lines cut from the posting, which can open it there. */ quoted?: boolean; note?: { text: string; warn: boolean } | null }

/**
 * The expanded row: anything that rules you out first, then what you'd do, what they
 * want and who can apply. Unknown parts are left out.
 */
export function previewGroups(h: Highlights | null | undefined, fallback: string[], fit: Fit | null = null): PreviewGroup[] {
  const groups: PreviewGroup[] = [];
  if (h?.responsibilities?.length) groups.push({ label: 'Responsibilities', lines: h.responsibilities, quoted: true });
  if (h?.looks_for?.length) groups.push({ label: 'What they look for', lines: h.looks_for, quoted: true });
  if (!groups.length && fallback.length) groups.push({ label: 'From the description', lines: fallback, quoted: true });
  const who = whoCanApply(h);
  let auth = permissionNote(h);
  const against = fit?.against ?? [];
  // Said once, at the top, when it rules this person out.
  if (auth && against.some((text) => auth!.text.includes(text))) auth = null;
  // Against a profile, a rule that doesn't rule this person out is only a fact.
  if (auth && fit) auth = { ...auth, warn: false };
  const lines = [who, fit?.good.includes(FITS_GRADUATION) ? 'Matches when you graduate' : null, fit?.ask].filter((line): line is string => Boolean(line));
  const whoGroup: PreviewGroup | null = lines.length || auth ? { label: 'Who can apply', lines, note: auth } : null;
  // With no profile to check it against, a rule that can rule someone out comes first.
  if (whoGroup) { if (auth?.warn) groups.unshift(whoGroup); else groups.push(whoGroup); }
  if (against.length) groups.unshift({ label: 'Check this first', lines: [], note: { text: against.join(' · '), warn: true } });
  return groups;
}

export interface BookmarkPop { id: string; on: boolean; n: number }
export function popAnim(pop: BookmarkPop | null, id: string): { bm: string; ring: string } {
  if (!pop || pop.id !== id) return { bm: 'none', ring: 'none' };
  const k = pop.n % 2 ? 'A' : 'B';
  return { bm: `${pop.on ? 'bmPop' : 'bmOff'}${k} 320ms ease both`, ring: pop.on ? `ring${k} 360ms var(--out) both` : 'none' };
}

export function Bookmark({ posting, pop, size = 18, onToggle, keyed = false }: { posting: PostingRowData; pop: BookmarkPop | null; size?: number; onToggle: () => void; /** S does this right now. */ keyed?: boolean }): React.ReactNode {
  const saved = isTracked(posting.application_status);
  const anim = popAnim(pop, posting.id);
  return <button type="button" className="bm" onClick={onToggle} aria-pressed={saved} title={`${saved ? 'Take this save back' : 'Save'}${keyed ? ' (S)' : ''}`}
    aria-label={`${saved ? 'Remove bookmark' : 'Bookmark'}: ${posting.title || 'Untitled role'}`}>
    <span className="ring" aria-hidden="true" style={{ animation: anim.ring }} />
    <svg width={size} height={size} viewBox="0 0 16 16" fill={saved ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round"
      aria-hidden="true" style={{ animation: anim.bm }}><path d="M4.5 2.5h7a.5.5 0 0 1 .5.5v10.5l-4-2.75-4 2.75V3a.5.5 0 0 1 .5-.5z" /></svg>
  </button>;
}

interface PostingRowProps {
  posting: PostingRowData;
  open: boolean;
  anim: string | null;
  pop: BookmarkPop | null;
  dataToken?: string | number | null;
  /** Arrived since the last look and not opened yet. */
  fresh?: boolean;
  /** Opened before. */
  viewed?: boolean;
  /** What tells it apart from another opening that reads the same. */
  note?: string | undefined;
  /** The words being searched for, to mark in the title. */
  query?: string;
  /** How it suits this person; worked out only when opened. */
  fitOf?: ((posting: PostingRowData) => Fit | null) | undefined;
  /** How well their resume fits it: undefined with no resume, null while it's being worked out. */
  match?: JobFit | null | undefined;
  onToggle: (id: string) => void;
  onSave: (id: string) => void;
  onApply: (id: string) => void;
  onTailor?: ((id: string) => void) | undefined;
  onHide: (id: string) => void;
  onReadFull: (id: string, row: HTMLElement | null, quote?: string) => void;
}

/** A title or company with the searched words standing out. */
function Marked({ text, query }: { text: string; query: string }): React.ReactNode {
  const parts = query.trim() ? matchedParts(text, query) : [];
  if (!parts.length) return text;
  let at = 0;
  return <>{parts.map(([from, to]) => { const before = text.slice(at, from); at = to; return <Fragment key={from}>{before}<mark className="hit">{text.slice(from, to)}</mark></Fragment>; })}{text.slice(at)}</>;
}

function WatchLink({ posting, open }: { posting: PostingRowData; open: boolean }): React.ReactNode {
  const following = Boolean(findWatched(useWatchlist(), posting.company_slug, posting.company));
  return <button type="button" className="txt watch-link" tabIndex={open ? 0 : -1} aria-pressed={following}
    onClick={() => toggleWatch(posting.company_slug, posting.company)}>
    <Glyph name={following ? 'check' : 'watch'} size={14} />{following ? 'Watching' : 'Watch'} {posting.company}
  </button>;
}

/** The resume's fit as one number, quiet unless it's strong. */
function MatchCell({ fit }: { fit: JobFit | null }): React.ReactNode {
  if (!fit) return <span className="jrow-cell c-match wait" aria-hidden="true"><i /></span>;
  if (fit.score === null) return <span className="jrow-cell c-match none" title={fit.described ? 'The posting lists nothing to match against' : 'Its description hasn’t arrived yet; the match follows when it does'}>–</span>;
  const s = summarize(fit.asks), b = band(fit.score);
  return <span className={`jrow-cell c-match m-${b}${s.total ? '' : ' bg-only'}`}>
    <ScoreRing score={fit.score} muted={!s.total} title={`${BAND_LABEL[b]}. ${s.total ? `Your resume ${showsOf(s.shown, s.total)}${s.partly ? `, and part of ${String(s.partly)} more` : ''}.` : 'It lists nothing to check, so this follows your background.'}`} />
  </span>;
}

/** What the resume has and lacks for this job, in two lines. */
function MatchGroup({ fit }: { fit: JobFit }): React.ReactNode {
  const s = summarize(fit.asks, useMatch().resume?.lines);
  return <div className="hl-group match-group">
    <p className="hl-label">{s.total ? `Your resume ${showsOf(s.shown, s.total)}` : 'Your match'}</p>
    <ul className="hl-list">
      {s.have.length > 0 && <li><span><b className="mg-k">Has</b>{s.have.join(', ')}</span></li>}
      {s.missing.length > 0 && <li><span><b className="mg-k">Missing</b>{s.missing.join(', ')}</span></li>}
      {!s.total && <li><span>It lists nothing to check against, so the score follows how close your background is.</span></li>}
    </ul>
  </div>;
}

/** A job row that opens in place to show highlights, with the full posting a click away. */
export const PostingRow = memo(function PostingRow({ posting, open, anim, pop, dataToken, fresh = false, viewed = false, note, query = '', fitOf, match, onToggle, onSave, onApply, onTailor, onHide, onReadFull }: PostingRowProps): React.ReactNode {
  // Load the preview the first time the row opens, and keep it while it folds away.
  const [armed, setArmed] = useState(open);
  if (open && !armed) setArmed(true);
  // Poller highlights need no loading; listings without them fall back to reading the description.
  const extracted = Boolean(posting.highlights?.responsibilities?.length || posting.highlights?.looks_for?.length);
  const loaded = useJobDetails(armed && !extracted ? posting : null, dataToken);
  const fit = useMemo(() => armed ? fitOf?.(posting) ?? null : null, [armed, fitOf, posting]);
  const groups = previewGroups(posting.highlights, extracted ? [] : previewLines(loaded.highlights, loaded.blocks), fit);
  const title = posting.title || 'Untitled role';
  const allLocations = postingLocations(posting.locations, posting.location);
  const place = cityLabel(posting);
  const age = ageShort(postedAt(posting));
  const dated = hasPostedDate(posting);
  const settled = extracted || loaded.details !== null || loaded.failed;
  return <div role="listitem" className={`jrow ${open ? 'open' : ''} ${fresh ? 'fresh' : viewed ? 'viewed' : ''}`} data-id={posting.id} data-glide data-noglide={open ? '' : undefined}
    style={anim ? { animation: anim } : undefined}>
    <div className="rz">
      <div className="jrow-line">
        <button type="button" className={`jrow-main cols jobs-cols${match !== undefined ? ' with-match' : ''}`} aria-expanded={open}
          aria-label={`${title}, ${posting.company}${note ? `, ${note}` : ''}${match?.score != null ? `, ${BAND_LABEL[band(match.score)].toLowerCase()} ${String(match.score)}` : ''}, ${place}, ${posting.pay_label ?? 'pay not listed'}, ${dated ? 'posted' : 'found'} ${ageLong(postedAt(posting)).toLowerCase()}${fresh ? ', new' : viewed ? ', opened before' : ''}`} onClick={() => onToggle(posting.id)}>
          <span className="jrow-role">
            <CompanyMark name={posting.company} />
            <span><span className="jrow-title" title={title}>{fresh && <span className="new-dot" aria-hidden="true" />}<Marked text={title} query={query} /></span><span className="jrow-co"><Marked text={posting.company} query={query} />{note && <span className="jrow-note"> · {note}</span>}</span></span>
          </span>
          {match !== undefined && <MatchCell fit={match} />}
          <span className="jrow-cell c-loc" title={posting.openings ? placesByState(allLocations) : allLocations.join('; ') || 'Location not listed'}>{place}</span>
          <span className={`jrow-cell c-pay ${posting.pay_label ? 'pay' : 'none'}`} title={posting.pay_label ? undefined : 'The posting doesn’t give a pay figure'}>
            {posting.pay_label ?? '–'}
          </span>
          <span className="jrow-cell age" title={dated ? exactDate(posting) : `${exactDate(posting)}. The company doesn’t give a posting date.`}>
            {!dated && <span className="found">Found </span>}{age}
          </span>
        </button>
        <Bookmark posting={posting} pop={pop} onToggle={() => onSave(posting.id)} keyed={open} />
      </div>
      <div className="exp" style={{ gridTemplateRows: open ? '1fr' : '0fr' }}>
        <div>
          {armed && <div className="jrow-body" data-body aria-hidden={!open} style={{ opacity: open ? 1 : 0 }}>
            {!settled ? <div style={{ display: 'flex', flexDirection: 'column', gap: 12, maxWidth: 560 }} aria-label="Loading highlights" role="status">
              <span className="sk" style={{ width: '92%' }} /><span className="sk" style={{ width: '78%' }} /><span className="sk" style={{ width: '64%' }} />
            </div> : groups.length || match ? <div className="hl-groups">{match && <MatchGroup fit={match} />}{groups.map(group => <div key={group.label} className="hl-group">
              <p className="hl-label">{group.label}</p>
              <ul className="hl-list">{[...(group.note?.warn ? [group.note] : []), ...group.lines.map(text => ({ text, warn: false })), ...(group.note && !group.note.warn ? [group.note] : [])]
                .map((line, k) => <li key={k} className={line.warn ? 'hl-warn' : undefined}>{group.quoted
                  ? <button type="button" className="hl-quote" tabIndex={open ? 0 : -1} title="See this in the posting" onClick={e => onReadFull(posting.id, e.currentTarget.closest('.jrow'), line.text)}>{line.text}</button>
                  : <span>{line.text}</span>}</li>)}</ul>
            </div>)}{allLocations.length > 1 && <div className="hl-group"><p className="hl-label">Locations</p><p className="hl-places">{posting.openings ? placesByState(allLocations) : allLocations.join('  ·  ')}</p></div>}</div>
              : <p className="dsc" style={{ margin: 0 }}>{loaded.blocks.length
                ? 'No quick summary for this one. The full description has the details.'
                : 'The full story is on the company site. You can still save it and apply there.'}</p>}
            <div className="hl-cta">
              <button type="button" className="solid" tabIndex={open ? 0 : -1} title={posting.openings ? `Open ${posting.company}’s own list (O)` : 'Open the application page (O)'} onClick={() => onApply(posting.id)}>{posting.openings ? `See all ${String(posting.openings)} openings` : 'Apply'} <Glyph name="ext" size={13} className="ext" /></button>
              {onTailor && <button type="button" className="ghost" tabIndex={open ? 0 : -1} title="Tailor your resume to this job (T)" onClick={() => onTailor(posting.id)}>Tailor</button>}
              <button type="button" className="link" tabIndex={open ? 0 : -1} title="Read the full description (Enter)" onClick={e => onReadFull(posting.id, e.currentTarget.closest('.jrow'))}>
                <span className="u">Read full description</span><Glyph name="go" size={14} />
              </button>
              {posting.company_slug && <WatchLink posting={posting} open={open} />}
              {!isTracked(posting.application_status) && <button type="button" className="txt hide-job" tabIndex={open ? 0 : -1} title="Hide this job (X)" onClick={() => onHide(posting.id)}>Not interested</button>}
            </div>
          </div>}
        </div>
      </div>
    </div>
  </div>;
});
