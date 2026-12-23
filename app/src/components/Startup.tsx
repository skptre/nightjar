import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { isTauri } from '@/lib/platform';
import { holdBackgroundWork } from '@/lib/background';
import { prefersReducedMotion } from '@/motion/motion';
import { wingPath } from '@/motion/wing-morph';

// Launch sequence, about four seconds, and any key or click skips it: the mark flaps in, the wordmark writes itself out, then the
// lockup docks into the header logo while Home rises underneath.
const FLAP_AT = 170;
const FLAP_MS = 1360;
const DOCK_AT = 3000;
const HOME_AT = 3220;
const LOGO_AT = 3760;
const DONE_AT = 4100;
const SEEN_KEY = 'nj.booted';

/** Desktop app launches only, once per session. `?startup` forces it for previews. */
export function shouldPlayStartup(): boolean {
  try {
    const forced = new URLSearchParams(window.location.search).has('startup');
    if (!forced && (!isTauri() || sessionStorage.getItem(SEEN_KEY) === '1')) return false;
    if (prefersReducedMotion()) return false;
    sessionStorage.setItem(SEEN_KEY, '1');
    return true;
  } catch { return false; }
}

export function Startup({ onDone }: { onDone: () => void }): React.ReactNode {
  const lockRef = useRef<HTMLDivElement>(null);
  const wingRef = useRef<SVGPathElement>(null);
  const [gone, setGone] = useState(false);
  // The mark opens alone in the middle of the window, then moves over for the
  // wordmark. How far depends on the wordmark's real width, so measure it.
  useLayoutEffect(() => {
    let disposed = false;
    const center = (): void => {
      const lock = lockRef.current, wing = lock?.firstElementChild as HTMLElement | null | undefined;
      if (disposed || !lock || !wing) return;
      lock.style.setProperty('--wing-shift', `${String((lock.offsetWidth - wing.offsetWidth) / 2)}px`);
    };
    center();
    void document.fonts?.ready.then(center);
    return () => { disposed = true; };
  }, []);
  useEffect(() => {
    const start = performance.now() + FLAP_AT;
    let raf = requestAnimationFrame(function flap(now) {
      const progress = (now - start) / FLAP_MS;
      wingRef.current?.setAttribute('d', wingPath(progress));
      if (progress < 1) raf = requestAnimationFrame(flap);
    });
    return () => cancelAnimationFrame(raf);
  }, []);
  useEffect(() => {
    const timers: ReturnType<typeof setTimeout>[] = [];
    const release = holdBackgroundWork();
    const finish = (): void => { release(); setGone(true); onDone(); };
    timers.push(setTimeout(() => {
      const lock = lockRef.current;
      const brand = document.querySelector('.nj-brand');
      if (!lock || !brand) return;
      const a = lock.getBoundingClientRect(), b = brand.getBoundingClientRect();
      if (!a.width || !b.width) return;
      const s = b.width / a.width;
      const dx = (b.left + b.width / 2) - (a.left + a.width / 2);
      const dy = (b.top + b.height / 2) - (a.top + a.height / 2);
      lock.animate([{ transform: 'none' }, { transform: `translate(${dx.toFixed(1)}px, ${dy.toFixed(1)}px) scale(${s.toFixed(3)})` }],
        { duration: 770, easing: 'cubic-bezier(.65,0,.2,1)', fill: 'forwards' });
    }, DOCK_AT));
    // The docked lockup sits exactly over the header logo, so it stays until the end: no gap if anything ran late.
    timers.push(setTimeout(finish, DONE_AT));
    // Any key or click skips straight to the app.
    const skip = (): void => { timers.forEach(clearTimeout); finish(); };
    window.addEventListener('keydown', skip, { once: true });
    window.addEventListener('pointerdown', skip, { once: true });
    return () => {
      timers.forEach(clearTimeout);
      release();
      window.removeEventListener('keydown', skip);
      window.removeEventListener('pointerdown', skip);
    };
  }, [onDone]);
  if (gone) return null;
  return <div className="boot" aria-hidden="true">
    <div ref={lockRef} className="boot-lock">
      <div className="wing"><svg width="120" height="120" viewBox="0 0 48 48"><path ref={wingRef} d={wingPath(0)} fill="currentColor" /></svg></div>
      <span className="word">Nightjar</span>
    </div>
  </div>;
}

export const STARTUP_VARS = { '--home-at': `${String(HOME_AT)}ms`, '--logo-at': `${String(LOGO_AT)}ms` } as React.CSSProperties;
