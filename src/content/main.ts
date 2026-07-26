/**
 * main.ts - ISOLATED world entry point (document_idle)
 *
 * This is the content script bootstrap.  It orchestrates:
 *   1. Draining the timing-gap buffer from the MAIN-world interceptor
 *   2. Receiving real-time CHAT_LIST events via window.postMessage
 *   3. Waiting for the chat page to be ready (filters login pages)
 *   4. Injecting the shadow-DOM sidebar section
 *   5. Mounting the Preact application
 *   6. Fetching chat message content for AI review (cross-world handshake)
 *
 * WARNING: This script runs in the ISOLATED world and uses chrome.* APIs
 *          as well as direct page DOM access.  The network interceptor
 *          (src/content-main/network-interceptor.ts) runs in the MAIN world
 *          and does NOT have chrome.* access.
 */

import { h, render } from 'preact';

import type {
  ChatSnapshot,
  DeepSeekChatSession,
  InterceptedEvent,
} from '../shared/types';
import { INTERCEPTOR_SOURCE, MSG } from '../shared/constants';
import { sleep, isoNow } from '../shared/utils';
import { getChatSnapshots, saveChatSnapshots } from '../shared/storage';
import {
  injectSidebar,
  getSidebarContainer,
  watchForSidebarReinject,
  watchTheme,
} from './sidebar-inject';
import { probePageTheme } from './page-theme';
import { startChatDeleteListener } from './chat-delete';
import { startDomWatcher, scanChatListNow } from './dom-watcher';
import type { DomWatcherCallback } from './dom-watcher';
import { querySelectorFirst, runHealthCheck } from './selector-config';
import App from '../ui/app';

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const ORIGIN_LOCK = 'https://chat.deepseek.com';
const LOG_PREFIX = '[DS Org]';
const PAGE_READY_TIMEOUT = 20_000; // ms
const POLL_INTERVAL = 800;         // ms between page-ready checks

// ---------------------------------------------------------------------------
// Module-level state
// ---------------------------------------------------------------------------

let currentAccountId: string | null = null;
let sidebarShadow: ShadowRoot | null = null;
let isActivated = false;

// Serialised promise chain for snapshot updates (prevents concurrent writes)
let snapshotQueue: Promise<void> = Promise.resolve();

// Dedup set so the same batch is not processed twice (buffer vs. postMessage)
const seenPayloadKeys = new Set<string>();

// ---------------------------------------------------------------------------
// Account ID extraction
// ---------------------------------------------------------------------------

/**
 * Extract a stable account identifier from the page.
 *
 * Mirrors the logic in the Preact App component so that both layers use the
 * same key for chrome.storage.local namespacing.
 *
 * Priority:
 *   1. `window.__NEXT_DATA__` (populated by Next.js if DeepSeek uses it)
 *   2. Hash of `window.location.origin`
 */
function extractAccountId(): string {
  try {
    const nextData = (window as unknown as Record<string, unknown>)
      .__NEXT_DATA__ as Record<string, unknown> | undefined;
    if (nextData && typeof nextData === 'object') {
      const props = (nextData as Record<string, unknown>)
        .props as Record<string, unknown> | undefined;
      if (props && typeof props === 'object') {
        const pageProps = (props as Record<string, unknown>)
          .pageProps as Record<string, unknown> | undefined;
        if (pageProps && typeof pageProps === 'object') {
          const user = (pageProps as Record<string, unknown>)
            .user as Record<string, unknown> | undefined;
          if (user && typeof user === 'object') {
            const id = (user as Record<string, unknown>).id;
            if (typeof id === 'string') {
              return id;
            }
          }
        }
      }
    }
  } catch {
    // __NEXT_DATA__ not present or malformed - fall through
  }

  // Fall back to a deterministic hash of the origin
  try {
    const hash = btoa(window.location.origin)
      .replace(/[^a-zA-Z0-9]/g, '')
      .slice(0, 16);
    return hash;
  } catch {
    return 'default';
  }
}

// ---------------------------------------------------------------------------
// Payload dedup helper
// ---------------------------------------------------------------------------

/**
 * Build a stable key from a CHAT_LIST payload's chat session IDs.
 * Returns an empty string for non-payload or empty lists.
 */
function buildPayloadKey(payload: unknown): string {
  if (!payload || typeof payload !== 'object') return '';
  const p = payload as Record<string, unknown>;
  const sessions = p.chat_sessions;
  if (!Array.isArray(sessions)) return '';
  const ids: string[] = [];
  for (const s of sessions) {
    if (s && typeof s === 'object' && (s as Record<string, unknown>).id) {
      ids.push((s as Record<string, unknown>).id as string);
    }
  }
  if (ids.length === 0) return '';
  ids.sort();
  return ids.join(',');
}

// ---------------------------------------------------------------------------
// Intercepted event processing
// ---------------------------------------------------------------------------

/**
 * Decode a DeepSeek API chat session into our internal ChatSnapshot shape.
 */
function toChatSnapshot(
  session: DeepSeekChatSession,
  accountId: string,
  now: string,
): ChatSnapshot {
  return {
    id: session.id,
    accountId,
    title: session.title || 'Untitled',
    lastActivity:
      session.updated_at != null
        ? new Date(session.updated_at * 1000).toISOString()
        : null,
    url: `/a/chat/s/${session.id}`,
    capturedAt: now,
  };
}

/**
 * Merge intercepted chat sessions into local storage.
 * Uses a serialised promise chain to prevent concurrent-write races.
 */
function enqueueSnapshotUpdate(sessions: DeepSeekChatSession[]): void {
  snapshotQueue = snapshotQueue
    .then(async () => {
      if (!currentAccountId) return;

      const existing = await getChatSnapshots(currentAccountId);
      const now = isoNow();
      let changed = false;

      for (const session of sessions) {
        if (!session.id) continue;
        const current = existing[session.id];
        const snapshot = toChatSnapshot(session, currentAccountId, now);

        // Only write when data actually changed
        if (
          !current ||
          current.title !== snapshot.title ||
          current.lastActivity !== snapshot.lastActivity
        ) {
          existing[session.id] = snapshot;
          changed = true;
        }
      }

      if (changed) {
        await saveChatSnapshots(currentAccountId, existing);
      }
    })
    .catch((err: unknown) => {
      console.error(`${LOG_PREFIX} Snapshot update failed:`, err);
    });
}

/**
 * Handle a single intercepted event from the MAIN world.
 */
function handleInterceptedEvent(event: InterceptedEvent): void {
  if (event.source !== INTERCEPTOR_SOURCE) return;

  switch (event.type) {
    case 'CHAT_LIST': {
      const payload = event.payload as Record<string, unknown> | undefined;
      const sessions = (
        payload && typeof payload === 'object'
          ? (payload as Record<string, unknown>).chat_sessions
          : []
      ) as DeepSeekChatSession[];
      if (!Array.isArray(sessions) || sessions.length === 0) break;
      enqueueSnapshotUpdate(sessions);
      break;
    }

    case 'API_RESPONSE':
    case 'WS_MESSAGE':
      // Reserved for future use (group info, model updates, etc.)
      break;

    default:
      break;
  }
}

// ---------------------------------------------------------------------------
// PostMessage listener
// ---------------------------------------------------------------------------

function startPostMessageListener(): void {
  window.addEventListener('message', (event: MessageEvent) => {
    // Origin-lock and self-target check
    if (event.origin !== ORIGIN_LOCK) return;
    if (event.source !== window) return;

    const data = event.data as Partial<InterceptedEvent>;
    if (!data || data.source !== INTERCEPTOR_SOURCE) return;

    // Deduplicate against already-buffered payloads
    if (data.type === 'CHAT_LIST') {
      const key = buildPayloadKey(data.payload);
      if (key && seenPayloadKeys.has(key)) return;
      if (key) seenPayloadKeys.add(key);
    }

    handleInterceptedEvent(data as InterceptedEvent);
  });
}

/**
 * Drain the timing-gap buffer that the MAIN world accumulated before
 * the ISOLATED world script loaded.
 */
function drainBuffer(): void {
  const buf = (window as unknown as Record<string, unknown>).__DS_ORG_BUFFER__;
  if (!Array.isArray(buf)) return;

  const events = buf as InterceptedEvent[];
  for (const event of events) {
    if (event.source !== INTERCEPTOR_SOURCE) continue;

    // Register the payload in the dedup set so the postMessage listener
    // won't reprocess it.
    if (event.type === 'CHAT_LIST') {
      const key = buildPayloadKey(event.payload);
      if (key) seenPayloadKeys.add(key);
    }

    handleInterceptedEvent(event);
  }

  // Clear the buffer to reclaim memory
  (window as unknown as Record<string, unknown>).__DS_ORG_BUFFER__ = [];
}

// ---------------------------------------------------------------------------
// Content enrichment
//
// AI review reads both the title and the opening exchange of each chat. The
// bodies live behind /api/v0/chat/history_messages, which needs the bearer
// token from localStorage, so the fetch happens in the MAIN world and comes
// back over the same request/response handshake deletion uses.
// ---------------------------------------------------------------------------

interface ChatExcerpt {
  chatId: string;
  messageCount: number;
  totalChars: number;
  excerpt: string;
}

// Generous: enriching a few hundred chats at 4-wide with a 150ms gap takes a
// while, and the caller (a review) is already an explicitly slow operation.
const EXCERPT_TIMEOUT = 180_000;
/** Re-fetch content older than this rather than trusting a stale excerpt. */
const EXCERPT_TTL_MS = 7 * 24 * 60 * 60 * 1000;

let excerptRequestSeq = 0;
const pendingExcerpts = new Map<string, (rows: ChatExcerpt[]) => void>();

function startExcerptResultListener(): void {
  window.addEventListener('message', (event: MessageEvent) => {
    if (event.origin !== ORIGIN_LOCK) return;
    if (event.source !== window) return;

    const data = event.data as Record<string, unknown> | undefined;
    if (!data || data.source !== INTERCEPTOR_SOURCE) return;
    if (data.type !== 'CHAT_EXCERPTS') return;

    const requestId = data.requestId;
    if (typeof requestId !== 'string') return;

    const resolve = pendingExcerpts.get(requestId);
    if (!resolve) return;
    pendingExcerpts.delete(requestId);
    resolve(Array.isArray(data.excerpts) ? (data.excerpts as ChatExcerpt[]) : []);
  });
}

function requestExcerpts(chatIds: string[]): Promise<ChatExcerpt[]> {
  return new Promise((resolve) => {
    const requestId = `exc-${Date.now()}-${++excerptRequestSeq}`;

    const timer = setTimeout(() => {
      if (pendingExcerpts.delete(requestId)) {
        console.error(
          `${LOG_PREFIX} Excerpt fetch timed out — MAIN world may not have loaded.`,
        );
        resolve([]);
      }
    }, EXCERPT_TIMEOUT);

    pendingExcerpts.set(requestId, (rows) => {
      clearTimeout(timer);
      resolve(rows);
    });

    window.postMessage(
      { source: 'ds-org-iso', type: 'FETCH_EXCERPTS', chatIds, requestId },
      ORIGIN_LOCK,
    );
  });
}

/**
 * Fill in message content for the given chats and persist it onto their
 * snapshots. Chats whose content was fetched recently are skipped, so running
 * a review twice doesn't refetch everything. Returns how many were enriched.
 */
export async function enrichChatContent(chatIds: string[]): Promise<number> {
  if (!currentAccountId || chatIds.length === 0) return 0;

  const snapshots = await getChatSnapshots(currentAccountId);
  const cutoff = Date.now() - EXCERPT_TTL_MS;

  const stale = chatIds.filter((id) => {
    const snap = snapshots[id];
    if (!snap) return false; // unknown chat - nothing to attach content to
    if (!snap.contentFetchedAt) return true;
    return Date.parse(snap.contentFetchedAt) < cutoff;
  });

  if (stale.length === 0) return 0;

  console.log(`${LOG_PREFIX} Fetching message content for ${stale.length} chats…`);
  const rows = await requestExcerpts(stale);
  if (rows.length === 0) return 0;

  const now = isoNow();
  // Re-read: the fetch above can take minutes, during which the interceptor
  // may have written new snapshots. Merging into a stale copy would drop them.
  const latest = await getChatSnapshots(currentAccountId);
  for (const row of rows) {
    const snap = latest[row.chatId];
    if (!snap) continue;
    latest[row.chatId] = {
      ...snap,
      messageCount: row.messageCount,
      totalChars: row.totalChars,
      excerpt: row.excerpt,
      contentFetchedAt: now,
    };
  }
  await saveChatSnapshots(currentAccountId, latest);
  console.log(`${LOG_PREFIX} Message content stored for ${rows.length} chats`);
  return rows.length;
}

// ---------------------------------------------------------------------------
// Service-worker message handling
// ---------------------------------------------------------------------------

function startServiceWorkerMessageListener(): void {
  chrome.runtime.onMessage.addListener(
    (
      message: unknown,
      _sender: chrome.runtime.MessageSender,
      sendResponse: (response?: unknown) => void,
    ) => {
      if (!message || typeof message !== 'object') return;
      const msg = message as Record<string, unknown>;
      if (!msg.type || typeof msg.type !== 'string') return;

      switch (msg.type) {
        case 'REQUEST_CONTENT_ENRICH': {
          // The SW is about to run an AI review and needs message bodies. Only
          // this world can fetch them (bearer token lives in page localStorage),
          // so the SW waits on our reply before analysing.
          const ids = Array.isArray(msg.chatIds)
            ? (msg.chatIds as unknown[]).filter(
                (v): v is string => typeof v === 'string',
              )
            : [];
          enrichChatContent(ids)
            .then((count) => sendResponse({ ok: true, enriched: count }))
            .catch((err) => {
              console.error(`${LOG_PREFIX} REQUEST_CONTENT_ENRICH error:`, err);
              sendResponse({ ok: false, enriched: 0 });
            });
          return true; // async response
        }

        default:
          break;
      }
    },
  );
}

// ---------------------------------------------------------------------------
// Page readiness
// ---------------------------------------------------------------------------

/**
 * Wait for the chat list to appear in the DOM.
 * Returns the container element or null if the timeout is reached
 * (which indicates a non-chat page, e.g. login).
 */
async function waitForPageReady(): Promise<Element | null> {
  const start = Date.now();

  while (Date.now() - start < PAGE_READY_TIMEOUT) {
    const container = querySelectorFirst('chatListContainer');
    const root = document.querySelector('#root');

    if (container && root) return container;

    await sleep(POLL_INTERVAL);
  }

  // Timeout - assume we're on a non-chat page
  const root = document.querySelector('#root');
  console.warn(
    `${LOG_PREFIX} Chat list container not found within ${PAGE_READY_TIMEOUT}ms.`,
    root
      ? 'App root present but chat list missing — might be a login page.'
      : 'App root missing entirely.',
  );
  return null;
}

// ---------------------------------------------------------------------------
// DOM watcher integration (title-change detection)
// ---------------------------------------------------------------------------

const domChangeHandler: DomWatcherCallback = (changes) => {
  if (!currentAccountId || changes.length === 0) return;

  // Use the same serialised queue to avoid races
  snapshotQueue = snapshotQueue
    .then(async () => {
      if (!currentAccountId) return;
      const snapshots = await getChatSnapshots(currentAccountId);
      const now = isoNow();
      let changed = false;

      for (const { chatId, newTitle } of changes) {
        if (!newTitle) continue;
        const existing = snapshots[chatId];
        if (!existing) {
          // Seed a new snapshot from the rendered sidebar - this is the
          // fallback when the network interceptor doesn't capture a chat
          // (e.g. DeepSeek changed the chat list API). lastActivity is
          // unknown from the DOM, so it stays null and sorts last.
          snapshots[chatId] = {
            id: chatId,
            accountId: currentAccountId,
            title: newTitle,
            lastActivity: null,
            url: `/a/chat/s/${chatId}`,
            capturedAt: now,
          };
          changed = true;
        } else if (existing.title !== newTitle) {
          snapshots[chatId] = {
            ...existing,
            title: newTitle,
            capturedAt: now,
          };
          changed = true;
        }
      }

      if (changed) {
        await saveChatSnapshots(currentAccountId, snapshots);
      }
    })
    .catch((err: unknown) => {
      console.error(`${LOG_PREFIX} Title-update snapshot merge failed:`, err);
    });
};

// Cross-tab synchronisation lives in the Preact app (ui/app.tsx), which
// listens to chrome.storage.onChanged directly. The relay that used to sit
// here dispatched a DOM event nothing subscribed to.

// ---------------------------------------------------------------------------
// Health check
// ---------------------------------------------------------------------------

/**
 * Verify our selectors still match DeepSeek's DOM. Runs unconditionally but
 * logs only what's broken, so the console stays quiet until a DeepSeek deploy
 * actually breaks something - at which point the reason is right there instead
 * of behind a settings toggle.
 */
function checkSelectorHealth(): void {
  try {
    runHealthCheck();
    const theme = probePageTheme();
    if (!theme.ok) {
      console.warn(
        `${LOG_PREFIX} DeepSeek's theme attribute is missing — the Appearance ` +
          `setting can still repaint the organizer, but not the page around it.`,
      );
    }
  } catch (err) {
    console.warn(`${LOG_PREFIX} Health check failed:`, err);
  }
}

// ---------------------------------------------------------------------------
// Full chat sync
// ---------------------------------------------------------------------------

const FULL_SYNC_COOLDOWN = 5 * 60 * 1000; // 5 minutes

/**
 * Trigger a full pagination of all chat pages from the MAIN world, but only
 * if the cooldown has elapsed (or never run before). Results flow through the
 * existing relayEvent → postMessage → enqueueSnapshotUpdate pipeline.
 */
async function triggerFullSync(): Promise<void> {
  if (!currentAccountId) return;

  const syncKey = `_lastFullSync:${currentAccountId}`;

  try {
    const result = await chrome.storage.local.get(syncKey);
    const lastSync: number | undefined = result[syncKey];
    const now = Date.now();

    // Never let the cooldown gate the first real sync: if the snapshot store is
    // empty or holds only what the DOM scan scraped (DeepSeek renders 100 rows),
    // the history is incomplete and search would silently miss older chats.
    const snapshots = await getChatSnapshots(currentAccountId);
    const looksIncomplete = Object.keys(snapshots).length <= 100;

    if (!looksIncomplete && lastSync && now - lastSync < FULL_SYNC_COOLDOWN) {
      console.log(
        `[DS Org] Full sync skipped — last run ${Math.round((now - lastSync) / 60000)}m ago`,
      );
      return;
    }

    // Send a postMessage to the MAIN world to trigger pagination.
    // Functions can't cross the MAIN↔ISOLATED world boundary in Chrome,
    // but postMessage can.  Results flow back through the existing
    // relayEvent → postMessage → handleInterceptedEvent pipeline.
    console.log('[DS Org] Sending FETCH_ALL_CHATS to MAIN world…');
    window.postMessage(
      { source: 'ds-org-iso', type: 'FETCH_ALL_CHATS' },
      ORIGIN_LOCK,
    );

    // The cooldown is recorded by startFullSyncListener when the MAIN world
    // reports completion, not here. Stamping it optimistically would suppress
    // retries for 30 minutes even when the backfill never ran, leaving
    // chatSnapshots stuck with only the most recent chats.
  } catch (err) {
    console.error('[DS Org] Full sync failed:', err);
  }
}

/**
 * Record the full-sync cooldown only once the MAIN world confirms a backfill
 * actually completed, so a failed or never-delivered sync is retried on the
 * next page load instead of being silently suppressed for 30 minutes.
 */
function startFullSyncListener(): void {
  window.addEventListener('message', (event: MessageEvent) => {
    if (event.origin !== ORIGIN_LOCK) return;
    if (event.source !== window) return;

    const data = event.data as Record<string, unknown> | undefined;
    if (!data || data.source !== INTERCEPTOR_SOURCE) return;
    if (data.type !== 'FETCH_ALL_COMPLETE') return;
    if (!currentAccountId) return;

    const total = typeof data.total === 'number' ? data.total : 0;
    console.log(`${LOG_PREFIX} Full sync complete — ${total} chats captured`);

    chrome.storage.local
      .set({ [`_lastFullSync:${currentAccountId}`]: Date.now() })
      .catch((err: unknown) =>
        console.warn(`${LOG_PREFIX} Failed to record full-sync time:`, err),
      );
  });
}

// ---------------------------------------------------------------------------
// Main initialisation
// ---------------------------------------------------------------------------

async function init(): Promise<void> {
  if (isActivated) {
    console.warn(`${LOG_PREFIX} Already activated — skipping init`);
    return;
  }

  // --- Step 1: Set up postMessage listener BEFORE draining the buffer ---
  // The listener catches any in-flight messages; the buffer is drained
  // synchronously so they don't race.
  startPostMessageListener();
  startExcerptResultListener();
  startFullSyncListener();
  startChatDeleteListener();

  // --- Step 2: Drain the timing-gap buffer ---
  drainBuffer();

  // --- Step 3: Wait for the chat page to be ready ---
  // This blocks execution up to PAGE_READY_TIMEOUT ms.  On a login or
  // non-chat page no extension UI is injected.
  const chatContainer = await waitForPageReady();
  if (!chatContainer) {
    console.log(`${LOG_PREFIX} Not on a DeepSeek Chat page — extension inactive`);
    return;
  }

  // --- Step 4: Extract account ID (must match App's logic) ---
  currentAccountId = extractAccountId();

  // --- Step 5: Inject the sidebar section (in-flow, above the native chat list) ---
  sidebarShadow = injectSidebar();
  if (!sidebarShadow) {
    console.error(`${LOG_PREFIX} Failed to inject sidebar — aborting`);
    return;
  }

  // --- Step 6: Start the DOM watcher (title discovery + native-row enhancement) ---
  startDomWatcher(domChangeHandler);

  // Seed the snapshot store immediately from the rendered sidebar, then poll
  // briefly to catch lazy-loaded/virtualised rows. This is the fallback that
  // keeps search populated even if the network interceptor misses.
  scanChatListNow(domChangeHandler);
  let scanTicks = 0;
  const scanInterval = setInterval(() => {
    scanChatListNow(domChangeHandler);
    scanTicks += 1;
    if (scanTicks >= 12) clearInterval(scanInterval); // ~30s at 2.5s
  }, 2500);

  // --- Step 6b: Fetch all chat pages (backfills older chats) ---
  triggerFullSync();

  // --- Step 7: Mount the Preact App into the sidebar section ---
  // The App component is self-contained - it manages its own store, account
  // ID detection, chrome.storage reads, and SW message listeners.
  const sidebarContainer = getSidebarContainer(sidebarShadow);
  if (!sidebarContainer) {
    console.error(`${LOG_PREFIX} Sidebar container not found in shadow root`);
    return;
  }

  render(h(App, {}), sidebarContainer);

  // Keep our palette in step with DeepSeek's light/dark toggle.
  watchTheme();

  // Re-inject on SPA navigation that re-mounts the chat list, then re-mount App.
  watchForSidebarReinject(() => {
    sidebarShadow = injectSidebar();
    if (sidebarShadow) {
      const container = getSidebarContainer(sidebarShadow);
      if (container) render(h(App, {}), container);
    }
  });

  // --- Step 8: Set up service-worker message listener ---
  startServiceWorkerMessageListener();

  // --- Step 9: Verify our selectors still match DeepSeek's DOM ---
  checkSelectorHealth();

  // --- Step 10: Notify the service worker ---
  try {
    chrome.runtime.sendMessage({ type: MSG.CONTENT_SCRIPT_READY });
    console.log(`${LOG_PREFIX} Content script ready`);
  } catch (err) {
    console.warn(`${LOG_PREFIX} Failed to send CONTENT_SCRIPT_READY:`, err);
  }

  isActivated = true;
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

init().catch((err) => {
  console.error(`${LOG_PREFIX} Initialisation failed:`, err);
});
