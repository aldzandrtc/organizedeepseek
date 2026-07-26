// FolderContents.tsx - The chats inside the selected folder, with the controls
// to take them back out.
//
// Membership is read from the chatFolders mapping rather than from the rendered
// page: DeepSeek keeps only ~100 rows in the DOM, so a folder holding anything
// older had chats that were literally unreachable - the count said 40 and the
// sidebar showed 6. Titles come from the snapshot store, falling back to the
// id, so a chat can never be hidden just because its snapshot is missing.

import { useCallback, useEffect, useMemo, useState } from 'preact/hooks';
import { useStore } from '../store';
import { getUselessMeta } from '../../shared/storage';
import { unfileChats, isUselessFolder } from '../../shared/useless';
import type { UselessEntry } from '../../shared/types';

interface Row {
  chatId: string;
  title: string;
  url: string;
  lastActivity: number;
  entry?: UselessEntry;
}

export function FolderContents() {
  const { state, dispatch } = useStore();
  const [meta, setMeta] = useState<Record<string, UselessEntry>>({});

  const folder = state.folders.find((f) => f.id === state.selectedFolderId);
  const isUseless = folder ? isUselessFolder(folder) : false;

  // The scores are only worth showing for the AI's own bucket - they're the
  // whole reason a chat is sitting in it, and the thing you check before
  // deciding it was filed by mistake.
  useEffect(() => {
    if (!state.accountId || !isUseless) {
      setMeta({});
      return;
    }
    let cancelled = false;
    getUselessMeta(state.accountId)
      .then((m) => {
        if (!cancelled) setMeta(m);
      })
      .catch(() => {
        if (!cancelled) setMeta({});
      });
    return () => {
      cancelled = true;
    };
  }, [state.accountId, isUseless, state.chatFolders]);

  const rows = useMemo<Row[]>(() => {
    if (!state.selectedFolderId) return [];
    const out: Row[] = [];
    for (const [chatId, folderId] of Object.entries(state.chatFolders)) {
      if (folderId !== state.selectedFolderId) continue;
      const snap = state.chatSnapshots[chatId];
      out.push({
        chatId,
        title: snap?.title || meta[chatId]?.title || 'Untitled',
        url: snap?.url ?? `/a/chat/s/${chatId}`,
        lastActivity: snap?.lastActivity ? Date.parse(snap.lastActivity) : 0,
        entry: meta[chatId],
      });
    }
    return out.sort((a, b) => b.lastActivity - a.lastActivity);
  }, [state.selectedFolderId, state.chatFolders, state.chatSnapshots, meta]);

  const remove = useCallback(
    async (chatIds: string[]) => {
      if (!state.accountId || chatIds.length === 0) return;
      try {
        const { chatFolders } = await unfileChats(state.accountId, chatIds);
        dispatch({ type: 'SET_CHAT_FOLDERS', chatFolders: { ...chatFolders } });
        dispatch({
          type: 'SET_ERROR',
          error:
            chatIds.length === 1
              ? 'Chat moved back to All Chats'
              : `${chatIds.length} chats moved back to All Chats`,
        });
      } catch (err) {
        console.error('[DSO] Failed to remove chats from folder:', err);
        dispatch({ type: 'SET_ERROR', error: 'Failed to remove from folder' });
      }
    },
    [state.accountId, dispatch],
  );

  if (!state.selectedFolderId) return null;

  if (rows.length === 0) {
    return (
      <div className="dso-empty" role="status">
        <div className="dso-empty-text">Nothing in this folder</div>
        <div className="dso-empty-subtext">
          Drag a chat onto the folder, or right-click one in the list below.
        </div>
      </div>
    );
  }

  return (
    <div className="dso-contents">
      <div className="dso-contents-bar">
        <span className="dso-result-count">
          {rows.length} {rows.length === 1 ? 'chat' : 'chats'}
        </span>
        <button
          className="dso-contents-empty-btn"
          onClick={() => remove(rows.map((r) => r.chatId))}
          title={
            isUseless
              ? 'Move every chat here back to All Chats. Nothing is deleted.'
              : 'Take every chat out of this folder. Nothing is deleted.'
          }
        >
          Remove all
        </button>
      </div>

      <div className="dso-contents-list" role="list">
        {rows.map((row) => (
          <div className="dso-contents-row" role="listitem" key={row.chatId}>
            <a className="dso-contents-link" href={row.url} title={row.title}>
              {row.title}
            </a>
            {row.entry && (
              <span
                className="dso-contents-score"
                title={row.entry.explanation || row.entry.reason}
              >
                {row.entry.confidence}
              </span>
            )}
            <button
              className="dso-contents-remove"
              onClick={() => remove([row.chatId])}
              aria-label={`Remove "${row.title}" from ${folder?.name ?? 'folder'}`}
              title="Move back to All Chats"
            >
              <svg viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
                <path d="M4.646 4.646a.5.5 0 01.708 0L8 7.293l2.646-2.647a.5.5 0 01.708.708L8.707 8l2.647 2.646a.5.5 0 01-.708.708L8 8.707l-2.646 2.647a.5.5 0 01-.708-.708L7.293 8 4.646 5.354a.5.5 0 010-.708z" />
              </svg>
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}
