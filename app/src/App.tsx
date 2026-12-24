import { lazy, Suspense } from 'react';
import { Navigate, Routes, Route } from 'react-router-dom';
import { Layout } from '@/components/Layout';
import { FeedView } from '@/views/Feed/FeedView';
import { PipelineView } from '@/views/Pipeline/PipelineView';
import { SettingsView } from '@/views/Settings/SettingsView';
import { HomeView } from '@/views/Home/HomeView';
import { useProfile } from '@/providers/ProfileProvider';
import { ProfileSetup } from '@/profile/ProfileSetup';
import { WorkspaceServices } from '@/components/WorkspaceServices';

// PDF reading and writing is heavy, so it loads the first time the Studio opens.
const StudioView = lazy(() => import('@/views/Studio/StudioView').then((m) => ({ default: m.StudioView })));

export function App(): React.ReactNode {
  const { settingUp } = useProfile();
  return (
    <Layout>
      <WorkspaceServices />
      <ProfileSetup />
      {/* Setup covers everything, so nothing underneath should answer to the keyboard. */}
      {!settingUp && <Routes>
        <Route path="/" element={<HomeView />} />
        <Route path="/jobs" element={<FeedView />} />
        <Route path="/studio" element={<Suspense fallback={null}><StudioView /></Suspense>} />
        <Route path="/applications" element={<PipelineView />} />
        <Route path="/settings" element={<SettingsView />} />
        <Route path="/pipeline" element={<Navigate to="/applications" replace />} />
        <Route path="/calendar" element={<Navigate to="/" replace />} />
        <Route path="/companies/*" element={<Navigate to="/" replace />} />
        <Route path="/insights" element={<Navigate to="/" replace />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>}
    </Layout>
  );
}
