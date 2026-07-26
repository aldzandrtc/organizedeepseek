// types.ts - All TypeScript interfaces for the extension

// === Storage keys are namespaced by accountId ===
// "folders:{accountId}": Folder[]
// "chatFolders:{accountId}": Record<string, string | null>
// "chatSnapshots:{accountId}": Record<string, ChatSnapshot>
// "uselessMeta:{accountId}": Record<string, UselessEntry>
// "settings": Settings (global, not account-scoped)
// "schemaVersion": number

export interface Folder {
  id: string;
  name: string;
  parentId: string | null;
  createdAt: string; // ISO 8601
  sortOrder: number;
  /**
   * Marks a folder the extension manages itself rather than the user. The only
   * kind today is 'useless' - the bucket AI review files low-value chats into.
   * It is auto-created, can't be renamed or deleted, sorts last, and its chats
   * are hidden from "All Chats". Absent on ordinary user folders, so this is
   * additive: existing stored folders stay valid without a migration.
   */
  kind?: 'useless';
}

export interface ChatSnapshot {
  id: string; // DeepSeek chat_session_id (UUID)
  accountId: string;
  title: string;
  lastActivity: string | null; // ISO 8601 or null if unavailable
  url: string; // /a/chat/s/{uuid}
  capturedAt: string; // ISO 8601

  // --- Content signals, filled in lazily before an AI review ---
  // All optional: a snapshot captured from the chat list alone has none of
  // them, and review degrades to title-only for those chats.
  /** Number of messages in the conversation. */
  messageCount?: number;
  /** Total characters across all message bodies - cheap "is this substantial". */
  totalChars?: number;
  /** Clipped opening exchange (see EXCERPT_* in network-interceptor.ts). */
  excerpt?: string;
  /** ISO 8601 - when the three fields above were fetched. */
  contentFetchedAt?: string;
}

/**
 * Why a chat is sitting in the "useless" folder. Review candidates only live
 * as long as their ReviewSession, so the score that got a chat filed is copied
 * here at filing time - that's what makes "erase everything above 9" possible
 * days later, long after the session that produced the score is gone.
 */
export interface UselessEntry {
  chatId: string;
  title: string;
  /** 0–10, from the review that flagged it. */
  confidence: number;
  reason: string;
  explanation: string;
  filedAt: string; // ISO 8601
  source: ReviewSource;
}

export interface Settings {
  apiKey: string;
  apiEndpoint: string; // default: "https://api.deepseek.com/v1"
  apiModel: string; // default: "deepseek-v4-pro"
  reviewPrompt: string;
  /**
   * Confidence (0–10) at or above which AI review files a flagged chat into the
   * "useless" folder without asking. Lower-confidence flags stay in the review
   * list awaiting an explicit "Move to useless".
   */
  uselessConfidenceThreshold: number; // default: 8
  /**
   * Palette for the injected sidebar and the options page. 'auto' (the
   * default) measures the host page's background luminance and follows it;
   * 'dark'/'light' pin it regardless of what DeepSeek is doing.
   */
  theme: 'dark' | 'light' | 'auto';
  onboardingDismissed: boolean;
  /** Set by getSanitizedSettings() - true when the real apiKey was non-empty */
  hasApiKey?: boolean;
}

/**
 * What the analyzer and the offline heuristics receive per chat. The content
 * fields mirror ChatSnapshot's and are absent for chats that were never
 * enriched (no DeepSeek tab open, or the history fetch failed).
 */
export interface ChatInput {
  id: string;
  title: string;
  lastActivity?: string | null;
  messageCount?: number;
  totalChars?: number;
  excerpt?: string;
}

export type ReviewSource = 'ai' | 'heuristic';

export interface ReviewSession {
  id: string;
  folderId: string;
  candidates: ReviewCandidate[];
  status: 'loading' | 'ready' | 'applied';
  source: ReviewSource;
  createdAt: string; // ISO 8601
  checkpoint?: number;
}

export interface ReviewCandidate {
  chatId: string;
  title: string;
  reason: string; // Enum: inactive, very_short, greeting_only, abandoned, duplicate, low_value
  confidence: number; // 0–10
  explanation: string;
}

// === Intercepted API types (from DeepSeek fetch_page responses) ===

export interface DeepSeekChatSession {
  id: string; // chat_session_id
  /** Monotonic sequence id - the keyset cursor for fetch_page pagination. */
  seq_id?: number;
  title: string;
  pinned?: boolean;
  created_at?: number;
  updated_at?: number;
  last_message_preview?: string;
  model?: string;
  chat_length?: number;
  message_count?: number;
}

export interface DeepSeekFetchPageResponse {
  code: number;
  msg: string;
  data?: {
    biz_code: number;
    biz_msg: string;
    biz_data?: {
      chat_sessions: DeepSeekChatSession[];
      has_more: boolean;
      cursor?: string;
    };
  };
}

// === Message protocol types ===

export type MessageToSW =
  | { type: 'REQUEST_AI_REVIEW'; chatIds: string[]; folderId: string }
  | { type: 'AI_REVIEW_KEEPALIVE' }
  | { type: 'TEST_API_CONNECTION'; endpoint: string; key: string; model: string }
  | { type: 'CONTENT_SCRIPT_READY' };

export type MessageFromSW =
  | {
      type: 'AI_REVIEW_RESULT';
      candidates: ReviewCandidate[];
      source: ReviewSource;
      folderId: string;
      /** Set when the AI call failed; results (if any) came from heuristics. */
      error?: string;
    }
  | { type: 'TEST_RESULT'; ok: boolean; error?: string };

// === PostMessage types (MAIN world → ISOLATED world) ===

export interface InterceptedEvent {
  source: 'deepseek-org-interceptor';
  type: 'CHAT_LIST' | 'API_RESPONSE' | 'WS_MESSAGE';
  payload: unknown;
}

// === UI State (managed by Preact context + useReducer) ===

// UI state lives in src/ui/store.ts (AppState / AppAction). The PanelTab,
// UIState and UIAction declarations that used to sit here belonged to the
// removed right-edge panel and only duplicated AppAction's variants.
