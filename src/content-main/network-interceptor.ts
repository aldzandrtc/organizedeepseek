/**
 * network-interceptor.ts - MAIN world script (document_start)
 *
 * Patches window.fetch to intercept DeepSeek Chat API responses.
 * Relays intercepted chat list data to the ISOLATED world (content/main.ts)
 * via window.postMessage with origin locked to https://chat.deepseek.com.
 *
 *
 * WARNING: No chrome.* APIs allowed - this runs in the MAIN world.
 */

import type { DeepSeekFetchPageResponse, DeepSeekChatSession } from '../shared/types';

// ---------------------------------------------------------------------------
// Constants (inlined to keep chrome.* free)
// ---------------------------------------------------------------------------

const INTERCEPTOR_SOURCE = 'deepseek-org-interceptor' as const;
const ORIGIN_LOCK = 'https://chat.deepseek.com';
const FETCH_PAGE_PATTERN = '/api/v0/chat_session/fetch_page';
const HISTORY_API = '/api/v0/chat/history_messages';
const DELETE_API = '/api/v0/chat_session/delete';

// Deletion is irreversible, so it runs one chat at a time with a gap between
// calls: a burst that trips rate limiting mid-way would leave the caller
// unable to say which chats actually went.
const DELETE_GAP_MS = 250;

// Excerpt budget. A whole transcript is too much for review input: a single
// chat here can run 156 messages with replies over 5,000 chars each. We keep
// only the opening exchange, which is what tells an abandoned "hi" apart from
// real work. `thinking_content` is skipped on purpose; it's reasoning noise
// and often longer than the answer itself.
const EXCERPT_MSG_CHARS = 400; // per message
const EXCERPT_TOTAL_CHARS = 700; // per chat
const EXCERPT_CONCURRENCY = 4;
const EXCERPT_GAP_MS = 150;

// ---------------------------------------------------------------------------
// Buffer for timing gap (MAIN starts at document_start before ISOLATED loads)
// ---------------------------------------------------------------------------

interface InterceptorEvent {
  source: typeof INTERCEPTOR_SOURCE;
  type: 'CHAT_LIST' | 'API_RESPONSE' | 'WS_MESSAGE';
  payload: unknown;
}

// Extend window type for our globals
declare global {
  interface Window {
    __DS_ORG_BUFFER__?: InterceptorEvent[];
    __DS_ORG_FETCH_ALL_CHATS__?: null;
  }
}

// Initialise the buffer - the ISOLATED world drains it when it starts.
window.__DS_ORG_BUFFER__ = window.__DS_ORG_BUFFER__ || [];

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Extract the pathname from the first fetch argument (string, Request, or URL). */
function extractUrlFromArg(arg: unknown): string {
  if (typeof arg === 'string') return arg;
  if (arg instanceof Request) return arg.url;
  if (arg instanceof URL) return arg.href;
  if (arg && typeof arg === 'object') {
    const obj = arg as Record<string, unknown>;
    if (typeof obj.url === 'string') return obj.url;
  }
  return '';
}

/**
 * Safely parse response JSON, returning null on failure.
 * Catches invalid JSON and aborted body reads.
 */
async function tryParseJson(response: Response): Promise<unknown | null> {
  try {
    const text = await response.text();
    if (!text) return null;
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/**
 * Read the Bearer token DeepSeek stores in localStorage.userToken (JSON, with
 * the JWT under `.value`).
 *
 * Every chat_session API call needs this. Cookies alone are NOT enough: an
 * unauthenticated request comes back 200 with an *empty* biz_data rather than
 * a 401, so a missing header looks exactly like "you have no chats".
 */
function getBearerToken(): string {
  try {
    const raw = localStorage.getItem('userToken');
    if (!raw) return '';
    try {
      const parsed = JSON.parse(raw);
      return parsed?.value ?? parsed?.token ?? raw;
    } catch {
      return raw; // not JSON - treat the stored value as the token itself
    }
  } catch {
    return ''; // localStorage blocked
  }
}

/** Standard headers for a chat_session API call, including auth when present. */
function apiHeaders(): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const token = getBearerToken();
  if (token) headers['Authorization'] = `Bearer ${token}`;
  return headers;
}

/**
 * Buffer an event for the ISOLATED world, or send via postMessage
 * if the ISOLATED world is already listening.
 */
function relayEvent(event: InterceptorEvent): void {
  // Always buffer
  window.__DS_ORG_BUFFER__!.push(event);

  // Also send immediately via postMessage - the ISOLATED world will deduplicate
  try {
    window.postMessage(event, ORIGIN_LOCK);
  } catch {
    // Silently ignore - origin lock or structuredClone may fail in some contexts
  }
}

// ---------------------------------------------------------------------------
// Fetch interceptor
// ---------------------------------------------------------------------------

const originalFetch = window.fetch;

window.fetch = async function patchedFetch(
  ...args: Parameters<typeof window.fetch>
): Promise<Response> {
  const urlStr = extractUrlFromArg(args[0]);
  const url = (() => {
    try {
      return new URL(urlStr, window.location.origin);
    } catch {
      return null;
    }
  })();

  // Always let the original fetch proceed
  const response: Response = await originalFetch.apply(this, args);

  // Only intercept known API paths
  if (!url) return response;
  const pathname = url.pathname;

  // --- Intercept fetch_page responses ---
  if (pathname.includes(FETCH_PAGE_PATTERN) && response.ok) {
    // Clone so the original consumer still gets the body
    const clone = response.clone();
    const json = await tryParseJson(clone);
    if (json && typeof json === 'object') {
      const parsed = json as DeepSeekFetchPageResponse;
      const sessions =
        parsed?.data?.biz_data?.chat_sessions ?? [];

      if (Array.isArray(sessions) && sessions.length > 0) {
        relayEvent({
          source: INTERCEPTOR_SOURCE,
          type: 'CHAT_LIST',
          payload: {
            chat_sessions: sessions,
            has_more: parsed?.data?.biz_data?.has_more ?? false,
            cursor: parsed?.data?.biz_data?.cursor ?? null,
          },
        });
      }
    }
  }

  return response;
};

// ---------------------------------------------------------------------------
// Active pagination - fetch all chat pages
// ---------------------------------------------------------------------------

/**
 * Paginate through ALL pages of fetch_page, relaying each page's chat sessions
 * through the same pipeline the interceptor uses. Called by the ISOLATED world
 * after init to backfill older chats that DeepSeek's virtual list hasn't
 * fetched yet.
 *
 * Uses `originalFetch` directly (not the patched window.fetch) to avoid
 * infinite recursion and because DeepSeek may not use window.fetch itself.
 */
async function fetchAllChatPages(): Promise<number> {
  let beforeSeqId: number | null = null;
  let total = 0;
  let page = 0;
  const MAX_PAGES = 50; // safety cap - 50 * 100 = 5000 chats
  const PAGE_SIZE = 100;

  console.log('[DS Org·MAIN] fetchAllChatPages: starting');

  while (page < MAX_PAGES) {
    page++;

    // Verified against the live API:
    //  - it is a GET; POST returns 405 Method Not Allowed
    //  - count is capped (500 returns an empty biz_data); 100 is accepted
    //  - `offset` is silently ignored - it just re-returns page 1
    //  - pagination is keyset-based on seq_id: pass the seq_id of the last
    //    (oldest) session of the previous page as `before_seq_id`
    // The response carries no `cursor` field, despite has_more being set.
    let url = `/api/v0/chat_session/fetch_page?count=${PAGE_SIZE}`;
    if (beforeSeqId != null) url += `&before_seq_id=${beforeSeqId}`;

    let response: Response;
    try {
      response = await originalFetch(url, {
        method: 'GET',
        headers: apiHeaders(),
        credentials: 'include',
      });
    } catch (err) {
      console.error(`[DS Org·MAIN] fetchAllChatPages: fetch failed on page ${page}:`, err);
      break;
    }

    if (!response.ok) {
      console.warn(
        `[DS Org·MAIN] fetchAllChatPages: page ${page} returned ${response.status}`,
      );
      break;
    }

    const json = await tryParseJson(response);
    if (!json || typeof json !== 'object') {
      console.warn(`[DS Org·MAIN] fetchAllChatPages: page ${page} — unparseable response`);
      break;
    }

    const parsed = json as DeepSeekFetchPageResponse;
    const sessions = parsed?.data?.biz_data?.chat_sessions ?? [];
    const hasMore = parsed?.data?.biz_data?.has_more ?? false;

    if (sessions.length > 0) {
      relayEvent({
        source: INTERCEPTOR_SOURCE,
        type: 'CHAT_LIST',
        payload: { chat_sessions: sessions, has_more: hasMore, cursor: null },
      });
      total += sessions.length;
    }

    console.log(
      `[DS Org·MAIN] fetchAllChatPages: page ${page} — ${sessions.length} sessions, has_more=${hasMore}`,
    );

    if (!hasMore || sessions.length === 0) break;

    // Advance the keyset cursor to the oldest row we just received.
    const oldest = sessions[sessions.length - 1];
    const nextSeqId = typeof oldest?.seq_id === 'number' ? oldest.seq_id : null;

    if (nextSeqId == null) {
      console.warn(
        `[DS Org·MAIN] fetchAllChatPages: page ${page} has no seq_id to page from — ` +
          `stopping at ${total} chats.`,
      );
      break;
    }

    // seq_id must strictly decrease; anything else means the API ignored our
    // cursor and re-served the same page, which would loop until MAX_PAGES.
    if (beforeSeqId != null && nextSeqId >= beforeSeqId) {
      console.warn(
        `[DS Org·MAIN] fetchAllChatPages: cursor did not advance ` +
          `(${beforeSeqId} → ${nextSeqId}) — stopping at ${total} chats.`,
      );
      break;
    }

    beforeSeqId = nextSeqId;

    // Small delay between pages to be polite to the API
    await new Promise(r => setTimeout(r, 400));
  }

  console.log(`[DS Org·MAIN] fetchAllChatPages: done — ${total} total chats across ${page} pages`);
  return total;
}

// Expose for the ISOLATED world (data only - functions can't cross worlds)
window.__DS_ORG_FETCH_ALL_CHATS__ = null; // marker that pagination is available

console.log('[DS Org·MAIN] interceptor ready');

// ---------------------------------------------------------------------------
// Chat content excerpts
//
// GET /api/v0/chat/history_messages?chat_session_id={id}
//   → data.biz_data.chat_messages[] of { role: 'USER'|'ASSISTANT', content }
//
// Lives in the MAIN world for the same reason fetchAllChatPages does: the
// bearer token comes from localStorage and must be attached, or the API
// answers 200 with empty data instead of 401.
// ---------------------------------------------------------------------------

interface HistoryMessage {
  role?: string;
  content?: string;
}

export interface ChatExcerpt {
  chatId: string;
  messageCount: number;
  totalChars: number;
  /** Opening exchange, clipped - "" when the chat has no readable text. */
  excerpt: string;
}

function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
}

function buildExcerpt(messages: HistoryMessage[]): ChatExcerpt['excerpt'] {
  const firstUser = messages.find((m) => m.role === 'USER' && m.content);
  const firstReply = messages.find((m) => m.role === 'ASSISTANT' && m.content);

  const parts: string[] = [];
  if (firstUser?.content) parts.push(`User: ${clip(firstUser.content, EXCERPT_MSG_CHARS)}`);
  if (firstReply?.content) parts.push(`Assistant: ${clip(firstReply.content, 240)}`);
  return clip(parts.join(' | '), EXCERPT_TOTAL_CHARS);
}

async function fetchChatExcerpt(chatId: string): Promise<ChatExcerpt | null> {
  try {
    const res = await originalFetch(
      `${HISTORY_API}?chat_session_id=${encodeURIComponent(chatId)}`,
      { method: 'GET', headers: apiHeaders(), credentials: 'include' },
    );
    if (!res.ok) return null;

    const json = (await res.json()) as {
      data?: { biz_data?: { chat_messages?: HistoryMessage[] } };
    };
    const messages = json?.data?.biz_data?.chat_messages;
    if (!Array.isArray(messages)) return null;

    let totalChars = 0;
    for (const m of messages) totalChars += (m.content ?? '').length;

    return {
      chatId,
      messageCount: messages.length,
      totalChars,
      excerpt: buildExcerpt(messages),
    };
  } catch {
    return null; // network/parse failure - caller treats it as "no content"
  }
}

/**
 * Fetch excerpts for many chats with a small concurrency window, so a review
 * over hundreds of chats doesn't hammer the API in one burst.
 */
async function fetchChatExcerpts(chatIds: string[]): Promise<ChatExcerpt[]> {
  const results: ChatExcerpt[] = [];
  const queue = [...chatIds];

  async function worker(): Promise<void> {
    while (queue.length > 0) {
      const id = queue.shift();
      if (!id) return;
      const excerpt = await fetchChatExcerpt(id);
      if (excerpt) results.push(excerpt);
      if (EXCERPT_GAP_MS > 0) {
        await new Promise((r) => setTimeout(r, EXCERPT_GAP_MS));
      }
    }
  }

  const workers = Array.from(
    { length: Math.min(EXCERPT_CONCURRENCY, Math.max(1, chatIds.length)) },
    () => worker(),
  );
  await Promise.all(workers);
  return results;
}

// ---------------------------------------------------------------------------
// Chat deletion
//
// POST /api/v0/chat_session/delete  { "chat_session_id": "<uuid>" }
//   → { code: 0, msg: "", data: { biz_code: 0, ... } }
//
// Same MAIN-world reasoning as the two calls above: the bearer token lives in
// page localStorage. A non-zero code (or a non-2xx) is reported back per chat
// rather than swallowed - the caller only forgets a chat locally once the
// server has confirmed it is gone.
// ---------------------------------------------------------------------------

export interface DeleteOutcome {
  chatId: string;
  ok: boolean;
  error?: string;
}

async function deleteChatSession(chatId: string): Promise<DeleteOutcome> {
  try {
    const res = await originalFetch(DELETE_API, {
      method: 'POST',
      headers: apiHeaders(),
      credentials: 'include',
      body: JSON.stringify({ chat_session_id: chatId }),
    });

    if (!res.ok) {
      return { chatId, ok: false, error: `HTTP ${res.status}` };
    }

    const json = (await tryParseJson(res)) as
      | { code?: number; msg?: string; data?: { biz_code?: number; biz_msg?: string } }
      | null;

    // An empty body on a 200 is taken as success; DeepSeek's other endpoints
    // answer with a code envelope, and when one is present it decides.
    if (json && typeof json === 'object') {
      const code = json.code ?? 0;
      const bizCode = json.data?.biz_code ?? 0;
      if (code !== 0 || bizCode !== 0) {
        return {
          chatId,
          ok: false,
          error: json.data?.biz_msg || json.msg || `code ${code}/${bizCode}`,
        };
      }
    }

    return { chatId, ok: true };
  } catch (err) {
    return { chatId, ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

async function deleteChatSessions(chatIds: string[]): Promise<DeleteOutcome[]> {
  const outcomes: DeleteOutcome[] = [];
  for (const chatId of chatIds) {
    const outcome = await deleteChatSession(chatId);
    if (!outcome.ok) {
      // Named per chat: a whole run failing the same way (a 404, say) means the
      // endpoint moved, and that is worth being able to read off the console.
      console.warn(`[DS Org·MAIN] delete ${chatId} failed: ${outcome.error}`);
    }
    outcomes.push(outcome);
    if (DELETE_GAP_MS > 0) {
      await new Promise((r) => setTimeout(r, DELETE_GAP_MS));
    }
  }
  return outcomes;
}

// ---------------------------------------------------------------------------
// Message listener - receive commands from the ISOLATED world
// ---------------------------------------------------------------------------

window.addEventListener('message', (event: MessageEvent) => {
  if (event.origin !== ORIGIN_LOCK) return;

  const data = event.data as Record<string, unknown> | undefined;
  if (!data || data.source !== 'ds-org-iso') return;

  if (data.type === 'FETCH_ALL_CHATS') {
    fetchAllChatPages().then((total) => {
      console.log(`[DS Org·MAIN] FETCH_ALL_CHATS complete — ${total} chats`);
      // Tell the ISOLATED world the backfill really finished so it can stamp
      // the cooldown. Without this it can't distinguish "done" from "never ran".
      try {
        window.postMessage(
          { source: INTERCEPTOR_SOURCE, type: 'FETCH_ALL_COMPLETE', total },
          ORIGIN_LOCK,
        );
      } catch {
        // Origin lock / structuredClone failure - cooldown just isn't recorded
      }
    }).catch((err) => {
      console.error('[DS Org·MAIN] FETCH_ALL_CHATS error:', err);
    });
  }

  if (data.type === 'FETCH_EXCERPTS') {
    const chatIds = Array.isArray(data.chatIds)
      ? (data.chatIds as unknown[]).filter((v): v is string => typeof v === 'string')
      : [];
    const requestId = typeof data.requestId === 'string' ? data.requestId : '';
    if (!requestId) return;

    fetchChatExcerpts(chatIds)
      .then((excerpts) => {
        try {
          window.postMessage(
            { source: INTERCEPTOR_SOURCE, type: 'CHAT_EXCERPTS', requestId, excerpts },
            ORIGIN_LOCK,
          );
        } catch {
          // Origin lock / structuredClone failure - the ISOLATED side times out
        }
      })
      .catch((err) => {
        console.error('[DS Org·MAIN] FETCH_EXCERPTS error:', err);
        try {
          window.postMessage(
            { source: INTERCEPTOR_SOURCE, type: 'CHAT_EXCERPTS', requestId, excerpts: [] },
            ORIGIN_LOCK,
          );
        } catch {
          /* nothing more we can do */
        }
      });
  }

  if (data.type === 'DELETE_CHATS') {
    const chatIds = Array.isArray(data.chatIds)
      ? (data.chatIds as unknown[]).filter((v): v is string => typeof v === 'string')
      : [];
    const requestId = typeof data.requestId === 'string' ? data.requestId : '';
    if (!requestId) return;

    const reply = (outcomes: DeleteOutcome[]) => {
      try {
        window.postMessage(
          { source: INTERCEPTOR_SOURCE, type: 'CHATS_DELETED', requestId, outcomes },
          ORIGIN_LOCK,
        );
      } catch {
        // Origin lock / structuredClone failure - the ISOLATED side times out
      }
    };

    deleteChatSessions(chatIds)
      .then((outcomes) => {
        const ok = outcomes.filter((o) => o.ok).length;
        console.log(
          `[DS Org·MAIN] DELETE_CHATS: ${ok}/${outcomes.length} deleted`,
        );
        reply(outcomes);
      })
      .catch((err) => {
        console.error('[DS Org·MAIN] DELETE_CHATS error:', err);
        const message = err instanceof Error ? err.message : String(err);
        reply(chatIds.map((chatId) => ({ chatId, ok: false, error: message })));
      });
  }

});


// Also expose it through a regular postMessage handshake for robustness
// (the ISOLATED world primarily uses the global, but this provides a
//  secondary path if the global is inaccessible due to CSP)
