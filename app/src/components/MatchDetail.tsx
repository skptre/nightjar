import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useDatabase } from '@/providers/DatabaseProvider';
import { matchOne, useMatch } from '@/match/match-store';
import { ScoreRing } from './ScoreRing';
import { askLabel, band, BAND_LABEL, haveLabel, summarize, showsOf } from '@/match/labels';
import { findSkills } from '@/studio/skills';
import type { AskFit } from '@/match/fit-score';
import type { PostingRowData } from '@/views/Feed/PostingRow';

const MARK: Record<AskFit['level'], string> = { shown: '✓', listed: '✓', partly: '◐', missing: '○' };
const SAID: Record<AskFit['level'], string> = { shown: 'Shown', listed: 'Listed', partly: 'Partly', missing: 'Not on your resume' };
const FIRST = 6;

/**
 * How the person's resume fits this posting: the score, then each thing it asks for,
 * with the line of the resume that shows it. Worked out on this computer.
 */
export function MatchDetail({ posting }: { posting: PostingRowData }): React.ReactNode {
  const { db } = useDatabase();
  const match = useMatch();
  const fit = match.fits.get(posting.id);
  const [all, setAll] = useState(false);
  useEffect(() => { setAll(false); }, [posting.id]);
  useEffect(() => { if (match.resume && !posting.closed_at && !fit?.described) void matchOne(db, posting); }, [db, match.resume, posting, fit?.described]);
  if (match.resume === undefined) return null;
  if (match.resume === null) return <p className="match-none"><Link to="/studio">Add your resume</Link> to see how you match each job.</p>;
  if (!fit) return <div className="match-box" role="status" aria-label="Matching to your resume"><span className="sk" style={{ width: '60%' }} /></div>;
  if (fit.score === null) return null;
  const s = summarize(fit.asks, match.resume.lines), b = band(fit.score);
  const counted = fit.asks.filter((a) => a.ask.kind === 'must' || a.ask.kind === 'nice')
    // What they require first, then what they'd like; within each, what's missing first, since that's what to act on.
    .sort((x, y) => Number(y.ask.kind === 'must') - Number(x.ask.kind === 'must') || Number(x.level !== 'missing') - Number(y.level !== 'missing'));
  const shown = all ? counted : counted.slice(0, FIRST);
  const lines = match.resume.lines;
  return <section className="match-box" aria-label="How you match">
    <div className="match-head">
      <ScoreRing score={fit.score} size={56} width={4} grow muted={!s.total} />
      <span className="match-what"><b>{BAND_LABEL[b]}</b>
        <span>{s.total ? `Your resume ${showsOf(s.shown, s.total)}${s.partly ? `, part of ${String(s.partly)} more` : ''}` : 'It lists nothing to check, so this follows your background'}
          {fit.background !== null && s.total ? `. Background: ${fit.background >= 55 ? 'close' : fit.background >= 40 ? 'related' : 'different'}` : ''}.</span></span>
    </div>
    {shown.length > 0 && <ul className="match-asks">{shown.map((a, i) => <li key={i} className={`lv-${a.level}`}>
      <span className="match-mark" aria-label={SAID[a.level]} title={SAID[a.level]}>{MARK[a.level]}</span>
      <span className="match-ask"><span>{a.level === 'missing' || a.level === 'partly' ? askLabel(a.ask) : haveLabel(a, lines).join(', ')}{a.ask.kind === 'nice' && <span className="match-pref"> · preferred</span>}</span>
        {a.line >= 0 && lines[a.line] && <span className="match-proof" title={lines[a.line]!.text}>{lines[a.line]!.text}</span>}
        {a.level === 'missing' && (() => { const t = findSkills(a.ask.text).map((s) => s.name).find((n) => match.resume!.fileTools.has(n)); return t ? <span className="match-proof file">{`${match.resume!.fileTools.get(t)!} mentions ${t}. Add it when you tailor, if you used it.`}</span> : null; })()}</span>
    </li>)}</ul>}
    {counted.length > FIRST && <button type="button" className="txt" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${String(counted.length)}`}</button>}
    {!fit.sharp && <p className="match-note">Matched by shared words only, so it may miss things said differently.</p>}
    <details className="match-how"><summary>How the score works</summary>
      <p>Each thing the posting asks for is checked against your resume, on this computer. Something you did in a job or project counts fully; named in a skills list or a course, less. About a third of the score is how close your background is to the role. 70 and up is what a careful recruiter would call a strong fit, under 30 a weak one.</p>
    </details>
  </section>;
}
