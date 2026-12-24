import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useDialogFocus } from '@/hooks/useDialogFocus';
import { focusHeaderSearch } from '@/lib/search';
import { isTyping, SHORTCUTS, withMod } from '@/lib/shortcuts';
import { setTextSize, stepTextSize } from '@/lib/text-size';
import { isTauri } from '@/lib/platform';
import { useLayerOpen } from '@/motion/motion';
import { Glyph } from './Icon';

export function ShortcutList(): React.ReactNode {
  return <>{SHORTCUTS.map((group) => <section key={group.label} className="key-group">
    <h3 className="kicker">{group.label}</h3>
    <dl className="keys">{group.keys.map(([keys, what]) => <div key={what}><dt>{keys.map((key) => <kbd key={key}>{key}</kbd>)}</dt><dd>{what}</dd></div>)}</dl>
  </section>)}</>;
}

/** The keys that work on every page, and the "?" guide that lists them all. */
export function ShortcutGuide(): React.ReactNode {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();
  // A sheet on the page keeps the page keys for itself.
  const layer = useLayerOpen();
  const close = useCallback(() => setOpen(false), []);
  useDialogFocus(ref, open, close);
  useEffect(() => { if (open) requestAnimationFrame(() => ref.current?.querySelector('button')?.focus({ preventScroll: true })); }, [open]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.isComposing || e.defaultPrevented) return;
      if (withMod(e)) {
        const to = ({ 1: '/', 2: '/jobs', 3: '/studio', 4: '/applications', ',': '/settings' } as Record<string, string>)[e.key];
        if (e.key.toLowerCase() === 'k' && !layer) { e.preventDefault(); setOpen(false); focusHeaderSearch(); }
        else if (to && !layer) { e.preventDefault(); setOpen(false); void navigate(to); }
        else if (isTauri() && (e.key === '+' || e.key === '=')) { e.preventDefault(); stepTextSize(1); }
        else if (isTauri() && e.key === '-') { e.preventDefault(); stepTextSize(-1); }
        else if (isTauri() && e.key === '0') { e.preventDefault(); setTextSize(100); }
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey || isTyping()) return;
      if (e.key === '?') { e.preventDefault(); setOpen((on) => !on); }
      else if (e.key === '/' && !open) { e.preventDefault(); focusHeaderSearch(); }
      // While the guide is up, keys meant for the page behind it do nothing.
      else if (open && e.key !== 'Escape' && e.key !== 'Tab' && e.key !== 'Enter' && e.key !== ' ') e.stopImmediatePropagation();
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [navigate, layer, open]);
  if (!open) return null;
  return <div className="guide-wrap" onMouseDown={(e) => { if (e.target === e.currentTarget) close(); }}>
    <div ref={ref} className="guide" role="dialog" aria-modal="true" aria-labelledby="guide-title">
      <div className="guide-head"><h2 id="guide-title" className="sheet-title">Keyboard</h2>
        <button type="button" className="icb round" aria-label="Close" onClick={close}><Glyph name="close" size={13} /></button></div>
      <ShortcutList />
    </div>
  </div>;
}
