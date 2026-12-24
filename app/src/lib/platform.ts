// Flip to true when Gmail OAuth callback server is implemented
export const GMAIL_ENABLED = false;

export function isTauri(): boolean {
  return typeof window !== 'undefined' &&
    '__TAURI_INTERNALS__' in window;
}

export async function openExternal(url: string): Promise<boolean> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;

  if (isTauri()) {
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('open_external_url', { url: parsed.toString() });
      return true;
    } catch (error: unknown) {
      console.warn('[nightjar] could not open job link:', error);
      return false;
    }
  }

  // `noopener` deliberately makes window.open return null even when the tab
  // opened. Open a blank tab synchronously so failure is detectable, sever its
  // opener before navigating, then send it to the validated URL.
  const tab = window.open('about:blank', '_blank');
  if (!tab) return false;
  try {
    tab.opener = null;
    tab.location.replace(parsed.toString());
    return true;
  } catch {
    tab.close();
    return false;
  }
}

export async function updateTrayInfo(lastSync: string, newCount: number): Promise<void> {
  if (!isTauri()) return;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('update_tray_info', { lastSync, newCount });
  } catch {
    // Tray update is best-effort
  }
}

/** The desktop app's own clock, which keeps time while the window is closed. */
export async function listenForTick(callback: () => void): Promise<(() => void) | null> {
  if (!isTauri()) return null;
  try {
    const { listen } = await import('@tauri-apps/api/event');
    return await listen('nightjar-tick', () => callback());
  } catch {
    return null;
  }
}

/** A desktop notification was clicked; what it was about comes with it. */
export async function listenForNotice(callback: (target: string) => void): Promise<(() => void) | null> {
  if (!isTauri()) return null;
  try {
    const { listen } = await import('@tauri-apps/api/event');
    return await listen<string>('nightjar-notice-opened', (event) => callback(event.payload));
  } catch {
    return null;
  }
}

export async function listenForTraySync(callback: () => void): Promise<(() => void) | null> {
  if (!isTauri()) return null;
  try {
    const { listen } = await import('@tauri-apps/api/event');
    const unlisten = await listen('trigger-sync', () => callback());
    return unlisten;
  } catch {
    return null;
  }
}
