import { useState, type ReactNode } from 'react';
import { useToast } from '@/components/Toast';
import type { EngineState } from '@/studio/engine';

const WINDOWS = typeof navigator !== 'undefined' && /win/i.test(navigator.userAgent);
const INSTALL = WINDOWS ? 'irm https://claude.ai/install.ps1 | iex' : 'curl -fsSL https://claude.ai/install.sh | bash';
const APP = WINDOWS ? 'PowerShell' : 'Terminal';

function Command({ text }: { text: string }): ReactNode {
  const { toast } = useToast();
  return <div className="st-cmd"><code>{text}</code><button type="button" className="txt" onClick={() => { navigator.clipboard.writeText(text).then(() => toast('Copied'), () => toast('Couldn’t copy. Select it and copy by hand.', 'error')); }}>Copy</button></div>;
}

/** Claude Code does the writing, on the plan the person already has. */
export function Connect({ state, onCheck, onLater }: { state: EngineState; onCheck: () => Promise<EngineState>; onLater: () => void }): ReactNode {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const check = (): void => {
    setBusy(true); setNote('');
    void onCheck().then((s) => { setBusy(false); if (s !== 'ready') setNote(s === 'missing' ? 'Not found yet.' : s === 'key' ? 'Still set to use an API key.' : s === 'unavailable' ? 'This only works in the Nightjar app.' : 'Installed, but not signed in yet.'); });
  };
  return <div className="st-acts">
    <ol className="st-steps">
      {state === 'missing' && <li>Install Claude Code. Paste this into {APP}.<Command text={INSTALL} /></li>}
      <li>{state === 'key' ? 'Claude Code is set to an API key, which costs money each time. Sign in with your Claude plan instead.' : 'Sign in with your Claude plan.'}<Command text="claude auth login" /></li>
    </ol>
    <p className="st-p">It uses the plan you already pay for. Your resume goes to Claude and nowhere else.</p>
    {note && <p className="st-err" role="status">{note}</p>}
    <div className="st-row"><button type="button" className="solid" disabled={busy} onClick={check}>{busy ? 'Checking…' : 'Check'}</button><button type="button" className="ghost" onClick={onLater}>Later</button></div>
  </div>;
}
