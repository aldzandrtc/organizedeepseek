// SidebarOrganizer.tsx - In-flow "Folders" section mounted in DeepSeek's left
// sidebar. Header + collapse toggle + search + folder tree. Also owns the
// right-click context menu on native chat rows (Move to folder / Delete) and
// pushes the active folder/search state into the native-list filter.

import { useEffect, useState, useCallback, useMemo } from 'preact/hooks';
import { useStore } from '../store';
import { SearchBar } from './SearchBar';
import { FolderTree } from './FolderTree';
import { FolderContents } from './FolderContents';
import { ContextMenu, type ContextMenuItem } from './ContextMenu';
import { getChatFolders, saveChatFolders, withStorageLock } from '../../shared/storage';
import { findUselessFolderId, fileChatsAsUseless } from '../../shared/useless';
import { setFilterState, clearNativeFilter } from '../../content/native-list-filter';

interface NativeChatMenu {
  chatId: string;
  x: number;
  y: number;
}

export function SidebarOrganizer() {
  const { state, dispatch } = useStore();
  const [collapsed, setCollapsed] = useState(false);
  const [menu, setMenu] = useState<NativeChatMenu | null>(null);

  const uselessFolderId = findUselessFolderId(state.folders);

  // Push the active folder/search state into the native-list filter whenever
  // any of the inputs change.
  useEffect(() => {
    setFilterState({
      selectedFolderId: state.selectedFolderId,
      searchQuery: state.searchQuery,
      chatFolders: state.chatFolders,
      chatSnapshots: state.chatSnapshots,
      uselessFolderId,
    });
    return () => {
      // On unmount, stop filtering so the native list is fully restored.
      clearNativeFilter();
      setFilterState(null);
    };
  }, [
    state.selectedFolderId,
    state.searchQuery,
    state.chatFolders,
    state.chatSnapshots,
    uselessFolderId,
  ]);

  // Listen for right-click events dispatched by the dom-watcher on native rows.
  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent<NativeChatMenu>).detail;
      if (!detail) return;
      setMenu({ chatId: detail.chatId, x: detail.x, y: detail.y });
    };
    document.addEventListener('ds-org:native-chat-context', handler);
    return () => document.removeEventListener('ds-org:native-chat-context', handler);
  }, []);

  const moveChatToFolder = useCallback(
    async (chatId: string, folderId: string | null) => {
      if (!state.accountId) return;
      const accountId = state.accountId;
      try {
        // Locked: this is a read-modify-write, and a review auto-filing in the
        // background is exactly the kind of thing that lands between the two.
        const chatFolders = await withStorageLock(async () => {
          const mapping = await getChatFolders(accountId);
          mapping[chatId] = folderId;
          await saveChatFolders(accountId, mapping);
          return mapping;
        });
        dispatch({ type: 'SET_CHAT_FOLDERS', chatFolders: { ...chatFolders } });
      } catch (err) {
        console.error('[DSO] Failed to move chat to folder:', err);
      }
    },
    [state.accountId, dispatch],
  );

  // The organizer never deletes anything from DeepSeek. Hiding a chat means
  // filing it into the "useless" folder, which drops it out of All Chats while
  // leaving the conversation itself untouched.
  const hideChat = useCallback(
    async (chatId: string) => {
      if (!state.accountId) return;
      try {
        const { folders, chatFolders } = await fileChatsAsUseless(state.accountId, [
          chatId,
        ]);
        if (folders && chatFolders) {
          dispatch({ type: 'SET_FOLDERS', folders });
          dispatch({ type: 'SET_CHAT_FOLDERS', chatFolders: { ...chatFolders } });
        }
      } catch (err) {
        console.error('[DSO] Failed to file chat as useless:', err);
      }
    },
    [state.accountId, dispatch],
  );

  // Build the native-row context menu items (Move to folder submenu + Delete).
  const menuItems: ContextMenuItem[] = menu
    ? [
        {
          label: 'Move to folder',
          action: () => {},
          submenu: [
            // null = unfiled, which means "shows up under All Chats".
            {
              label: 'Remove from folder',
              action: () => moveChatToFolder(menu.chatId, null),
            },
            ...state.folders.map((f) => ({
              label: f.name,
              action: () => moveChatToFolder(menu.chatId, f.id),
            })),
          ],
        },
        { separator: true, action: () => {} },
        {
          label: 'Move to useless',
          action: () => hideChat(menu.chatId),
        },
      ]
    : [];

  const query = state.searchQuery.trim().toLowerCase();

  // Search resolves against the captured snapshots rather than the rendered
  // rows. DeepSeek only keeps ~100 chats in the DOM, so a DOM-based search can
  // only ever match very recent chats; chatSnapshots holds everything the
  // interceptor + full-sync backfill have seen. Search spans all folders;
  // scoping it to the selected folder is what a folder click is for.
  const searchResults = useMemo(() => {
    if (!query) return [];
    return Object.values(state.chatSnapshots)
      .filter((chat) => (chat.title ?? '').toLowerCase().includes(query))
      .sort((a, b) => {
        const ta = a.lastActivity ? Date.parse(a.lastActivity) : 0;
        const tb = b.lastActivity ? Date.parse(b.lastActivity) : 0;
        return tb - ta; // most recent first; unknown dates sort last
      });
  }, [query, state.chatSnapshots]);

  return (
    <div className="dso-sidebar" role="complementary" aria-label="Chat folders">
      <div className="dso-sidebar-header">
        <button
          className="dso-sidebar-collapse"
          onClick={() => setCollapsed((c) => !c)}
          aria-expanded={!collapsed}
          aria-label={collapsed ? 'Expand folders' : 'Collapse folders'}
          title={collapsed ? 'Expand folders' : 'Collapse folders'}
        >
          <svg viewBox="0 0 16 16" fill="currentColor" className={collapsed ? '' : 'dso-sidebar-chevron--expanded'}>
            <path
              fillRule="evenodd"
              d="M4.646 1.646a.5.5 0 01.708 0l6 6a.5.5 0 010 .708l-6 6a.5.5 0 01-.708-.708L10.293 8 4.646 2.354a.5.5 0 010-.708z"
            />
          </svg>
        </button>
        <span className="dso-sidebar-title">Folders</span>
      </div>

      {!collapsed && (
        // Searching or standing in a folder means the organizer's own list has
        // replaced DeepSeek's rows, so it should get the sidebar's full height
        // rather than scroll inside a capped box of its own.
        <div
          className={`dso-sidebar-body${
            query || state.selectedFolderId !== null
              ? ' dso-sidebar-body--takeover'
              : ''
          }`}
        >
          <SearchBar />
          {query ? (
            searchResults.length === 0 ? (
              <div className="dso-empty">
                <div className="dso-empty-text">No chats match “{state.searchQuery.trim()}”</div>
              </div>
            ) : (
              <>
                <div className="dso-result-count">
                  {searchResults.length} {searchResults.length === 1 ? 'result' : 'results'}
                </div>
                <div className="dso-search-results" role="list">
                  {searchResults.map((chat) => {
                    // Search spans the useless folder too: a wrongly-filed chat
                    // still has to be findable by name, so mark those hits
                    // instead of hiding them.
                    const filedUseless =
                      uselessFolderId !== null &&
                      state.chatFolders[chat.id] === uselessFolderId;
                    return (
                      <a
                        key={chat.id}
                        className={`dso-result${filedUseless ? ' dso-result--useless' : ''}`}
                        role="listitem"
                        href={chat.url}
                        title={filedUseless ? `${chat.title} — filed as useless` : chat.title}
                      >
                        <span className="dso-result-title">{chat.title || 'Untitled'}</span>
                        {filedUseless && (
                          <span className="dso-result-badge">useless</span>
                        )}
                      </a>
                    );
                  })}
                </div>
              </>
            )
          ) : (
            <>
              <FolderTree />
              {/* A folder's real contents, not just the rows DeepSeek happens
                  to have rendered. This is where chats are taken back out. */}
              <FolderContents />
            </>
          )}
        </div>
      )}

      {menu && (
        <ContextMenu
          items={menuItems}
          position={{ x: menu.x, y: menu.y }}
          onClose={() => setMenu(null)}
        />
      )}

      {/* No confirmation needed any more: filing a chat as useless is fully
          reversible, so the destructive-action dialog went with deletion. */}
    </div>
  );
}
