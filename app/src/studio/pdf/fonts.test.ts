import { expect, it, vi } from 'vitest';
import conf from '../../../src-tauri/tauri.conf.json?raw';

const invoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({ invoke }));
vi.mock('@/lib/platform', () => ({ isTauri: () => true }));

it('takes a font however the window hands it over', async () => {
  const { wholeFont } = await import('./fonts');
  invoke.mockResolvedValueOnce(Uint8Array.of(0, 1, 0, 0).buffer);
  expect(await wholeFont('TimesNewRomanPSMT')).toEqual(Uint8Array.of(0, 1, 0, 0));
  expect(invoke).toHaveBeenLastCalledWith('studio_font', { names: expect.arrayContaining(['timesnewroman']) });
  // Without the fast channel, bytes arrive as plain numbers.
  invoke.mockResolvedValueOnce([0, 1, 0, 0]);
  expect(await wholeFont('Georgia')).toEqual(Uint8Array.of(0, 1, 0, 0));
  invoke.mockRejectedValueOnce('none');
  expect(await wholeFont('NoSuchFont')).toBeNull();
});
it('lets the window use the fast channel to the app', () => {
  const policy = (JSON.parse(conf) as { app: { security: { csp: string } } }).app.security.csp;
  expect(policy).toMatch(/connect-src [^;]*\bipc: http:\/\/ipc\.localhost\b/);
});
