// options/app.tsx - Preact root for the AI Review view on the options page.
//
// The options page can't read window.__NEXT_DATA__ (it's not on deepseek.com),
// so the accountId is discovered by scanning chrome.storage for namespaced
// keys. Mounted inside a shadow host (see main.ts) so the dso theme tokens +
// component styles apply unchanged.

import { useEffect, useState, useCallback } from 'preact/hooks';
import { StoreProvider, useStore } from '../ui/store';
import { ErrorBoundary } from '../ui/error-boundary';
import { ReviewView } from '../ui/components/ReviewView';
import { autoFileReviewResult } from '../ui/auto-file';
import {
  getFolders,
  getChatFolders,
  getChatSnapshots,
  getSanitizedSettings,
  getReviewSession,
} from '../shared/storage';
import { DEFAULT_SETTINGS } from '../shared/constants';
import { sanitizeStoredSettings } from '../shared/utils';
import type { Folder } from '../shared/types';

/** Discover the (first) accountId present in storage. */
async function discoverAccountId(): Promise<string | null> {
  const all = await chrome.storage.local.get(null);
  const key = Object.keys(all).find((k) => k.startsWith('chatSnapshots:'));
  if (key) return key.slice('chatSnapshots:'.length);
  const fkey = Object.keys(all).find((k) => k.startsWith('folders:'));
  return fkey ? fkey.slice('folders:'.length) : null;
}

function OptionsInner() {
  const { state, dispatch } = useStore();

  // Detect accountId from storage (options page isn't on deepseek.com).
  useEffect(() => {
    discoverAccountId().then((id) => {
      if (id) dispatch({ type: 'SET_ACCOUNT_ID', accountId: id });
    });
  }, []);

  const loadAllData = useCallback(async () => {
    if (!state.accountId) return;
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

    const session = await getReviewSession(state.selectedFolderId ?? '__all__');
    dispatch({ type: 'SET_REVIEW_SESSION', session });
  }, [state.accountId, state.selectedFolderId]);

  useEffect(() => {
    if (state.accountId) loadAllData();
  }, [state.accountId, loadAllData]);

  // Reflect cross-context storage changes (e.g. the sidebar filing a chat).
  useEffect(() => {
    if (!state.accountId) return;
    const handler = (
      changes: Record<string, chrome.storage.StorageChange>,
      area: string,
    ) => {
      if (area !== 'local') return;
      const p = `chatSnapshots:${state.accountId}`;
      const pf = `folders:${state.accountId}`;
      const pcf = `chatFolders:${state.accountId}`;
      for (const [key, change] of Object.entries(changes)) {
        if (key === p) dispatch({ type: 'SET_CHAT_SNAPSHOTS', snapshots: change.newValue ?? {} });
        else if (key === pf) dispatch({ type: 'SET_FOLDERS', folders: change.newValue ?? [] });
        else if (key === pcf) dispatch({ type: 'SET_CHAT_FOLDERS', chatFolders: change.newValue ?? {} });
        else if (key === 'settings') {
          dispatch({
            type: 'SET_SETTINGS',
            settings: sanitizeStoredSettings(change.newValue, DEFAULT_SETTINGS),
          });
        }
      }
    };
    chrome.storage.onChanged.addListener(handler);
    return () => chrome.storage.onChanged.removeListener(handler);
  }, [state.accountId]);

  // NOTE: there is deliberately no onMessage listener for AI_REVIEW_RESULT.
  // The service worker replies with sendResponse, which resolves the promise
  // returned by the original chrome.runtime.sendMessage - it never reaches
  // onMessage listeners. ReviewView.handleRunReview consumes the reply at the
  // call site (error reporting, session reload and auto-filing all live there).

  const handleFolderChange = useCallback(
    (e: Event) => {
      const value = (e.target as HTMLSelectElement).value;
      dispatch({ type: 'SELECT_FOLDER', folderId: value === '__all__' ? null : value });
    },
    [dispatch],
  );

  const folders: Folder[] = state.folders;

  return (
    <div className="dso-options-views">
      <div className="dso-options-folder-bar">
        <label className="dso-options-folder-label" htmlFor="dso-folder-select">
          Folder
        </label>
        <select id="dso-folder-select" className="dso-options-folder-select" onChange={handleFolderChange}>
          <option value="__all__">All Chats</option>
          {folders.map((f) => (
            <option key={f.id} value={f.id}>{f.name}</option>
          ))}
        </select>
      </div>

      {/* The options page had no error surface at all, so a failed review
          (e.g. a 400 for a retired model name) looked like a review that
          simply found nothing. Persistent banner, dismissed explicitly. */}
      {state.error && (
        <div className="dso-options-banner" role="alert">
          <span className="dso-options-banner-text">{state.error}</span>
          <button
            className="dso-options-banner-close"
            onClick={() => dispatch({ type: 'SET_ERROR', error: null })}
            aria-label="Dismiss message"
          >
            ×
          </button>
        </div>
      )}

      <div className="dso-options-view">
        <ReviewView />
      </div>
    </div>
  );
}

export default function OptionsApp() {
  return (
    <StoreProvider>
      <ErrorBoundary>
        <OptionsInner />
      </ErrorBoundary>
    </StoreProvider>
  );
}
