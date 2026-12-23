import { createContext, useContext, useEffect, useMemo, useState, useCallback, type ReactNode } from 'react';
import { useDatabase } from '@/providers/DatabaseProvider';
import { useProfile } from '@/providers/ProfileProvider';
import { SyncManager, type SyncStatus } from '@/sync/sync-manager';
import { DEFAULT_SYNC_INTERVAL_MS } from '@/profile/types';
import { listenForTick, listenForTraySync } from '@/lib/platform';
import { trackWorkspaceTask } from '@/lib/maintenance';

interface SyncContextValue {
  dataRevision: number;
  status: SyncStatus;
  lastSyncedAt: string | null;
  lastError: string | null;
  newPostingCount: number;
  clearNewPostingCount: () => void;
  refreshJobs: () => Promise<void>;
}

const SyncContext = createContext<SyncContextValue | null>(null);

export type { SyncStatus };

export function useSync(): SyncContextValue {
  const ctx = useContext(SyncContext);
  if (!ctx) throw new Error('useSync must be used within SyncProvider');
  return ctx;
}

export function SyncProvider({ children }: { children: ReactNode }): ReactNode {
  const { db } = useDatabase();
  const { profile } = useProfile();
  const manager = useMemo(() => new SyncManager(db), [db]);
  const [status, setStatus] = useState<SyncStatus>('idle');
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [lastError, setLastError] = useState<string | null>(null);
  const [newPostingCount, setNewPostingCount] = useState(0);
  const [dataRevision, setDataRevision] = useState(0);

  // Jobs are stored the same for everyone; the profile only changes how For you ranks them.
  useEffect(() => {
    manager.setSyncInterval(profile?.sync_interval_ms ?? DEFAULT_SYNC_INTERVAL_MS);
  }, [manager, profile]);

  useEffect(() => {
    manager.onStateChange((state) => {
      setStatus(state.status);
      setLastSyncedAt(state.lastSyncedAt);
      setLastError(state.lastError);
      setNewPostingCount(state.newPostingCount);
      setDataRevision(state.dataRevision);
    });

    manager.start();

    let unlistenTray: (() => void) | null = null;
    let disposed = false;
    let unlistenTick: (() => void) | null = null;
    void listenForTick(() => manager.tick()).then((fn) => {
      if (disposed) fn?.();
      else unlistenTick = fn;
    });
    void listenForTraySync(() => {
      void manager.doSync();
    }).then((fn) => {
      if (disposed) fn?.();
      else unlistenTray = fn;
    });

    return () => {
      disposed = true;
      manager.stop();
      unlistenTray?.();
      unlistenTick?.();
    };
  }, [manager]);

  const clearNewPostingCount = useCallback(() => {
    manager.clearNewPostingCount();
  }, [manager]);
  const refreshJobs = useCallback(async () => { await manager.doSync(); }, [manager]);

  return (
    <SyncContext.Provider value={{ status, lastSyncedAt, lastError, newPostingCount, dataRevision, clearNewPostingCount, refreshJobs }}>
      {children}
    </SyncContext.Provider>
  );
}
