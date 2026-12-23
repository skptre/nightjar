import { CompanyMark } from '@/components/CompanyMark';
import { useEffect, useRef } from 'react';
import { useToast } from './Toast';
import { Glyph } from './Icon';
import { openExternal } from '@/lib/platform';
import { issueUrl } from '@/support/SupportSection';
import { useWatchlist, findWatched, toggleWatch } from '@/hooks/useWatchlist';
import { isReadable, LABEL_VALUE, pruneHeadings, type DescBlock } from '@/details/format';
import { payLong } from '@/details/pay-label';
import { MODE_LABEL, payLine } from '@/details/highlights';
import { useJobDetails } from '@/details/useJobDetails';
import { ageLong, hasPostedDate, postedAt, workMode, Bookmark, isTracked, type BookmarkPop, type PostingAction, type PostingRowData } from '@/views/Feed/PostingRow';
import { stageOf } from '@/views/Pipeline/stages';
import { postingLocations } from '@/lib/location';

export function DescriptionBlocks({ blocks }: { blocks: DescBlock[] }): React.ReactNode {
  return <>{blocks.map((block, index) => {
    if (block.kind === 'heading') return <h3 key={index} className="desc-h">{block.text}</h3>;
    if (block.kind === 'list') return <ul key={index} className="desc-ul">{(block.items ?? []).map((item, i) => <li key={i}>{item}</li>)}</ul>;
    // Short "Label: value" lines read as a field, with the label in bold.
    const field = (block.text ?? '').length <= 200 ? LABEL_VALUE.exec(block.text ?? '') : null;
    if (field) return <p key={index} className="desc-p desc-field"><strong>{field[1]}:</strong> {field[2]}</p>;
    return <p key={index} className="desc-p">{block.text}</p>;
  })}</>;
}

/** The full posting, as it reads inside the sheet. */
export function JobDetail({ posting, onAction, dataToken, pop = null, onSave, active = true, hold = false }: {
  posting: PostingRowData; onClose?: () => void; onAction: (id: string, action: PostingAction) => void;
  // Changes when the underlying feed data could have changed (e.g. a sync wrote a new description).
  dataToken?: string | number | null;
  pop?: BookmarkPop | null; onSave?: () => void;
  /** On screen, rather than being made ready. */
  active?: boolean;
  /** Keep the description back while the card is moving. */
  hold?: boolean;
}): React.ReactNode {
  const { toast } = useToast();
  const watched = useWatchlist();
  const following = Boolean(findWatched(watched, posting.company_slug, posting.company));
  const loaded = useJobDetails(posting, dataToken, () => { if (active) toast('Could not load the description. You can still open the employer page.', 'error'); });
  const { details, blocks } = loaded;
  const titleRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => { if (active) titleRef.current?.focus({ preventScroll: true }); }, [posting.id, active]);
  const tracked = isTracked(posting.application_status);
  const hasWords = Boolean(details?.document && details.document.trim());
  // Text that lost its structure is not shown: a clean pointer beats a wall of text.
  const shown = pruneHeadings(blocks);
  const readable = hasWords && isReadable(shown);
  // When the captured text is flagged incomplete or stale, say so above it.
  // "stale" only means the last re-check failed; the text is almost always still right.
  const uncertain = details ? ['partial', 'unsupported', 'unavailable'].includes(details.acquisition) : false;
  const mode = workMode(posting);
  const locations = postingLocations(posting.locations, posting.location).filter(place => place !== 'Remote' || !mode || mode === 'remote');
  // The poller's pay first, then the app's own reading of the description, then the row's tag.
  const pay = payLine(posting.highlights?.pay) ?? (details ? payLong(details.compensation) : null) ?? posting.pay_label;
  const apply = (): void => {
    void openExternal(posting.url).then(ok => { if (!ok) toast('If the employer page did not open, allow pop-ups and try again.', 'error'); });
  };

  return <article aria-label={`Details for ${posting.title}`}>
    <div className="post-co">
      <CompanyMark name={posting.company} size="md" style={{ width: 30, height: 30, fontSize: 13 }} />
      <span>{posting.company}</span>
      {posting.closed_at && <span className="closed-tag">Posting closed</span>}
      {posting.company_slug && <button type="button" className="icb" aria-pressed={following} aria-label={`${following ? 'Unfollow' : 'Follow'} ${posting.company}`}
        onClick={() => toggleWatch(posting.company_slug, posting.company)}>
        <Glyph name={following ? 'check' : 'watch'} size={13} />{following ? 'Watching' : 'Watch'}
      </button>}
    </div>
    <h2 ref={titleRef} tabIndex={-1} className="post-title">{posting.title}</h2>
    <div className="facts">
      <div><span>{locations.length === 1 ? 'Location' : 'Locations'}</span><span>{[locations.join('; '), mode && !(mode === 'remote' && locations.some(l => l.startsWith('Remote'))) ? MODE_LABEL[mode] : ''].filter(Boolean).join(' · ') || 'Not listed'}</span></div>
      <div><span>Pay</span><span>{pay ?? <span className="pay-check">Check posting</span>}</span></div>
      <div><span>{hasPostedDate(posting) ? 'Posted' : 'Found'}</span><span>{ageLong(postedAt(posting))}</span></div>
    </div>
    <div className="post-actions">
      <button type="button" className="solid" onClick={apply}>Apply on {posting.company} <Glyph name="ext" size={13} className="ext" /></button>
      <Bookmark posting={posting} pop={pop} size={20} onToggle={onSave ?? (() => onAction(posting.id, 'save'))} />
    </div>
    <div className="post-applied">{tracked && posting.application_status !== 'saved'
      ? <span>In your tracker · {stageOf(posting.application_status!).label}</span>
      : <><span>Already sent your application?</span>
        <button type="button" className="link" onClick={() => onAction(posting.id, 'apply')}><span className="u">Mark applied</span><Glyph name="check" size={13} /></button></>}
      {!tracked && <button type="button" className="txt hide-job" onClick={() => onAction(posting.id, 'skip')}>Not interested</button>}
    </div>
    <div className="post-desc">
      {!details || hold ? loaded.failed
        ? <p role="status" className="desc-note">Description isn’t available here yet. Read it on {posting.company}’s page.</p>
        : <div role="status" aria-label="Loading description" style={{ display: 'flex', flexDirection: 'column', gap: 12, paddingTop: 22 }}>
          {['94%', '88%', '72%', '90%', '60%'].map((w, i) => <span key={i} className="sk" style={{ width: w }} />)}
        </div>
        : !readable ? <p role="status" className="desc-note">Description isn’t available here yet. Read it on {posting.company}’s page.</p>
        : <>
          {uncertain && <p className="desc-note">May be incomplete. Read it on {posting.company}’s page.</p>}
          <DescriptionBlocks blocks={shown} />
        </>}
    </div>
    <div className="post-foot">
      <button type="button" className="txt" onClick={() => void openExternal(issueUrl(posting.id)).then(ok => {
        if (!ok) toast('Could not open the report page. Please try again.', 'error');
      })} style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 13 }}><Glyph name="flag" size={13} />Report a problem with this listing</button>
    </div>
  </article>;
}
