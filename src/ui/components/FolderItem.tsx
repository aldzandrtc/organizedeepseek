// FolderItem.tsx - Single folder node in the tree

import { useState, useCallback, useRef } from 'preact/hooks';
import { useStore } from '../store';
import type { Folder } from '../../shared/types';
import { ContextMenu } from './ContextMenu';
import { ConfirmDialog } from './ConfirmDialog';
import { PurgeDialog } from './PurgeDialog';
import {
  getFolders,
  saveFolders,
  getChatFolders,
  saveChatFolders,
  withStorageLock,
} from '../../shared/storage';
import { isUselessFolder } from '../../shared/useless';
import { nanoid, isoNow } from '../../shared/utils';

interface FolderItemProps {
  folder: Folder;
  depth: number;
  chatCount: number;
  isSelected: boolean;
  isExpanded: boolean;
  hasChildren: boolean;
  onDrop?: (folderId: string) => void;
}

export function FolderItem({
  folder,
  depth,
  chatCount,
  isSelected,
  isExpanded,
  hasChildren,
  onDrop,
}: FolderItemProps) {
  const { state, dispatch } = useStore();
  const [showContext, setShowContext] = useState(false);
  const [contextPos, setContextPos] = useState({ x: 0, y: 0 });
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [showPurge, setShowPurge] = useState(false);
  const [isRenaming, setIsRenaming] = useState(false);
  const [renameValue, setRenameValue] = useState(folder.name);
  const [isDropTarget, setIsDropTarget] = useState(false);
  const renameInputRef = useRef<HTMLInputElement>(null);
  const dragCounter = useRef(0);

  // The AI-managed "useless" bucket is structural: renaming or deleting it
  // would orphan everything filed there and the next review would just make a
  // second one. Chats can still be dragged in and out of it freely.
  const isProtected = isUselessFolder(folder);

  const handleClick = useCallback(() => {
    dispatch({ type: 'SELECT_FOLDER', folderId: folder.id });
  }, [dispatch, folder.id]);

  const handleExpand = useCallback(
    (e: MouseEvent) => {
      e.stopPropagation();
      dispatch({ type: 'TOGGLE_FOLDER_EXPAND', folderId: folder.id });
    },
    [dispatch, folder.id]
  );

  const handleContextMenu = useCallback(
    (e: MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
      // The useless folder can't be renamed, nested or deleted, but it has one
      // action of its own - emptying it by confidence - so it gets a menu too.
      setContextPos({ x: e.clientX, y: e.clientY });
      setShowContext(true);
    },
    []
  );

  const handleRename = useCallback(() => {
    setShowContext(false);
    setRenameValue(folder.name);
    setIsRenaming(true);
    setTimeout(() => {
      renameInputRef.current?.focus();
      renameInputRef.current?.select();
    }, 50);
  }, [folder.name]);

  const handleRenameSubmit = useCallback(async () => {
    const trimmed = renameValue.trim();
    if (!trimmed || trimmed === folder.name || !state.accountId) {
      setIsRenaming(false);
      return;
    }
    const accountId = state.accountId;
    try {
      const updated = await withStorageLock(async () => {
        const folders = await getFolders(accountId);
        const next = folders.map(f =>
          f.id === folder.id ? { ...f, name: trimmed } : f
        );
        await saveFolders(accountId, next);
        return next;
      });
      dispatch({ type: 'SET_FOLDERS', folders: updated });
    } catch (err) {
      console.error('[DSO] Failed to rename folder:', err);
    }
    setIsRenaming(false);
  }, [renameValue, folder, state.accountId, dispatch]);

  const handleRenameKeyDown = useCallback(
    (e: KeyboardEvent) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        handleRenameSubmit();
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setIsRenaming(false);
      }
    },
    [handleRenameSubmit]
  );

  const handleDeleteConfirm = useCallback(async () => {
    setShowDeleteConfirm(false);
    if (!state.accountId) return;
    const accountId = state.accountId;
    try {
      const { removed, chatFolders } = await withStorageLock(async () => {
        const folders = await getFolders(accountId);
        const next = folders.filter(f => f.id !== folder.id);
        await saveFolders(accountId, next);

        // Unfile this folder's chats so they resurface under All Chats
        const mapping = await getChatFolders(accountId);
        for (const [chatId, folderId] of Object.entries(mapping)) {
          if (folderId === folder.id) {
            mapping[chatId] = null;
          }
        }
        await saveChatFolders(accountId, mapping);
        return { removed: next, chatFolders: mapping };
      });

      dispatch({ type: 'SET_FOLDERS', folders: removed });
      dispatch({ type: 'SET_CHAT_FOLDERS', chatFolders });

      // If the deleted folder was selected, fall back to All Chats
      if (state.selectedFolderId === folder.id) {
        dispatch({ type: 'SELECT_FOLDER', folderId: null });
      }
    } catch (err) {
      console.error('[DSO] Failed to delete folder:', err);
    }
  }, [state.accountId, state.selectedFolderId, folder.id, dispatch]);

  const handleAddSubfolder = useCallback(async () => {
    setShowContext(false);
    if (!state.accountId) return;
    const accountId = state.accountId;
    try {
      const updated = await withStorageLock(async () => {
        const folders = await getFolders(accountId);
        const newFolder: Folder = {
          id: nanoid(),
          name: 'New Folder',
          parentId: folder.id,
          createdAt: isoNow(),
          sortOrder: folders.filter(f => f.parentId === folder.id).length,
        };
        const next = [...folders, newFolder];
        await saveFolders(accountId, next);
        return next;
      });
      dispatch({ type: 'SET_FOLDERS', folders: updated });
      dispatch({ type: 'TOGGLE_FOLDER_EXPAND', folderId: folder.id });
    } catch (err) {
      console.error('[DSO] Failed to add subfolder:', err);
    }
  }, [state.accountId, folder.id, dispatch]);

  const contextItems = isProtected
    ? [
        {
          label: 'Erase by confidence…',
          action: () => {
            setShowContext(false);
            setShowPurge(true);
          },
          danger: true,
        },
      ]
    : [
        { label: 'Rename', action: handleRename },
        {
          label: 'Add Subfolder',
          action: handleAddSubfolder,
        },
        { separator: true, action: () => {} },
        {
          label: 'Delete',
          action: () => {
            setShowContext(false);
            setShowDeleteConfirm(true);
          },
          danger: true,
        },
      ];

  // Drag-and-drop handlers
  const handleDragOver = useCallback(
    (e: DragEvent) => {
      e.preventDefault();
      e.dataTransfer!.dropEffect = 'move';
      setIsDropTarget(true);
    },
    []
  );

  const handleDragEnter = useCallback((e: DragEvent) => {
    e.preventDefault();
    dragCounter.current++;
    if (dragCounter.current === 1) {
      setIsDropTarget(true);
    }
  }, []);

  const handleDragLeave = useCallback((e: DragEvent) => {
    e.preventDefault();
    dragCounter.current--;
    if (dragCounter.current === 0) {
      setIsDropTarget(false);
    }
  }, []);

  const handleDrop = useCallback(
    (e: DragEvent) => {
      e.preventDefault();
      dragCounter.current = 0;
      setIsDropTarget(false);
      const chatId = e.dataTransfer?.getData('text/dso-chat-id');
      if (chatId && onDrop) {
        onDrop(folder.id);
      }
    },
    [folder.id, onDrop]
  );

  const childrenToRender = (
    <span className="dso-folder-chevron" aria-hidden="true">
      <svg viewBox="0 0 16 16" fill="currentColor">
        <path
          fillRule="evenodd"
          d="M6.776 1.553a.5.5 0 01.671.223l3 6a.5.5 0 010 .448l-3 6a.5.5 0 11-.894-.448L9.44 8 6.553 2.224a.5.5 0 01.223-.671z"
        />
      </svg>
    </span>
  );

  return (
    <>
      <button
        className={[
          'dso-folder-item',
          isSelected ? 'dso-folder-item--selected' : '',
          isDropTarget ? 'dso-folder-item--drop-target' : '',
        ]
          .filter(Boolean)
          .join(' ')}
        onClick={handleClick}
        onContextMenu={handleContextMenu}
        onDragOver={handleDragOver}
        onDragEnter={handleDragEnter}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        role="treeitem"
        aria-selected={isSelected}
        aria-expanded={isExpanded}
        aria-level={depth + 1}
        title={
          isProtected
            ? 'Chats the AI filed away. Right-click to erase them by confidence.'
            : undefined
        }
        style={{ paddingLeft: `${12 + depth * 16}px` }}
      >
        {/* Expand chevron */}
        {hasChildren ? (
          <span
            className={`dso-folder-chevron ${isExpanded ? 'dso-folder-chevron--expanded' : ''}`}
            onClick={handleExpand}
            role="button"
            tabIndex={-1}
            aria-hidden="true"
          >
            <svg viewBox="0 0 16 16" fill="currentColor">
              <path
                fillRule="evenodd"
                d="M4.646 1.646a.5.5 0 01.708 0l6 6a.5.5 0 010 .708l-6 6a.5.5 0 01-.708-.708L10.293 8 4.646 2.354a.5.5 0 010-.708z"
              />
            </svg>
          </span>
        ) : (
          <span className="dso-folder-chevron dso-folder-chevron--placeholder" aria-hidden="true" />
        )}

        {/* Folder icon: an archive box for the AI's useless bucket, so it
            reads as a holding pen rather than another topic folder. */}
        <span className="dso-folder-icon" aria-hidden="true">
          {isProtected ? (
            <svg viewBox="0 0 16 16" fill="currentColor">
              <path d="M1 2.5A1.5 1.5 0 012.5 1h11A1.5 1.5 0 0115 2.5v1A1.5 1.5 0 0113.5 5h-11A1.5 1.5 0 011 3.5v-1zM2 6h12v7.5a1.5 1.5 0 01-1.5 1.5h-9A1.5 1.5 0 012 13.5V6zm4 2a.5.5 0 000 1h4a.5.5 0 000-1H6z" />
            </svg>
          ) : (
            <svg viewBox="0 0 16 16" fill="currentColor">
              <path d="M.54 3.87l.5 9.83A1.5 1.5 0 002.54 15h10.92a1.5 1.5 0 001.5-1.3l.5-9.83a1.5 1.5 0 00-1.5-1.7h-4.59a1.5 1.5 0 01-1.06-.44L5.31 1.44A1.5 1.5 0 004.25 1H2.04A1.5 1.5 0 00.54 2.5v1.37z" />
            </svg>
          )}
        </span>

        {/* Name (inline rename or display) */}
        {isRenaming ? (
          <input
            ref={renameInputRef}
            className="dso-folder-rename-input"
            value={renameValue}
            onInput={(e) => setRenameValue((e.target as HTMLInputElement).value)}
            onKeyDown={handleRenameKeyDown}
            onBlur={handleRenameSubmit}
            onClick={(e) => e.stopPropagation()}
            aria-label="Folder name"
          />
        ) : (
          <span className="dso-folder-name">{folder.name}</span>
        )}

        {/* Chat count badge */}
        <span className="dso-folder-count" aria-label={`${chatCount} chats`}>
          {chatCount}
        </span>
      </button>

      {/* Context menu */}
      {showContext && (
        <ContextMenu
          items={contextItems as any}
          position={contextPos}
          onClose={() => setShowContext(false)}
        />
      )}

      {/* Erase-by-confidence (useless folder only) */}
      {showPurge && <PurgeDialog onClose={() => setShowPurge(false)} />}

      {/* Delete confirmation */}
      {showDeleteConfirm && (
        <ConfirmDialog
          title="Delete Folder"
          message={`Delete "${folder.name}"? Chats in this folder will be unfiled and reappear under All Chats. ${hasChildren ? 'Subfolders will also be removed.' : ''}`}
          confirmLabel="Delete"
          cancelLabel="Cancel"
          danger
          onConfirm={handleDeleteConfirm}
          onCancel={() => setShowDeleteConfirm(false)}
        />
      )}
    </>
  );
}
