import { useEffect, useRef, type RefObject } from 'react';

const FOCUSABLE = 'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

/**
 * Keeps keyboard focus inside an open dialog and gives it back when it closes.
 * Escape calls `onEscape`, when given.
 */
export function useDialogFocus(ref: RefObject<HTMLElement | null>, open: boolean, onEscape?: () => void): void {
  const escape = useRef(onEscape);
  escape.current = onEscape;
  useEffect(() => {
    if (!open) return;
    const before = document.activeElement as HTMLElement | null;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') { escape.current?.(); return; }
      const root = ref.current;
      if (event.key !== 'Tab' || !root) return;
      const items = [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(item => item.tabIndex >= 0 && !item.closest('[inert]'));
      const first = items[0], last = items[items.length - 1];
      if (!first || !last) { event.preventDefault(); return; }
      const active = document.activeElement;
      const outside = !active || !root.contains(active);
      if (event.shiftKey ? outside || active === first : outside || active === last) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      // Only take focus back if it was left in the closing dialog or nowhere.
      const active = document.activeElement;
      if (before?.isConnected && (!active || active === document.body || ref.current?.contains(active))) before.focus({ preventScroll: true });
    };
  }, [open, ref]);
}
