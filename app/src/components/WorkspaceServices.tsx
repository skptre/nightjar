import { useEffect, useSyncExternalStore } from 'react';
import { useDatabase } from '@/providers/DatabaseProvider';
import { saveRecoveryCopy } from '@/backup/recovery';
import { isTauri, listenForNotice } from '@/lib/platform';
import { openTarget, parseTarget } from '@/lib/open-target';
import { NOTICE_OPENED } from '@/sync/notifications';
import { checkForUpdates, useUpdater } from '@/updates/updater';
import { maintenanceActive, trackWorkspaceTask, useWorkspacePaused } from '@/lib/maintenance';
import { useLocation, useNavigate } from 'react-router-dom';
import { useSync } from '@/providers/SyncProvider';
import { whenCalm } from '@/lib/background';
import { feedSignature, loadFeed } from '@/views/Feed/feed-load';
import { useToast } from './Toast';
import { ApplyCheck } from './ApplyCheck';
import { HOT_FINDS_EVENT, type HotFind } from '@/sync/hot-watch';
import { feedSnapshot, feedSubscribe, setFeed } from '@/views/Feed/feed-store';
import { trackVisits } from '@/lib/last-visit';

// Save and backup failures surface as notices in the header area (see Layout).
interface WorkspaceNotices { saveError: boolean; backupError: boolean }
let notices: WorkspaceNotices = { saveError: false, backupError: false };
const listeners = new Set<() => void>();
function setNotices(patch: Partial<WorkspaceNotices>): void {
  notices = { ...notices, ...patch };
  listeners.forEach((listener) => listener());
}
export function useWorkspaceNotices(): WorkspaceNotices {
  return useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l); }, () => notices);
}

export function WorkspaceServices(): React.ReactNode {
  useEffect(() => trackVisits(), []);
  const { db } = useDatabase(); const update = useUpdater();
  const paused = useWorkspacePaused();
  const { toast } = useToast();
  const navigate = useNavigate();
  // Hot watch finds always show in the app, whether or not desktop alerts are on.
  useEffect(() => {
    const found = (event: Event): void => {
      const finds = (event as CustomEvent<HotFind[]>).detail;
      if (!finds?.length) return;
      const companies = [...new Set(finds.map(find => find.company))];
      const message = finds.length === 1 ? `New at ${finds[0]!.company}: ${finds[0]!.title}`
        : `${String(finds.length)} new roles at ${companies.length === 1 ? companies[0]! : 'companies you watch'}`;
      toast(message, 'info', { duration: 9000, actions: [{ label: 'View', onClick: () => {
        openTarget(finds.length === 1 ? { kind: 'job', id: finds[0]!.id, company: companies[0]! } : companies.length === 1 ? { kind: 'company', name: companies[0]! } : { kind: 'jobs' }, navigate);
      } }] });
    };
    window.addEventListener(HOT_FINDS_EVENT, found);
    return () => window.removeEventListener(HOT_FINDS_EVENT, found);
  }, [toast, navigate]);
  // Clicking a desktop notification lands on what it was about.
  useEffect(() => {
    const open = (text: unknown): void => { const target = parseTarget(text); if (target) openTarget(target, navigate); };
    const onWeb = (event: Event): void => open((event as CustomEvent<string>).detail);
    window.addEventListener(NOTICE_OPENED, onWeb);
    let stop: (() => void) | null = null, left = false;
    void listenForNotice(open).then((unlisten) => { if (left) unlisten?.(); else stop = unlisten; });
    return () => { left = true; stop?.(); window.removeEventListener(NOTICE_OPENED, onWeb); };
  }, [navigate]);
  // Have the job list ready before Jobs is opened, once launch has settled.
  const { dataRevision } = useSync();
  const onJobs = useLocation().pathname === '/jobs';
  // Saving or importing outside Jobs changes the same list Home reads.
  const reloadKey = useSyncExternalStore(feedSubscribe, () => feedSnapshot().reloadKey);
  useEffect(() => {
    if (onJobs) return;
    let cancelled = false;
    const timer = setTimeout(() => void whenCalm().then(() => {
      // A failure here is retried, and reported, when Jobs opens.
      if (!cancelled) loadFeed(db, feedSignature(dataRevision, reloadKey)).catch(() => setFeed({ loadedSignature: null, loaded: false }));
    }), 400);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [db, dataRevision, reloadKey, onJobs]);
  useEffect(() => {
    const failed = (): void => setNotices({ saveError: true });
    window.addEventListener('nightjar:save-error', failed);
    return () => window.removeEventListener('nightjar:save-error', failed);
  }, []);
  useEffect(() => {
    if (!isTauri()) return;
    const timer = setTimeout(() => void checkForUpdates(), 10000);
    const interval = setInterval(() => void checkForUpdates(), 6 * 60 * 60 * 1000);
    return () => { clearTimeout(timer); clearInterval(interval); };
  }, []);
  useEffect(() => {
    let running = false; let disposed = false;
    const backup = async (): Promise<void> => {
      if (running || maintenanceActive()) return; running = true;
      try { await trackWorkspaceTask(saveRecoveryCopy(db, 'daily')); if (!disposed) setNotices({ backupError: false }); }
      catch { if (!disposed) setNotices({ backupError: true }); }
      finally { running = false; }
    };
    const timer = setTimeout(() => void backup(), 60000);
    const interval = setInterval(() => void backup(), 60 * 60 * 1000);
    return () => { disposed = true; clearTimeout(timer); clearInterval(interval); };
  }, [db]);
  const installing = ['backing-up', 'downloading', 'installing'].includes(update.phase);
  // The app is covered while it installs or restores, so nothing changes mid-update.
  if (installing) {
    return <div className="update-overlay" role="alert" aria-busy="true"><div className="update-card">
      <h2>Updating Nightjar</h2>
      <p>{update.message || 'Keep Nightjar open.'}</p>
      <div className="bar"><div className={update.progress === null ? 'indet' : ''} style={update.progress === null ? undefined : { width: `${String(update.progress)}%` }} /></div>
      <p style={{ margin: '10px 0 0', fontSize: 13 }}>Nightjar restarts by itself when it’s done.</p>
    </div></div>;
  }
  if (paused) {
    return <div className="update-overlay" role="alert" aria-busy="true"><div className="update-card">
      <h2>Updating your workspace</h2>
      <p>Keep Nightjar open for a moment.</p>
      <div className="bar"><div className="indet" /></div>
    </div></div>;
  }
  return <ApplyCheck />;
}
