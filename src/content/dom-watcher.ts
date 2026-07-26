/**
 * dom-watcher.ts - ISOLATED world
 *
 * MutationObserver on the chat list container for title-change detection.
 * This is a secondary discovery mechanism - the primary source of chat data
 * is the network interceptor in the MAIN world.
 *
 * Batching is done via requestAnimationFrame to avoid redundant work during
 * rapid DOM mutations (e.g. scrolling in a virtualised list).
 */

import { SELECTORS, querySelectorFirst } from './selector-config';
import { applyNativeFilter } from './native-list-filter';

/**
 * Enhance a native DeepSeek chat anchor so the organizer can interact with it:
 *  - make it draggable onto a folder (FolderItem.onDrop reads the chat id)
 *  - wire right-click → a custom event the SidebarOrganizer listens for to show
 *    a "Move to folder / Delete" context menu.
 * Idempotent via a data attribute.
 */
function enhanceNativeRow(anchor: HTMLAnchorElement, chatId: string): void {
  if (anchor.dataset.dsoEnhanced === '1') return;
  anchor.dataset.dsoEnhanced = '1';
  anchor.setAttribute('draggable', 'true');

  anchor.addEventListener('dragstart', (e: DragEvent) => {
    // FolderTree.handleChatDrop reads this global (mirrors ChatItem's drag).
    (window as unknown as Record<string, unknown>).__dso_draggedChatId = chatId;
    e.dataTransfer?.setData('text/dso-chat-id', chatId);
    if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
  });

  anchor.addEventListener('dragend', () => {
    (window as unknown as Record<string, unknown>).__dso_draggedChatId = undefined;
  });

  anchor.addEventListener('contextmenu', (e: MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    document.dispatchEvent(
      new CustomEvent('ds-org:native-chat-context', {
        detail: { chatId, x: e.clientX, y: e.clientY },
      }),
    );
  });
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface TitleChange {
  chatId: string;
  oldTitle: string;
  newTitle: string;
}

export type DomWatcherCallback = (changes: TitleChange[]) => void;

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

let observer: MutationObserver | null = null;
let callback: DomWatcherCallback | null = null;
let rafId: number | null = null;
let pendingChanges: TitleChange[] = [];

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/**
 * Extract chat session ID from an anchor element's href.
 * Pattern: /a/chat/s/{uuid}
 */
function extractChatId(element: Element): string | null {
  const anchor = element instanceof HTMLAnchorElement
    ? element
    : element.closest('a[href^="/a/chat/s/"]');

  if (!anchor) return null;

  const match = anchor.getAttribute('href')?.match(/\/a\/chat\/s\/([a-f0-9-]+)/i);
  return match ? match[1] : null;
}

/**
 * Extract the title text from a chat row element.
 * Tries the title selectors from SELECTORS.chatTitle, then falls back to
 * textContent of the anchor's second child.
 */
function extractTitle(element: Element): string | null {
  // Try the primary title selector first
  for (const sel of SELECTORS.chatTitle) {
    try {
      const titleEl = element.querySelector(sel);
      if (titleEl?.textContent?.trim()) {
        return titleEl.textContent.trim();
      }
    } catch {
      continue;
    }
  }

  // Structural fallback: grab the anchor's text, minus the first child (focus ring / icon)
  const anchor = element instanceof HTMLAnchorElement
    ? element
    : element.querySelector('a[href^="/a/chat/s/"]');
  if (anchor) {
    // Return the text of all child nodes except the first (usually a decorative element)
    const children = Array.from(anchor.childNodes);
    const textParts = children.slice(1).map(n => n.textContent || '').filter(Boolean);
    const combined = textParts.join(' ').trim();
    if (combined) return combined;
    // Absolute fallback: any text content
    return anchor.textContent?.trim() ?? null;
  }

  return element.textContent?.trim() ?? null;
}

// ---------------------------------------------------------------------------
// Mutation handling
// ---------------------------------------------------------------------------

/** Process a batch of mutations, extracting title changes. */
function handleMutations(mutations: MutationRecord[]): void {
  for (const mutation of mutations) {
    // --- Attribute changes (title update via rename) ---
    if (
      mutation.type === 'attributes' &&
      mutation.target instanceof Element &&
      mutation.attributeName
    ) {
      const el = mutation.target;
      const chatId = extractChatId(el);

      // Only track nodes with a known chat ID that we can observe
      if (chatId) {
        const newTitle = extractTitle(el);
        if (newTitle) {
          // We don't have the old title from the DOM - the caller's callback
          // can compare against the snapshot store.  Report new title only.
          pendingChanges.push({
            chatId,
            oldTitle: '',
            newTitle,
          });
        }
      }
    }

    // --- Child list changes (new items added / items removed) ---
    if (mutation.type === 'childList') {
      for (const added of mutation.addedNodes) {
        if (added instanceof Element) {
          const anchor = added.matches('a[href^="/a/chat/s/"]')
            ? added
            : added.querySelector('a[href^="/a/chat/s/"]');
          if (anchor) {
            const chatId = extractChatId(anchor);
            const title = extractTitle(anchor);
            if (chatId && title) {
              pendingChanges.push({ chatId, oldTitle: '', newTitle: title });
            }
            if (chatId) {
              enhanceNativeRow(anchor as HTMLAnchorElement, chatId);
            }
          }
        }
      }
    }
  }
}

/** Flush pending changes via the callback, scheduled by rAF. */
function flushPendingChanges(): void {
  rafId = null;

  if (pendingChanges.length > 0) {
    // Deduplicate by chatId - keep the latest title per chat
    const deduped = new Map<string, TitleChange>();
    for (const change of pendingChanges) {
      deduped.set(change.chatId, change);
    }

    const changes = Array.from(deduped.values());
    pendingChanges = [];

    if (callback) {
      try {
        callback(changes);
      } catch (err) {
        console.error('[DS Org] dom-watcher callback error:', err);
      }
    }
  }

  // Re-apply the folder/search filter on EVERY batch, not just batches that
  // produced a title change. Scrolling the virtualised list recycles rows
  // whose titles the watcher already knows, so pendingChanges comes back
  // empty - and the freshly rendered rows arrive with no inline display style,
  // i.e. fully visible. Gating this on pendingChanges is what let a folder
  // view fill up with unrelated chats as soon as you scrolled.
  try {
    applyNativeFilter();
  } catch (err) {
    console.error('[DS Org] native filter apply error:', err);
  }
}

/** Schedule a flush on the next frame, coalescing bursts of mutations. */
function scheduleFlush(): void {
  if (rafId) return;
  rafId = requestAnimationFrame(flushPendingChanges);
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * The element containing every date-group container. Derived from the group
 * selector rather than given its own hashed selector, so it survives DeepSeek
 * renaming classes as long as `chatListContainer` still resolves. Falls back to
 * the scroll area, then the app root.
 */
function findChatListRoot(): Element | null {
  const group = querySelectorFirst('chatListContainer');
  if (group?.parentElement) return group.parentElement;
  return (
    querySelectorFirst('scrollArea') ??
    querySelectorFirst('appRoot') ??
    document.body
  );
}

/**
 * Start observing the chat list container for DOM mutations.
 *
 * The callback receives a batch of title changes, deduplicated by chat ID,
 * delivered on the next animation frame after mutations settle.
 *
 * Safe to call multiple times - stops any previous observer first.
 */
export function startDomWatcher(fn: DomWatcherCallback): void {
  // Tear down any existing watcher first
  stopDomWatcher();

  callback = fn;

  // Observe the element holding EVERY date group, not a single group.
  // `chatListContainer` matches one group ("Pinned", "Today", "7 Days", …) and
  // querySelectorFirst returns the first of them, so the old observer covered
  // ~9 of ~200 rows: mutations in every other group went unseen and those rows
  // were never filtered. The groups are siblings, so their shared parent is the
  // real list root.
  const root = findChatListRoot();
  if (!root) {
    console.warn(
      '[DS Org] dom-watcher: chat list root not found — observer not started',
    );
    return;
  }

  observer = new MutationObserver((mutations) => {
    handleMutations(mutations);
    scheduleFlush();
  });

  // `style` is deliberately absent from attributeFilter: applyNativeFilter
  // writes anchor.style.display, and observing it would loop the rAF forever.
  observer.observe(root, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['title', 'aria-label', 'class'],
    characterData: false,
  });

  console.log('[DS Org] dom-watcher: observer started on chat list root');
}

/**
 * Perform an immediate one-off scan of the chat list DOM and feed every
 * discovered chat (id + title) to the callback.
 *
 * This is the fallback that populates the snapshot store from the rendered
 * sidebar when the network interceptor doesn't fire (e.g. DeepSeek changed
 * the chat list API). The MutationObserver only fires on *changes*, so
 * already-rendered chats would otherwise never be seeded. Safe to call
 * repeatedly - deduplication happens downstream by chatId.
 */
export function scanChatListNow(fn: DomWatcherCallback): void {
  const container = querySelectorFirst('chatListContainer') ?? document;
  const anchors = container.querySelectorAll('a[href^="/a/chat/s/"]');

  const deduped = new Map<string, TitleChange>();
  for (const anchor of Array.from(anchors)) {
    const chatId = extractChatId(anchor);
    const title = extractTitle(anchor);
    if (chatId && title) {
      deduped.set(chatId, { chatId, oldTitle: '', newTitle: title });
    }
    if (chatId) {
      enhanceNativeRow(anchor as HTMLAnchorElement, chatId);
    }
  }

  const changes = Array.from(deduped.values());
  if (changes.length === 0) return;

  try {
    fn(changes);
  } catch (err) {
    console.error('[DS Org] dom-watcher scan error:', err);
  }
}

/**
 * Stop the DOM observer and cancel any pending flush.
 */
export function stopDomWatcher(): void {
  if (observer) {
    observer.disconnect();
    observer = null;
  }

  if (rafId !== null) {
    cancelAnimationFrame(rafId);
    rafId = null;
  }

  pendingChanges = [];
  callback = null;

  console.log('[DS Org] dom-watcher: stopped');
}
