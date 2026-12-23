import { createContext, useContext, useState, useCallback, type ReactNode } from 'react';
import type { Profile } from '@/profile/types';
import { clearProfile, loadProfile, saveProfile } from '@/profile/profile-store';
import { setFeed } from '@/views/Feed/feed-store';

interface ProfileContextValue {
  profile: Profile | null;
  updateProfile: (updates: Partial<Profile>) => void;
  beginProfileSetup: () => void;
  deleteProfile: () => void;
  /** Setup is on screen: on the first launch, or when asked for. */
  settingUp: boolean;
  finishSetup: (profile: Profile | null) => void;
}

const ONBOARDING_DISMISSED_KEY = 'nightjar_onboarding_dismissed';
const ProfileContext = createContext<ProfileContextValue | null>(null);

export function useProfile(): ProfileContextValue {
  const ctx = useContext(ProfileContext);
  if (!ctx) throw new Error('useProfile must be used within ProfileProvider');
  return ctx;
}

export function ProfileProvider({ children }: { children: ReactNode }): ReactNode {
  const [profile, setProfile] = useState<Profile | null>(() => loadProfile());
  const [settingUp, setSettingUp] = useState(() => !loadProfile() && localStorage.getItem(ONBOARDING_DISMISSED_KEY) !== 'true');

  const updateProfile = useCallback(
    (updates: Partial<Profile>) => {
      setProfile((prev) => {
        if (!prev) return prev;
        const updated: Profile = { ...prev, ...updates };
        saveProfile(updated);
        return updated;
      });
    },
    [],
  );

  /** Leave setup, with the answers or without them. Either way it won't open by itself again. */
  const finishSetup = useCallback((next: Profile | null): void => {
    localStorage.setItem(ONBOARDING_DISMISSED_KEY, 'true');
    if (next) {
      saveProfile(next);
      setProfile(next);
      setFeed({ viewMode: 'for-you' });
    }
    setSettingUp(false);
  }, []);

  const beginProfileSetup = useCallback((): void => {
    setSettingUp(true);
  }, []);

  const deleteProfile = useCallback((): void => {
    clearProfile();
    setProfile(null);
    setFeed({ viewMode: 'all', selectedCategories: new Set(), selectedDomains: new Set() });
  }, []);

  return (
    <ProfileContext.Provider value={{ profile, updateProfile, beginProfileSetup, deleteProfile, settingUp, finishSetup }}>
      {children}
    </ProfileContext.Provider>
  );
}
