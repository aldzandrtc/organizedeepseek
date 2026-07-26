// auto-file.ts - Shared "review finished → file the confident ones" step.
//
// Runs in whichever context received AI_REVIEW_RESULT (the sidebar or the
// options page), so it lives here rather than in either app.tsx. The service
// worker deliberately doesn't do this itself: it resolves chats across every
// account at once and has no single accountId to file them under.

import { autoFileCandidates } from '../shared/useless';
import { DEFAULT_SETTINGS } from '../shared/constants';
import type { ReviewCandidate, ReviewSession, ReviewSource } from '../shared/types';
import { saveReviewSession } from '../shared/storage';
import type { AppAction } from './store';

/** Guard against a missing/garbled stored threshold auto-filing everything. */
function resolveThreshold(threshold: number | undefined): number {
  if (typeof threshold !== 'number' || !Number.isFinite(threshold)) {
    return DEFAULT_SETTINGS.uselessConfidenceThreshold;
  }
  return Math.max(0, Math.min(10, threshold));
}

export async function autoFileReviewResult(
  accountId: string | null,
  candidates: ReviewCandidate[] | undefined,
  threshold: number,
  dispatch: (action: AppAction) => void,
  /** The just-saved session, so filed candidates can be struck from it. */
  session?: ReviewSession | null,
  source: ReviewSource = 'ai',
): Promise<void> {
  if (!accountId || !Array.isArray(candidates) || candidates.length === 0) return;

  try {
    const { movedIds, folders, chatFolders, filed } = await autoFileCandidates(
      accountId,
      candidates,
      resolveThreshold(threshold),
      source,
    );

    // Filed chats leave the review list even when movedIds is empty (they were
    // already in the folder from an earlier run) - the list is "still needs a
    // decision", and these don't.
    if (filed.length > 0 && session) {
      const filedIds = new Set(filed.map((c) => c.chatId));
      const remaining = session.candidates.filter((c) => !filedIds.has(c.chatId));
      if (remaining.length !== session.candidates.length) {
        const pruned: ReviewSession = { ...session, candidates: remaining };
        await saveReviewSession(pruned);
        dispatch({ type: 'SET_REVIEW_SESSION', session: pruned });
      }
    }

    if (movedIds.length === 0 || !folders || !chatFolders) return;

    dispatch({ type: 'SET_FOLDERS', folders });
    dispatch({ type: 'SET_CHAT_FOLDERS', chatFolders: { ...chatFolders } });
    dispatch({
      type: 'SET_ERROR',
      error: `${movedIds.length} chat${movedIds.length === 1 ? '' : 's'} auto-filed as useless (confidence ≥ ${resolveThreshold(threshold)})`,
    });
  } catch (err) {
    console.error('[DSO] Auto-filing review candidates failed:', err);
  }
}
