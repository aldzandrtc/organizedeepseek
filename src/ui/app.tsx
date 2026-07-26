// app.tsx - Root component for the DeepSeek Chat Organizer sidebar section
//
// Mounted into the in-flow sidebar host (see content/sidebar-inject.ts). The
// organizer no longer has a right-edge panel; it lives in DeepSeek's left
// sidebar. App keeps the portable data flow (account id, storage load + sync)
// and renders <SidebarOrganizer/>.

import { useEffect, useCallback } from 'preact/hooks';
import { StoreProvider, useStore } from './store';
import { ErrorBoundary } from './error-boundary';
import { SidebarOrganizer } from './components/SidebarOrganizer';
import { OnboardingBanner } from './components/OnboardingBanner';
import {
  getFolders,
  getChatSnapshots,
  getChatFolders,
  getSanitizedSettings,
} from '../shared/storage';
import { DEFAULT_SETTINGS } from '../shared/constants';
import { sanitizeStoredSettings } from '../shared/utils';

function AppInner() {
  const { state, dispatch } = useStore();

  // ---- Load all data on mount ----
  const loadAllData = useCallback(async () => {
    try {
      if (!state.accountId) return;
      dispatch({ type: 'SET_LOADING', loading: true });

      const [folders, snapshots, chatFolders, settings] = await Promise.all([
        getFolders(state.accountId),
        getChatSnapshots(state.accountId),
        getChatFolders(state.accountId),
        getSanitizedSettings(),
      ]);

      dispatch({ type: 'SET_FOLDERS', folders });
      dispatch({ type: 'SET_CHAT_SNAPSHOTS', snapshots });
      dispatch({ type: 'SET_CHAT_FOLDERS', chatFolders });
      dispatch({ type: 'SET_SETTINGS', settings });

      dispatch({ type: 'SET_LOADING', loading: false });
    } catch (err) {
      dispatch({ type: 'SET_ERROR', error: 'Failed to load data' });
      dispatch({ type: 'SET_LOADING', loading: false });
    }
  }, [state.accountId]);

  // Detect account ID (mirrors content/main.ts extractAccountId so the storage
  // keys match between the snapshot pipeline and the UI).
  useEffect(() => {
    try {
      const nextData = (window as any).__NEXT_DATA__;
      if (nextData?.props?.pageProps?.user?.id) {
        dispatch({ type: 'SET_ACCOUNT_ID', accountId: nextData.props.pageProps.user.id });
      } else {
        const hash = btoa(window.location.origin).replace(/[^a-zA-Z0-9]/g, '').slice(0, 16);
        dispatch({ type: 'SET_ACCOUNT_ID', accountId: hash });
      }
    } catch {
      const hash = btoa(window.location.origin).replace(/[^a-zA-Z0-9]/g, '').slice(0, 16);
      dispatch({ type: 'SET_ACCOUNT_ID', accountId: hash });
    }
  }, []);

  // Reload data when accountId changes
  useEffect(() => {
    if (state.accountId) {
      loadAllData();
    }
  }, [state.accountId, loadAllData]);

  // ---- chrome.storage.onChanged listener (cross-tab + SW-driven updates) ----
  useEffect(() => {
    if (!state.accountId) return;

    const handleStorageChange = (
      changes: Record<string, chrome.storage.StorageChange>,
      areaName: string,
    ) => {
      if (areaName !== 'local') return;

      const prefixFolders = `folders:${state.accountId}`;
      const prefixChatFolders = `chatFolders:${state.accountId}`;
      const prefixSnapshots = `chatSnapshots:${state.accountId}`;

      for (const [key, change] of Object.entries(changes)) {
        if (key === prefixFolders) {
          dispatch({ type: 'SET_FOLDERS', folders: change.newValue ?? [] });
        } else if (key === prefixChatFolders) {
          dispatch({ type: 'SET_CHAT_FOLDERS', chatFolders: change.newValue ?? {} });
        } else if (key === prefixSnapshots) {
          dispatch({ type: 'SET_CHAT_SNAPSHOTS', snapshots: change.newValue ?? {} });
        } else if (key === 'settings') {
          dispatch({
            type: 'SET_SETTINGS',
            settings: sanitizeStoredSettings(change.newValue, DEFAULT_SETTINGS),
          });
        }
      }
    };

    chrome.storage.onChanged.addListener(handleStorageChange);
    return () => chrome.storage.onChanged.removeListener(handleStorageChange);
  }, [state.accountId]);

  // No chrome.runtime.onMessage listener here. The service worker's only reply
  // to the UI is AI_REVIEW_RESULT, which it delivers via sendResponse to the
  // caller (ReviewView, on the options page) rather than broadcasting. The
  // storage listener above is what repaints this sidebar when a review files
  // chats into the useless folder.

  // ---- Dismiss error after timeout ----
  useEffect(() => {
    if (state.error) {
      const timer = setTimeout(() => {
        dispatch({ type: 'SET_ERROR', error: null });
      }, 5000);
      return () => clearTimeout(timer);
    }
  }, [state.error]);

  const showOnboarding = state.settings && !state.settings.onboardingDismissed;

  return (
    <div className="dso-root">
      {showOnboarding && <OnboardingBanner />}
      <SidebarOrganizer />
      {state.error && (
        <div className="dso-toast" role="alert">
          <span className="dso-toast-icon">
            <svg viewBox="0 0 16 16" fill="currentColor">
              <path d="M8 1a7 7 0 100 14A7 7 0 008 1zM7 5h2v4H7V5zm0 5h2v2H7v-2z" />
            </svg>
          </span>
          <span className="dso-toast-message">{state.error}</span>
          <button
            className="dso-toast-close"
            onClick={() => dispatch({ type: 'SET_ERROR', error: null })}
            aria-label="Dismiss error"
          >
            <svg viewBox="0 0 16 16" fill="currentColor">
              <path d="M4.646 4.646a.5.5 0 01.708 0L8 7.293l2.646-2.647a.5.5 0 01.708.708L8.707 8l2.647 2.646a.5.5 0 01-.708.708L8 8.707l-2.646 2.647a.5.5 0 01-.708-.708L7.293 8 4.646 5.354a.5.5 0 010-.708z" />
            </svg>
          </button>
        </div>
      )}
    </div>
  );
}

export default function App() {
  return (
    <StoreProvider>
      <ErrorBoundary>
        <AppInner />
      </ErrorBoundary>
    </StoreProvider>
  );
}
