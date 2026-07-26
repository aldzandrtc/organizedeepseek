// PurgeDialog.tsx - Erase chats from the useless folder by review confidence.
//
// This is the one place in the extension that destroys something. Everything
// else "files" or "hides"; here the chats are deleted from DeepSeek itself and
// are not recoverable, so the dialog is deliberately slow: it shows exactly
// which chats a threshold takes, then asks a second time before firing.
//
// Only chats carrying a review score can be selected. A chat dragged into the
// folder by hand has no confidence attached and is never swept up by a
// "≥ N" erase - it would be indistinguishable from a chat scored 0.

import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { useStore } from '../store';
import {
  listUselessChats,
  selectForErase,
  forgetChats,
  type ScoredUselessChat,
} from '../../shared/useless';
import { deleteChats } from '../../content/chat-delete';
import { markErased } from '../../content/native-list-filter';

interface PurgeDialogProps {
  onClose: () => void;
}

type Phase = 'choose' | 'confirm' | 'working';

export function PurgeDialog({ onClose }: PurgeDialogProps) {
  const { state, dispatch } = useStore();
  const [chats, setChats] = useState<ScoredUselessChat[] | null>(null);
  const [threshold, setThreshold] = useState(
    state.settings.uselessConfidenceThreshold ?? 8,
  );
  const [phase, setPhase] = useState<Phase>('choose');
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(
    null,
  );
  const cancelRef = useRef<HTMLButtonElement>(null);

  // Focus Cancel, never the destructive button: this dialog opens straight off
  // a context-menu click, and a stray Enter must not start deleting.
  useEffect(() => {
    cancelRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!state.accountId) return;
    let cancelled = false;
    listUselessChats(state.accountId)
      .then((rows) => {
        if (!cancelled) setChats(rows);
      })
      .catch((err) => {
        console.error('[DSO] Failed to read the useless folder:', err);
        if (!cancelled) setChats([]);
      });
    return () => {
      cancelled = true;
    };
  }, [state.accountId]);

  // Escape closes, except mid-delete: the request is already in flight and
  // closing would drop the only surface reporting what happened.
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      if (phase !== 'working') onClose();
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [phase, onClose]);

  const matching = useMemo(
    () => (chats ? selectForErase(chats, threshold) : []),
    [chats, threshold],
  );
  const unscored = useMemo(
    () => (chats ? chats.filter((c) => c.confidence === null).length : 0),
    [chats],
  );

  const handleThreshold = useCallback((e: Event) => {
    const raw = parseInt((e.target as HTMLInputElement).value, 10);
    if (!Number.isFinite(raw)) return;
    setThreshold(Math.max(0, Math.min(10, raw)));
  }, []);

  const handleErase = useCallback(async () => {
    if (!state.accountId || matching.length === 0) return;
    setPhase('working');

    const ids = matching.map((c) => c.chatId);
    setProgress({ done: 0, total: ids.length });
    try {
      const { deleted, failed } = await deleteChats(ids, (done, total) =>
        setProgress({ done, total }),
      );

      // Only chats DeepSeek confirmed are forgotten locally. One that failed is
      // still on the server, so it keeps its folder entry and its score.
      if (deleted.length > 0) {
        // Hide the rows first: forgetChats drops their folder mapping, and an
        // erased chat with no mapping reads as "unfiled" to the native-list
        // filter - it would pop back into All Chats until the next reload.
        markErased(deleted);
        const { chatFolders } = await forgetChats(state.accountId, deleted);
        dispatch({ type: 'SET_CHAT_FOLDERS', chatFolders: { ...chatFolders } });
      }

      // DeepSeek's own list doesn't know about deletes made behind its back,
      // so say so rather than leaving the user staring at rows that are gone.
      const summary =
        failed.length === 0
          ? `${deleted.length} chat${deleted.length === 1 ? '' : 's'} erased — reload to refresh DeepSeek's list`
          : `${deleted.length} erased, ${failed.length} failed (${failed[0].error ?? 'unknown error'})`;
      dispatch({ type: 'SET_ERROR', error: summary });
      onClose();
    } catch (err) {
      console.error('[DSO] Erase failed:', err);
      dispatch({ type: 'SET_ERROR', error: 'Erase failed — nothing was deleted' });
      setProgress(null);
      setPhase('choose');
    }
  }, [state.accountId, matching, dispatch, onClose]);

  const total = chats?.length ?? 0;

  return (
    <div
      className="dso-dialog-overlay"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget && phase !== 'working') onClose();
      }}
    >
      <div
        className="dso-dialog dso-purge"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="dso-purge-title"
      >
        <div className="dso-dialog-title" id="dso-purge-title">
          Erase by confidence
        </div>

        {chats === null ? (
          <div className="dso-dialog-message">Reading the useless folder…</div>
        ) : (
          <>
            <div className="dso-dialog-message">
              Permanently deletes chats from DeepSeek. This cannot be undone and
              is the only action here that touches your DeepSeek account.
            </div>

            <label className="dso-purge-row" htmlFor="dso-purge-threshold">
              <span className="dso-purge-label">Confidence at least</span>
              <input
                id="dso-purge-threshold"
                className="dso-purge-input"
                type="number"
                min={0}
                max={10}
                value={threshold}
                onInput={handleThreshold}
                disabled={phase !== 'choose'}
              />
              <span className="dso-purge-label">/ 10</span>
            </label>

            <div className="dso-purge-summary">
              <strong>{matching.length}</strong> of {total} chat
              {total === 1 ? '' : 's'} in the folder match
              {unscored > 0 && (
                <span className="dso-purge-note">
                  {' '}
                  · {unscored} filed by hand (no score) — never erased
                </span>
              )}
            </div>

            {matching.length > 0 && (
              <div className="dso-purge-list" role="list">
                {matching.map((c) => (
                  <div className="dso-purge-item" role="listitem" key={c.chatId}>
                    <span className="dso-purge-score">{c.confidence}</span>
                    <span className="dso-purge-title" title={c.explanation}>
                      {c.title || 'Untitled'}
                    </span>
                  </div>
                ))}
              </div>
            )}

            {phase === 'confirm' && (
              <div className="dso-purge-warning" role="alert">
                Delete {matching.length} chat{matching.length === 1 ? '' : 's'} from
                DeepSeek for good?
              </div>
            )}

            {phase === 'working' && progress && (
              <div className="dso-purge-warning" role="status">
                Erasing {progress.done} of {progress.total}…
              </div>
            )}
          </>
        )}

        <div className="dso-dialog-actions">
          <button
            ref={cancelRef}
            className="dso-dialog-btn"
            type="button"
            onClick={onClose}
            disabled={phase === 'working'}
          >
            Cancel
          </button>
          {phase === 'confirm' ? (
            <button
              className="dso-dialog-btn dso-dialog-btn--danger"
              type="button"
              onClick={handleErase}
            >
              Yes, erase {matching.length}
            </button>
          ) : (
            <button
              className="dso-dialog-btn dso-dialog-btn--danger"
              type="button"
              onClick={() => setPhase('confirm')}
              disabled={phase === 'working' || matching.length === 0}
            >
              {phase === 'working'
                ? 'Erasing…'
                : `Erase ${matching.length} chat${matching.length === 1 ? '' : 's'}`}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
