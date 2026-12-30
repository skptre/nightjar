import { CompanyMark } from '@/components/CompanyMark';
import { useEffect, useMemo, useRef } from 'react';
import { findEvidence, type Evidence } from '@/details/evidence';
import { noteApplyOpened } from '@/lib/apply-return';
import type { Fit } from '@/match/match';
import { useToast } from './Toast';
import { Glyph } from './Icon';
import { openExternal } from '@/lib/platform';
import { issueUrl } from '@/support/SupportSection';
import { useWatchlist, findWatched, toggleWatch } from '@/hooks/useWatchlist';
import { isReadable, LABEL_VALUE, pruneHeadings, type DescBlock } from '@/details/format';
import { payLong } from '@/details/pay-label';
import { MODE_LABEL, payLine } from '@/details/highlights';
import { useJobDetails } from '@/details/useJobDetails';
import { ageLong, calendarDay, hasPostedDate, placesByState, postedAt, workMode, Bookmark, isTracked, type BookmarkPop, type PostingAction, type PostingRowData } from '@/views/Feed/PostingRow';
import { stageOf } from '@/views/Pipeline/stages';
import { postingLocations } from '@/lib/location';
import { MatchDetail } from './MatchDetail';

/** Text with the employer's own sentence marked. */
function Quoted({ text, mark }: { text: string; mark: Evidence | null }): React.ReactNode {
  if (!mark) return text;
  return <>{text.slice(0, mark.start)}<mark className="quote" tabIndex={-1}>{text.slice(mark.start, mark.end)}</mark>{text.slice(mark.end)}</>;
}

export function DescriptionBlocks({ blocks, mark = null }: { blocks: DescBlock[]; mark?: Evidence | null }): React.ReactNode {
  return <>{blocks.map((block, index) => {
    if (block.kind === 'heading') return <h3 key={index} className="desc-h">{block.text}</h3>;
    if (block.kind === 'list') return <ul key={index} className="desc-ul">{(block.items ?? []).map((item, i) => <li key={i}><span><Quoted text={item} mark={mark?.block === index && mark.item === i ? mark : null} /></span></li>)}</ul>;
    // Short "Label: value" lines read as a field, with the label in bold.
    const marked = mark?.block === index ? mark : null;
    const field = !marked && (block.text ?? '').length <= 200 ? LABEL_VALUE.exec(block.text ?? '') : null;
    if (field) return <p key={index} className="desc-p desc-field"><strong>{field[1]}:</strong> {field[2]}</p>;
    return <p key={index} className="desc-p"><Quoted text={block.text ?? ''} mark={marked} /></p>;
  })}</>;
}

/** The full posting, as it reads inside the sheet. */
export function JobDetail({ posting, onAction, dataToken, pop = null, onSave, active = true, hold = false, fitOf, quote = null, onCompany, onTailor }: {
  posting: PostingRowData; onClose?: () => void; onAction: (id: string, action: PostingAction) => void;
  // Changes when the underlying feed data could have changed (e.g. a sync wrote a new description).
  dataToken?: string | number | null;
  pop?: BookmarkPop | null; onSave?: () => void;
  /** On screen, rather than being made ready. */
  active?: boolean;
  /** Keep the description back while the card is moving. */
  hold?: boolean;
  fitOf?: ((posting: PostingRowData) => Fit | null) | undefined;
  /** A highlight to find in the employer's own words. */
  quote?: string | null;
  /** Show everything this company has open. */
  onCompany?: ((posting: PostingRowData) => void) | undefined;
  /** Make a version of the resume for this job. */
  onTailor?: ((posting: PostingRowData) => void) | undefined;
}): React.ReactNode {
  const { toast } = useToast();
  const watched = useWatchlist();
  const following = Boolean(findWatched(watched, posting.company_slug, posting.company));
  const loaded = useJobDetails(posting, dataToken, () => { if (active) toast('Couldn’t load the description. You can still open the employer page.', 'error'); });
  const { details, blocks } = loaded;
  const titleRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => { if (active) titleRef.current?.focus({ preventScroll: true }); }, [posting.id, active]);
  const tracked = isTracked(posting.application_status);
  const hasWords = Boolean(details?.document && details.document.trim());
  // Text that lost its structure is not shown: a clean pointer beats a wall of text.
  const shown = useMemo(() => pruneHeadings(blocks), [blocks]);
  const readable = hasWords && isReadable(shown);
  // When the captured text is flagged incomplete or stale, say so above it.
  // "stale" only means the last re-check failed; the text is almost always still right.
  const uncertain = details ? ['partial', 'unsupported', 'unavailable'].includes(details.acquisition) : false;
  const mode = workMode(posting);
  const locations = postingLocations(posting.locations, posting.location).filter(place => place !== 'Remote' || !mode || mode === 'remote');
  // The poller's pay first, then the app's own reading of the description, then the row's tag.
  const pay = payLine(posting.highlights?.pay) ?? (details ? payLong(details.compensation) : null) ?? posting.pay_label;
  const fit = useMemo(() => fitOf?.(posting) ?? null, [fitOf, posting]);
  const mark = useMemo(() => quote ? findEvidence(shown, quote) : null, [quote, shown]);
  const descRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!mark || hold || !active) return;
    const timer = setTimeout(() => {
      // Only the posting scrolls: scrollIntoView would drag the whole window with it.
      const line = descRef.current?.querySelector('mark.quote'), scroller = line?.closest('.sheet-scroll');
      if (line && scroller) scroller.scrollTo?.({ top: scroller.scrollTop + line.getBoundingClientRect().top - scroller.getBoundingClientRect().top - scroller.clientHeight * 0.35, behavior: 'smooth' });
    }, 60);
    return () => clearTimeout(timer);
  }, [mark, hold, active]);
  const apply = (): void => {
    noteApplyOpened(posting);
    void openExternal(posting.url).then(ok => { if (!ok) toast('If the employer page did not open, allow pop-ups and try again.', 'error'); });
  };

  return <article aria-label={`Details for ${posting.title}`}>
    <div className="post-co">
      <CompanyMark name={posting.company} size="md" style={{ width: 30, height: 30, fontSize: 13 }} />
      {onCompany && posting.company_slug ? <button type="button" className="post-company" onClick={() => onCompany(posting)} title={`Every open role at ${posting.company}`}>{posting.company}</button> : <span>{posting.company}</span>}
      {posting.closed_at && <span className="closed-tag">Posting closed</span>}
      {posting.company_slug && <button type="button" className="icb" aria-pressed={following} aria-label={`${following ? 'Stop watching' : 'Watch'} ${posting.company}`}
        onClick={() => toggleWatch(posting.company_slug, posting.company)}>
        <Glyph name={following ? 'check' : 'watch'} size={13} />{following ? 'Watching' : 'Watch'}
      </button>}
    </div>
    <h2 ref={titleRef} tabIndex={-1} className="post-title">{posting.title}</h2>
    <div className="facts">
      <div><span>{locations.length === 1 ? 'Location' : 'Locations'}</span><span>{[posting.openings ? `${String(locations.length)} cities: ${placesByState(locations)}` : locations.join('; '), mode && !(mode === 'remote' && locations.some(l => l.startsWith('Remote'))) ? MODE_LABEL[mode] : ''].filter(Boolean).join(' · ') || 'Not listed'}</span></div>
      <div><span>Pay</span><span>{pay ?? <span className="pay-check">Check posting</span>}</span></div>
      <div><span>{hasPostedDate(posting) ? 'Posted' : 'Found'}</span><span>{ageLong(postedAt(posting))}{/ago|day/.test(ageLong(postedAt(posting))) && <span className="dim"> · {calendarDay(new Date(postedAt(posting)), false)}</span>}</span></div>
    </div>
    {fit && (fit.against.length > 0 || fit.ask) && <p className={`post-check ${fit.against.length ? '' : 'quiet-check'}`}><span className="stdot" /><span>{fit.against.length ? fit.against.join(' · ') : fit.ask}</span></p>}
    <div className="post-actions">
      {posting.closed_at
        ? <button type="button" className="ghost" onClick={() => void openExternal(posting.url)}>Open the closed posting <Glyph name="ext" size={13} className="ext" /></button>
        : <button type="button" className="solid" title="Open the application page (O)" onClick={apply}>{posting.openings ? `See all ${String(posting.openings)} openings` : `Apply on ${posting.company}`} <Glyph name="ext" size={13} className="ext" /></button>}
      {onTailor && !posting.closed_at && <button type="button" className="ghost" title="Tailor your resume to this job (T)" onClick={() => onTailor(posting)}>Tailor</button>}
      <Bookmark posting={posting} pop={pop} size={20} keyed onToggle={onSave ?? (() => onAction(posting.id, 'save'))} />
      {tracked && posting.application_status !== 'saved'
        ? <span className="post-tracked">In your tracker · {stageOf(posting.application_status!).label}</span>
        : <button type="button" className="link post-mark" title="Mark as applied (A)" onClick={() => onAction(posting.id, 'apply')}><span className="u">Mark applied</span></button>}
      {!tracked && <button type="button" className="txt hide-job" title="Hide this job (X)" onClick={() => onAction(posting.id, 'skip')}>Not interested</button>}
    </div>
    {!posting.closed_at && <MatchDetail posting={posting} />}
    <div ref={descRef} className="post-desc">
      {!details || hold ? loaded.failed
        ? <p role="status" className="desc-note">{navigator.onLine ? `Description isn’t available here yet. Read it on ${posting.company}’s page.` : 'You’re offline, and this description hasn’t been downloaded yet.'}</p>
        : <div role="status" aria-label="Loading description" style={{ display: 'flex', flexDirection: 'column', gap: 12, paddingTop: 22 }}>
          {['94%', '88%', '72%', '90%', '60%'].map((w, i) => <span key={i} className="sk" style={{ width: w }} />)}
        </div>
        : !readable ? <p role="status" className="desc-note">{navigator.onLine || hasWords ? `Description isn’t available here yet. Read it on ${posting.company}’s page.` : 'You’re offline, and this description hasn’t been downloaded yet.'}</p>
        : <>
          {uncertain && <p className="desc-note">May be incomplete. Read it on {posting.company}’s page.</p>}
          <DescriptionBlocks blocks={shown} mark={mark} />
        </>}
    </div>
    <div className="post-foot">
      <button type="button" className="txt" onClick={() => void openExternal(issueUrl(posting.id)).then(ok => {
        if (!ok) toast('Couldn’t open the report page. Please try again.', 'error');
      })} style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 13 }}><Glyph name="flag" size={13} />Report a problem with this listing</button>
    </div>
  </article>;
}
