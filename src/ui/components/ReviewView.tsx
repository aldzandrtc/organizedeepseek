// ReviewView.tsx - AI review tab with setup, loading, and results states

import { useState, useCallback, useEffect, useRef, useMemo } from 'preact/hooks';
import { useStore } from '../store';
import { ReviewItem } from './ReviewItem';
import { PrivacyNotice } from './PrivacyNotice';
import { saveReviewSession, getReviewSession } from '../../shared/storage';
import { fileChatsAsUseless, findUselessFolderId } from '../../shared/useless';
import { autoFileReviewResult } from '../auto-file';
import { isoNow, nanoid } from '../../shared/utils';
import type { ReviewSession, ReviewCandidate } from '../../shared/types';

export function ReviewView() {
  const { state, dispatch } = useStore();
  const [selectedCandidates, setSelectedCandidates] = useState<Set<string>>(
    new Set()
  );
  const keepaliveInterval = useRef<ReturnType<typeof setInterval> | null>(null);
  const isMounted = useRef(true);

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      isMounted.current = false;
      if (keepaliveInterval.current) {
        clearInterval(keepaliveInterval.current);
        keepaliveInterval.current = null;
      }
    };
  }, []);

  const hasApiKey = state.settings.hasApiKey === true;

  const uselessFolderId = findUselessFolderId(state.folders);

  // What the list shows: flagged chats that are still awaiting a decision.
  //
  // Anything already sitting in the useless folder is filtered out here rather
  // than only being pruned on the way in. A stored session outlives the action
  // that acted on it - auto-filing, a "Move to useless" from another tab, a
  // drag in the sidebar - and without this the same chats came back every time
  // the session was reloaded, so a second "move" reported "0 moved" against a
  // list that visibly still had them in it.
  const candidates = useMemo(() => {
    const all = state.reviewSession?.candidates ?? [];
    if (uselessFolderId === null) return all;
    return all.filter((c) => state.chatFolders[c.chatId] !== uselessFolderId);
  }, [state.reviewSession, state.chatFolders, uselessFolderId]);

  const isLoading = state.isLoading;

  // Reset selection when session changes
  useEffect(() => {
    setSelectedCandidates(new Set());
  }, [state.reviewSession?.id]);

  // Keep-alive ping during loading
  useEffect(() => {
    if (isLoading) {
      keepaliveInterval.current = setInterval(() => {
        chrome.runtime.sendMessage({ type: 'AI_REVIEW_KEEPALIVE' });
      }, 15000);
    } else {
      if (keepaliveInterval.current) {
        clearInterval(keepaliveInterval.current);
        keepaliveInterval.current = null;
      }
    }
    return () => {
      if (keepaliveInterval.current) {
        clearInterval(keepaliveInterval.current);
        keepaliveInterval.current = null;
      }
    };
  }, [isLoading]);

  const handleToggleCandidate = useCallback((chatId: string) => {
    setSelectedCandidates(prev => {
      const next = new Set(prev);
      if (next.has(chatId)) {
        next.delete(chatId);
      } else {
        next.add(chatId);
      }
      return next;
    });
  }, []);

  // Selection intersected with what's actually on screen. Selecting all and
  // then filing removes rows from the list; the ids would otherwise linger in
  // the Set and be re-submitted (and re-counted) on the next action.
  const selectedVisible = useMemo(
    () => candidates.filter((c) => selectedCandidates.has(c.chatId)),
    [candidates, selectedCandidates],
  );

  const handleSelectAll = useCallback(() => {
    if (selectedVisible.length === candidates.length) {
      setSelectedCandidates(new Set());
    } else {
      setSelectedCandidates(new Set(candidates.map(c => c.chatId)));
    }
  }, [candidates, selectedVisible.length]);

  // The chats this review would cover. Sourced from chatSnapshots rather than
  // chatFolders: a chat has no entry in the mapping until it's first moved, so
  // scanning the mapping would miss everything that's never been filed. Shared
  // with the header so the counts on screen describe the real scope instead of
  // "every chat we've ever seen".
  const chatsInScope = useMemo(() => {
    if (state.selectedFolderId === null) {
      // "All Chats" - everything except what's already been filed as useless;
      // re-reviewing the reject pile would just re-flag it every run.
      return Object.keys(state.chatSnapshots).filter(
        (chatId) =>
          uselessFolderId === null || state.chatFolders[chatId] !== uselessFolderId,
      );
    }
    return Object.keys(state.chatSnapshots).filter(
      (chatId) => state.chatFolders[chatId] === state.selectedFolderId,
    );
  }, [uselessFolderId, state.selectedFolderId, state.chatSnapshots, state.chatFolders]);

  const handleRunReview = useCallback(async () => {
    if (!state.accountId) return;

    const chatIds = chatsInScope;

    if (chatIds.length === 0) {
      dispatch({ type: 'SET_ERROR', error: 'No chats in this folder to review' });
      return;
    }

    dispatch({ type: 'SET_LOADING', loading: true });

    // Create a placeholder review session
    const session: ReviewSession = {
      id: nanoid(),
      folderId: state.selectedFolderId ?? '__all__',
      candidates: [],
      status: 'loading',
      source: 'ai',
      createdAt: isoNow(),
    };

    await saveReviewSession(session);
    dispatch({ type: 'SET_REVIEW_SESSION', session });

    // Send to the service worker and handle its reply here. The SW answers with
    // sendResponse, which resolves this promise. It does not fire
    // chrome.runtime.onMessage listeners, so the result has to be consumed at
    // the call site rather than by a separate listener.
    const folderKey = state.selectedFolderId ?? '__all__';
    try {
      const response = (await chrome.runtime.sendMessage({
        type: 'REQUEST_AI_REVIEW',
        chatIds,
        folderId: folderKey,
      })) as
        | { candidates?: ReviewCandidate[]; source?: string; error?: string }
        | undefined;

      if (!isMounted.current) return;
      dispatch({ type: 'SET_LOADING', loading: false });

      // Report API failures instead of quietly presenting heuristic output as
      // though the AI had run.
      if (response?.error) {
        dispatch({ type: 'SET_ERROR', error: response.error });
      }

      const updated = await getReviewSession(folderKey);
      if (!isMounted.current) return;
      dispatch({ type: 'SET_REVIEW_SESSION', session: updated });

      await autoFileReviewResult(
        state.accountId,
        response?.candidates,
        state.settings.uselessConfidenceThreshold,
        dispatch,
        updated,
        response?.source === 'heuristic' ? 'heuristic' : 'ai',
      );
    } catch (err) {
      // Includes the MV3 case where the worker is torn down mid-review and the
      // message port closes - previously this just spun until the 2m timeout.
      const message = err instanceof Error ? err.message : String(err);
      console.error('[DSO] AI review failed:', err);
      if (!isMounted.current) return;
      dispatch({ type: 'SET_LOADING', loading: false });
      dispatch({ type: 'SET_ERROR', error: `Review failed: ${message}` });
    }
  }, [state.accountId, state.selectedFolderId, state.settings, chatsInScope, dispatch]);

  // Review never deletes. The strongest action it offers is filing a chat into
  // the "useless" folder, which hides it from All Chats but leaves it intact on
  // DeepSeek. High-confidence flags get filed automatically when the review
  // lands (see ui/auto-file.ts); this is the manual path for the rest.
  const handleFileSelected = useCallback(async () => {
    if (selectedVisible.length === 0 || !state.accountId) return;

    try {
      const { movedIds, folders, chatFolders } = await fileChatsAsUseless(
        state.accountId,
        selectedVisible.map((c) => c.chatId),
        // Pass the candidates themselves, not just ids: their confidence is
        // what an erase-by-score later has to work from.
        selectedVisible,
        state.reviewSession?.source ?? 'ai',
      );

      if (movedIds.length > 0 && folders && chatFolders) {
        dispatch({ type: 'SET_FOLDERS', folders });
        dispatch({ type: 'SET_CHAT_FOLDERS', chatFolders: { ...chatFolders } });
      }

      // Take them out of the stored session as well. The visible-list filter
      // above would hide them anyway, but a session that keeps growing a tail
      // of already-handled candidates is what made the counts nonsense.
      if (state.reviewSession) {
        const filedIds = new Set(selectedVisible.map((c) => c.chatId));
        const remaining = state.reviewSession.candidates.filter(
          (c) => !filedIds.has(c.chatId),
        );
        const pruned: ReviewSession = { ...state.reviewSession, candidates: remaining };
        await saveReviewSession(pruned);
        dispatch({ type: 'SET_REVIEW_SESSION', session: pruned });
      }

      setSelectedCandidates(new Set());
      dispatch({
        type: 'SET_ERROR',
        error: `${selectedVisible.length} chat${selectedVisible.length === 1 ? '' : 's'} filed as useless`,
      });
    } catch (err) {
      console.error('[DSO] Failed to file review candidates as useless:', err);
      dispatch({ type: 'SET_ERROR', error: 'Failed to file chats as useless' });
    }
  }, [selectedVisible, state.accountId, state.reviewSession, dispatch]);

  const handleDismissSelected = useCallback(async () => {
    // Guarded on the session, not on selectedFolderId: null is now a real
    // selection ("All Chats") rather than a missing one, and the old guard
    // silently disabled Dismiss in what is the default view.
    if (state.reviewSession && selectedVisible.length > 0) {
      const dismissed = new Set(selectedVisible.map((c) => c.chatId));
      const updatedCandidates = state.reviewSession.candidates.filter(
        c => !dismissed.has(c.chatId)
      );
      const updatedSession: ReviewSession = {
        ...state.reviewSession,
        candidates: updatedCandidates,
      };
      await saveReviewSession(updatedSession);
      dispatch({ type: 'SET_REVIEW_SESSION', session: updatedSession });
      setSelectedCandidates(new Set());
    }
  }, [state.reviewSession, selectedVisible, dispatch]);

  const totalChats = chatsInScope.length;
  const flaggedCount = candidates.length;
  const scopeLabel =
    state.selectedFolderId === null
      ? 'All Chats'
      : state.folders.find((f) => f.id === state.selectedFolderId)?.name ?? 'this folder';

  // ----------------------------------------------------------
  // Render based on state
  // ----------------------------------------------------------

  // State 1: No API key configured (falls back to heuristic analysis)
  if (!hasApiKey) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
        <div className="dso-review-setup">
          <div className="dso-review-setup-icon" aria-hidden="true">
            <svg viewBox="0 0 48 48" fill="currentColor">
              <path d="M24 4C12.95 4 4 12.95 4 24s8.95 20 20 20 20-8.95 20-20S35.05 4 24 4zm2 30h-4v-4h4v4zm0-8h-4V14h4v12z" />
            </svg>
          </div>
          <div className="dso-review-setup-text">
            AI review requires an API key. Running heuristic analysis instead.
          </div>
          <div className="dso-review-setup-text" style={{ fontSize: '12px' }}>
            Configure your API key in{' '}
            <a
              className="dso-review-setup-link"
              href="#"
              onClick={(e) => {
                e.preventDefault();
                chrome.runtime.openOptionsPage?.();
              }}
            >
              extension settings
            </a>{' '}
            for AI-powered analysis.
          </div>
          <button
            className="dso-review-run-btn"
            onClick={handleRunReview}
            disabled={isLoading}
            style={{ marginTop: '12px' }}
            aria-label="Run heuristic review"
          >
            Run Heuristic Review
          </button>
        </div>
        <PrivacyNotice />
      </div>
    );
  }

  // State 2: Loading / Running review
  if (isLoading) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: '16px', padding: '24px' }}>
          <div className="dso-spinner" aria-label="Analyzing chats">
            <div className="dso-spinner-circle" />
          </div>
          <div style={{ fontSize: '14px', fontWeight: 500, color: 'var(--dso-text-secondary)' }}>
            Reading and analyzing {totalChats} chats…
          </div>
          <span className="dso-review-keepalive" role="status">
            <span className="dso-spinner--inline">
              <span className="dso-spinner-circle" />
            </span>
            Review in progress
          </span>
        </div>
        <PrivacyNotice />
      </div>
    );
  }

  // State 3: Results
  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      {/* Summary banner */}
      <div className="dso-review-summary">
        <span className="dso-review-summary-flag">
          {flaggedCount} of {totalChats} chats flagged in {scopeLabel}
        </span>
        {candidates.length > 0 && (
          <button
            className="dso-dialog-btn"
            onClick={handleSelectAll}
            style={{ fontSize: '12px', padding: '2px 8px' }}
          >
            {selectedVisible.length === candidates.length
              ? 'Deselect all'
              : 'Select all'}
          </button>
        )}
      </div>

      {/* Candidate list */}
      <div style={{ overflowY: 'auto', flex: 1 }}>
        {candidates.length === 0 ? (
          <div className="dso-empty" role="status">
            <div className="dso-empty-icon" aria-hidden="true">
              <svg viewBox="0 0 16 16" fill="currentColor">
                <path d="M16 8A8 8 0 110 8a8 8 0 0116 0zm-3.97-3.03a.75.75 0 00-1.08.022L7.477 9.417 5.384 7.323a.75.75 0 00-1.06 1.06L6.97 11.03a.75.75 0 001.079-.02l3.992-4.99a.75.75 0 00-.01-1.05z" />
              </svg>
            </div>
            <div className="dso-empty-text">
              No cleanup candidates found
            </div>
            <div className="dso-empty-subtext">
              Your chats look well-organized
            </div>
          </div>
        ) : (
          <div className="dso-review-candidates" role="listbox" aria-label="Review candidates" aria-multiselectable="true">
            {candidates.map(candidate => (
              <ReviewItem
                key={candidate.chatId}
                candidate={candidate}
                isSelected={selectedCandidates.has(candidate.chatId)}
                onToggle={handleToggleCandidate}
              />
            ))}
          </div>
        )}
      </div>

      {/* Action bar */}
      <div className="dso-review-action-bar">
        <button
          className="dso-review-run-btn"
          onClick={handleRunReview}
          disabled={isLoading}
          aria-label="Run AI review"
        >
          <svg viewBox="0 0 16 16" fill="currentColor" width="14" height="14">
            <path d="M8 2a5.53 5.53 0 00-3.594 1.342c-.766.66-1.321 1.52-1.464 2.383C1.266 6.095 0 7.555 0 9.318 0 11.366 2.24 13 5 13h6c2.343 0 4.5-1.38 4.5-3.318 0-1.782-1.348-3.097-3.342-3.684C10.556 3.69 8.598 2 6 2h.5a.5.5 0 010 1H6c1.82 0 3.122.926 3.86 2.42a.5.5 0 00.463.3c2.285 0 4.177 1.252 4.177 2.762C14.5 10.65 12.437 12 9 12H5c-2.396 0-4-1.207-4-2.682 0-1.202.955-2.367 2.518-2.87a.5.5 0 00.358-.477c0-.82.42-1.534 1.042-2.068A4.53 4.53 0 018 3c.568 0 1.12.112 1.625.296A.5.5 0 009.5 2.35 5.53 5.53 0 008 2z" />
          </svg>
          Run Review
        </button>

        {/* File away (never deletes) */}
        {selectedVisible.length > 0 && (
          <>
            <button
              className="dso-batch-btn"
              onClick={handleFileSelected}
              style={{ marginLeft: 'auto' }}
              title="Hide these from All Chats. They stay on DeepSeek."
            >
              Move to useless ({selectedVisible.length})
            </button>
            <button
              className="dso-batch-btn"
              onClick={handleDismissSelected}
            >
              Dismiss
            </button>
          </>
        )}
      </div>

      <PrivacyNotice />
    </div>
  );
}
