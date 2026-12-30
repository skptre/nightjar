import { useEffect, useState } from 'react';
import { useDatabase } from '@/providers/DatabaseProvider';
import type { Resume } from '@/studio/reader';
import { readAsks } from '@/match/asks';
import { fitOne, type JobFit } from '@/match/engine';
import { evidenceFromResume } from '@/match/evidence';
import { matchMemory } from '@/match/match-store';
import { band, BAND_LABEL, summarize, showsOf } from '@/match/labels';
import { vectorsFor } from '@/match/vectors';

/**
 * How well the resume fits this job before tailoring and after, worked out the same way as
 * the Jobs list. Honest by construction: it can only rise where a line now shows what they ask.
 */
export function MatchChange({ resume, before, after, description, title }: {
  resume: Pick<Resume, 'lines' | 'parts'>; before: ReadonlyMap<string, string>; after: ReadonlyMap<string, string>; description: string | null; title: string;
}): React.ReactNode {
  const { db } = useDatabase();
  const [fits, setFits] = useState<[JobFit, JobFit] | null>(null);
  const key = [...after].map(([k, v]) => `${k}=${v}`).join('|');
  useEffect(() => {
    let off = false;
    const asks = readAsks(description).filter((a) => a.kind === 'must' || a.kind === 'nice');
    if (!asks.length) { setFits(null); return; }
    const was = evidenceFromResume(resume, before), now = evidenceFromResume(resume, after), memory = matchMemory();
    void vectorsFor(db, [title, ...asks.map((a) => a.text), ...was.map((l) => l.text), ...now.map((l) => l.text)], memory).then((v) => {
      if (off) return;
      setFits([fitOne(asks, title, was, v), fitOne(asks, title, now, v)]);
    }).catch(() => undefined);
    return () => { off = true; };
    // `key` stands for `after`, which is a new map each time.
  }, [db, resume, before, key, description, title]);
  if (!fits || fits[0].score === null || fits[1].score === null) return null;
  const [a, b] = fits, s = summarize(b.asks), up = b.score! - a.score!;
  return <p className="st-p match-change">
    <span>Match for this job: </span>
    {up > 0 ? <><span className="was">{a.score}</span> → <b className={`m-${band(b.score!)}`}>{b.score}</b></> : <b className={`m-${band(b.score!)}`}>{b.score}</b>}
    <span className="dim">{` · ${BAND_LABEL[band(b.score!)]} · ${showsOf(s.shown, s.total)}`}</span>
    {s.total - s.shown - s.partly > s.total / 2 && <span className="dim">{'. Most of what it asks isn’t on your resume, so a rewrite can’t show it.'}</span>}
  </p>;
}
