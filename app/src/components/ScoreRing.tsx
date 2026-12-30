import { band } from '@/match/labels';

/**
 * A match score with a ring around it that fills to the score, in its band's color.
 * `muted` is for a score from background alone (the posting lists nothing to check): grey, not a band color.
 */
export function ScoreRing({ score, size = 28, width = 2.5, grow = false, muted = false, title }: {
  score: number; size?: number; width?: number; grow?: boolean; muted?: boolean; title?: string;
}): React.ReactNode {
  const r = (size - width) / 2;
  return <span className={`score-ring m-${band(score)}${muted ? ' muted' : ''}${grow ? ' draw-in' : ''}`} style={{ width: size, height: size }} title={title}>
    <svg width={size} height={size} viewBox={`0 0 ${String(size)} ${String(size)}`} aria-hidden="true">
      <circle className="sr-track" cx={size / 2} cy={size / 2} r={r} strokeWidth={width} />
      <circle className="sr-fill" cx={size / 2} cy={size / 2} r={r} strokeWidth={width} pathLength={100}
        style={{ '--off': String(100 - Math.max(2, Math.min(100, score))) } as React.CSSProperties} />
    </svg>
    <span className="sr-n">{score}</span>
  </span>;
}
