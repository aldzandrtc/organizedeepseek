/**
 * native-list-filter.ts - ISOLATED world
 *
 * Filters DeepSeek's native chat list (the rendered sidebar rows) by the
 * organizer's current folder selection + search query. This is what makes the
 * "Folders" section behave the way folders do anywhere else: selecting one (or
 * typing a search) hides non-matching native chat rows.
 *
 * State is pushed in from the Preact store via `setFilterState`; the DOM watcher
 * calls `applyNativeFilter()` (no-arg) after every mutation batch so newly
 * rendered virtualised rows respect the active filter.
 */

import type { ChatSnapshot } from '../shared/types';
import { forEachChatAnchor } from './chat-dom';

export interface FilterState {
  /** null = "All Chats" - everything except what the AI filed as useless. */
  selectedFolderId: string | null;
  searchQuery: string;
  chatFolders: Record<string, string | null>;
  chatSnapshots: Record<string, ChatSnapshot>;
  /** Id of the AI-managed "useless" folder, or null before it's created. */
  uselessFolderId: string | null;
}

let latest: FilterState | null = null;

/**
 * Chats erased from DeepSeek during this page's lifetime.
 *
 * Their rows come from DeepSeek's own client-side store, which doesn't know we
 * deleted them behind its back - they stay rendered (and re-render on scroll)
 * until a reload. They also lose their folder mapping when we forget them, so
 * without this they would come back looking like ordinary unfiled chats in
 * "All Chats". Deliberately not persisted: after a reload DeepSeek won't serve
 * them at all.
 */
const erasedIds = new Set<string>();

/** Hide rows for chats that have been deleted from DeepSeek. */
export function markErased(chatIds: string[]): void {
  for (const id of chatIds) erasedIds.add(id);
  applyNativeFilter();
}

/** Store the latest filter state and immediately re-apply it to the native list. */
export function setFilterState(s: FilterState | null): void {
  latest = s;
  applyNativeFilter();
}

/**
 * DeepSeek's date-group containers - the direct parents of the chat anchors
 * ("Pinned", "7 Days", …). Each also holds its own group heading, so hiding
 * the container hides the heading with it and avoids stranded headers.
 */
function getGroupContainers(): HTMLElement[] {
  const groups = new Set<HTMLElement>();
  forEachChatAnchor((anchor) => {
    const parent = anchor.parentElement;
    if (parent) groups.add(parent);
  });
  return Array.from(groups);
}

function setGroupsHidden(hidden: boolean): void {
  for (const group of getGroupContainers()) {
    group.style.display = hidden ? 'none' : '';
  }
}

/** Re-apply the current filter to every native chat anchor. Safe to call often. */
export function applyNativeFilter(): void {
  if (!latest) return;
  const { selectedFolderId, searchQuery, chatFolders, uselessFolderId } = latest;
  const q = searchQuery.trim();

  // DeepSeek only renders ~100 rows at a time (its list is windowed), so
  // hiding non-matching rows can never surface a chat older than the most
  // recent 100: those rows aren't in the DOM. Both a search and a folder
  // selection are answered by the organizer's own list, built from stored
  // data and therefore complete - so DeepSeek's groups are hidden wholesale
  // rather than filtered down to whichever subset happens to be rendered.
  // Our sidebar host is a sibling of these containers, not a child, so it
  // stays visible.
  if (q || selectedFolderId !== null) {
    setGroupsHidden(true);
    return;
  }

  setGroupsHidden(false);

  // Only "All Chats" reaches here. Show everything the AI hasn't filed as
  // useless; the null guard matters, because before the first review there is
  // no useless folder and without it every unfiled chat would match and vanish.
  forEachChatAnchor((anchor, chatId) => {
    const folderId = chatFolders[chatId] ?? null;
    const visible =
      !erasedIds.has(chatId) &&
      (uselessFolderId === null || folderId !== uselessFolderId);

    // display:none keeps the row in the DOM (virtualised scrollers measure
    // rendered children). If scroll breaks at runtime, switch this per-row to
    // a class that also zeroes height - see plan §2 mitigation.
    anchor.style.display = visible ? '' : 'none';
  });

  // Collapse groups left with nothing visible, so picking a folder doesn't
  // leave stranded "Today" / "Yesterday" headings over empty space.
  for (const group of getGroupContainers()) {
    const anchors = group.querySelectorAll<HTMLAnchorElement>(
      'a[href^="/a/chat/s/"]',
    );
    const anyVisible = Array.from(anchors).some(
      (a) => a.style.display !== 'none',
    );
    group.style.display = anyVisible ? '' : 'none';
  }
}

/**
 * Restore the native list to fully visible (e.g. on teardown). Rows for chats
 * erased this session stay hidden - those conversations are gone, and putting
 * their rows back would just offer a link to a 404.
 */
export function clearNativeFilter(): void {
  setGroupsHidden(false);
  forEachChatAnchor((anchor, chatId) => {
    anchor.style.display = erasedIds.has(chatId) ? 'none' : '';
  });
}
