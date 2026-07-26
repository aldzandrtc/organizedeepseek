// FolderTree.tsx - Recursive folder tree with a virtual "All Chats" root

import { useCallback } from 'preact/hooks';
import { useStore } from '../store';
import { FolderItem } from './FolderItem';
import {
  getFolders,
  saveFolders,
  getChatFolders,
  saveChatFolders,
  withStorageLock,
} from '../../shared/storage';
import { isUselessFolder, findUselessFolderId } from '../../shared/useless';
import { nanoid, isoNow } from '../../shared/utils';
import type { Folder } from '../../shared/types';

interface FolderTreeProps {
  folders: Folder[];
  parentId: string | null;
  depth: number;
}

function FolderTreeInner({ folders, parentId, depth }: FolderTreeProps) {
  const { state, dispatch } = useStore();

  const children = folders
    .filter(f => f.parentId === parentId)
    .sort((a, b) => {
      // The AI's "useless" bucket always sinks to the bottom of its level;
      // it's a dumping ground, not something to scan past on the way to real folders.
      if (isUselessFolder(a) !== isUselessFolder(b)) return isUselessFolder(a) ? 1 : -1;
      return a.sortOrder - b.sortOrder;
    });

  if (children.length === 0) return null;

  return (
    <div className="dso-folder-children" role="group">
      {children.map(folder => {
        const hasChildren = folders.some(f => f.parentId === folder.id);
        const chatCount = Object.values(state.chatFolders).filter(
          id => id === folder.id
        ).length;
        const isSelected = state.selectedFolderId === folder.id;
        const isExpanded = state.expandedFolderIds.has(folder.id);

        return (
          <div key={folder.id}>
            <FolderItem
              folder={folder}
              depth={depth}
              chatCount={chatCount}
              isSelected={isSelected}
              isExpanded={isExpanded}
              hasChildren={hasChildren}
              onDrop={handleChatDrop}
            />
            {/* Recursively render children if expanded */}
            {isExpanded && (
              <FolderTreeInner
                folders={folders}
                parentId={folder.id}
                depth={depth + 1}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}

// Handle chat drop into a folder. Called from FolderItem's onDrop.
async function handleChatDrop(folderId: string) {
  // ChatItem sets the dragged chat id on a window global at dragstart.
  const chatId = (window as any).__dso_draggedChatId as string | undefined;
  if (!chatId) return;

  // accountId is stashed on window by <FolderTree> below for the same reason:
  // this handler isn't a component, so it can't read the store directly.
  const accountId = (window as any).__dso_accountId as string | undefined;
  if (!accountId) return;

  try {
    const chatFolders = await withStorageLock(async () => {
      const mapping = await getChatFolders(accountId);
      mapping[chatId] = folderId;
      await saveChatFolders(accountId, mapping);
      return mapping;
    });

    // The storage listener in app.tsx picks this up, but dispatch directly too
    // for an immediate UI update.
    const store = (window as any).__dso_store_dispatch;
    if (store) {
      store({ type: 'SET_CHAT_FOLDERS', chatFolders: { ...chatFolders } });
    }
  } catch (err) {
    console.error('[DSO] Failed to move chat to folder:', err);
  }

  (window as any).__dso_draggedChatId = undefined;
}

export function FolderTree() {
  const { state, dispatch } = useStore();

  // Store dispatch on window for drag-drop cross-component communication
  if (typeof window !== 'undefined') {
    (window as any).__dso_store_dispatch = dispatch;
    (window as any).__dso_accountId = state.accountId;
  }

  const handleNewFolder = useCallback(async () => {
    if (!state.accountId) return;
    const accountId = state.accountId;
    try {
      const newFolder: Folder = {
        id: nanoid(),
        name: 'New Folder',
        parentId: null,
        createdAt: isoNow(),
        sortOrder: 0,
      };
      const updated = await withStorageLock(async () => {
        const folders = await getFolders(accountId);
        newFolder.sortOrder = folders.filter(f => f.parentId === null).length;
        const next = [...folders, newFolder];
        await saveFolders(accountId, next);
        return next;
      });
      dispatch({ type: 'SET_FOLDERS', folders: updated });

      // Auto-expand root if it wasn't expanded
      dispatch({ type: 'TOGGLE_FOLDER_EXPAND', folderId: newFolder.id });
    } catch (err) {
      console.error('[DSO] Failed to create folder:', err);
    }
  }, [state.accountId, dispatch]);

  const handleSelectAllChats = useCallback(() => {
    dispatch({ type: 'SELECT_FOLDER', folderId: null });
  }, [dispatch]);

  // Counted from chatSnapshots, not chatFolders: chats are absent from the
  // mapping until first moved, so counting the mapping would read near-zero.
  const uselessFolderId = findUselessFolderId(state.folders);
  const allChatsCount = Object.keys(state.chatSnapshots).filter(chatId => {
    return uselessFolderId === null || state.chatFolders[chatId] !== uselessFolderId;
  }).length;
  const isAllChatsSelected = state.selectedFolderId === null;

  return (
    <div className="dso-folder-tree" role="tree" aria-label="Chat folders">
      {/* Virtual "All Chats" root: the unfiltered view, minus useless. */}
      <button
        className={`dso-folder-item ${isAllChatsSelected ? 'dso-folder-item--selected' : ''}`}
        onClick={handleSelectAllChats}
        role="treeitem"
        aria-selected={isAllChatsSelected}
        style={{ paddingLeft: '12px' }}
      >
        <span className="dso-folder-chevron dso-folder-chevron--placeholder" aria-hidden="true" />
        <span className="dso-folder-icon" aria-hidden="true">
          <svg viewBox="0 0 16 16" fill="currentColor">
            <path d="M2 3.5a.5.5 0 01.5-.5h11a.5.5 0 010 1h-11a.5.5 0 01-.5-.5zm0 4a.5.5 0 01.5-.5h11a.5.5 0 010 1h-11a.5.5 0 01-.5-.5zm0 4a.5.5 0 01.5-.5h11a.5.5 0 010 1h-11a.5.5 0 01-.5-.5z" />
          </svg>
        </span>
        <span className="dso-folder-name">All Chats</span>
        <span className="dso-folder-count" aria-label={`${allChatsCount} chats`}>
          {allChatsCount}
        </span>
      </button>

      {/* Recursive folder tree */}
      <FolderTreeInner
        folders={state.folders}
        parentId={null}
        depth={1}
      />

      {/* New Folder button */}
      <button
        className="dso-new-folder-btn"
        onClick={handleNewFolder}
        aria-label="Create new folder"
      >
        <svg viewBox="0 0 16 16" fill="currentColor">
          <path d="M8 4a.5.5 0 01.5.5v3h3a.5.5 0 010 1h-3v3a.5.5 0 01-1 0v-3h-3a.5.5 0 010-1h3v-3A.5.5 0 018 4z" />
        </svg>
        New Folder
      </button>
    </div>
  );
}
