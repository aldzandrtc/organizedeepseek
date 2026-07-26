// OnboardingBanner.tsx - First-run dismissible banner

import { useCallback } from 'preact/hooks';
import { useStore } from '../store';
import { saveSettings, getSettings } from '../../shared/storage';

export function OnboardingBanner() {
  const { state, dispatch } = useStore();

  const handleDismiss = useCallback(async () => {
    try {
      // Load full settings to update onboardingDismissed
      const fullSettings = await getSettings();
      const updated = { ...fullSettings, onboardingDismissed: true };
      await saveSettings(updated);
      dispatch({
        type: 'SET_SETTINGS',
        settings: { ...updated, apiKey: '', hasApiKey: updated.apiKey.length > 0 },
      });
    } catch (err) {
      console.error('[DSO] Failed to dismiss onboarding:', err);
    }
  }, [dispatch]);

  if (state.settings.onboardingDismissed) {
    return null;
  }

  return (
    <div
      className="dso-onboarding"
      role="status"
      aria-label="Chat Organizer installed"
    >
      <span className="dso-onboarding-icon" aria-hidden="true">
        <svg viewBox="0 0 20 20" fill="currentColor">
          <path d="M10 2C5.58 2 2 5.58 2 10s3.58 8 8 8 8-3.58 8-8-3.58-8-8-8zm-1 5h2v2H9V7zm0 4h2v4H9v-4z" />
        </svg>
      </span>
      <span className="dso-onboarding-text">
        Chat Organizer installed &mdash; organize chats from the Folders section in the sidebar.
      </span>
      <button
        className="dso-onboarding-dismiss"
        onClick={handleDismiss}
        aria-label="Dismiss onboarding"
      >
        <svg viewBox="0 0 16 16" fill="currentColor">
          <path d="M4.646 4.646a.5.5 0 01.708 0L8 7.293l2.646-2.647a.5.5 0 01.708.708L8.707 8l2.647 2.646a.5.5 0 01-.708.708L8 8.707l-2.646 2.647a.5.5 0 01-.708-.708L7.293 8 4.646 5.354a.5.5 0 010-.708z" />
        </svg>
      </button>
    </div>
  );
}
