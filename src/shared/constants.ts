// constants.ts - Default settings, message types, selector config

import type { Settings } from './types';

export const DEFAULT_SETTINGS: Settings = {
  apiKey: '',
  apiEndpoint: 'https://api.deepseek.com/v1',
  apiModel: 'deepseek-v4-pro',
  reviewPrompt: `You are reviewing DeepSeek chats to identify clutter.
Flagged chats are moved into a "useless" folder that hides them from the main
chat list. Nothing is deleted and the user can move any chat back, so prefer
flagging when a chat looks genuinely low-value.

Each entry gives the title, the message count, and a "Content:" excerpt of the
opening exchange. Judge by the content first — the title is often auto-generated
and misleading. A chat with a vague title but a real conversation is worth
KEEPING; a chat with a promising title but only a greeting is not. Entries with
no Content line could not be fetched, so judge those on title and age alone.

MESSAGE COUNT IS A PRIMARY SIGNAL. Weigh it heavily:
- 1-2 messages: almost certainly abandoned. Flag unless the content shows a
  complete, self-contained answer worth keeping.
- 3-6 messages: a short exchange. Flag only if the content is trivial.
- 7+ messages: a sustained conversation. Do NOT flag on title or age alone —
  only flag if the content is clearly throwaway. Raise your confidence for
  keeping as the message count grows.

For each chat, decide if it's worth keeping. Flag chats that meet any of these criteria:
- Greetings or test messages with no real question ("hi", "test", "hello")
- Abandoned after 1-2 messages with nothing substantive exchanged
- Trivial one-off questions unlikely to ever be revisited
- Duplicate or near-duplicate topics, where another chat covers it better
- Very old with no recent activity AND nothing of lasting value in the content

Set confidence from how sure you are it is disposable. A long chat you merely
suspect is stale should score low; a two-message "hi" should score high.

Respond with ONLY a JSON array (no other text):
[
  {
    "id": "<chatId>",
    "reason": "inactive|very_short|greeting_only|abandoned|duplicate|low_value",
    "explanation": "<one sentence justifying the choice>",
    "confidence": 0.0-1.0
  }
]
If no chats should be filed away, return [].

Chats to review:
{{CHAT_LIST}}`,
  uselessConfidenceThreshold: 8,
  // 'auto' rather than 'dark': the sidebar is injected into DeepSeek's own
  // chrome, so following the page is the only default that can't clash with it.
  theme: 'auto',
  onboardingDismissed: false,
};

/**
 * Display name of the AI-managed bucket. Chats filed here are hidden from
 * "All Chats" to cut clutter, but are never deleted from DeepSeek.
 */
export const USELESS_FOLDER_NAME = 'useless';

export const VALID_REASONS = [
  'inactive',
  'very_short',
  'greeting_only',
  'abandoned',
  'duplicate',
  'low_value',
] as const;

export const SCHEMA_VERSION = 1;

// Message types for chrome.runtime.sendMessage
export const MSG = {
  REQUEST_AI_REVIEW: 'REQUEST_AI_REVIEW',
  AI_REVIEW_RESULT: 'AI_REVIEW_RESULT',
  AI_REVIEW_KEEPALIVE: 'AI_REVIEW_KEEPALIVE',
  TEST_API_CONNECTION: 'TEST_API_CONNECTION',
  TEST_RESULT: 'TEST_RESULT',
  CONTENT_SCRIPT_READY: 'CONTENT_SCRIPT_READY',
} as const;

// PostMessage source identifier
export const INTERCEPTOR_SOURCE = 'deepseek-org-interceptor';

// Storage keys (accountId is interpolated)
export const STORAGE_KEYS = {
  folders: (accountId: string) => `folders:${accountId}`,
  chatFolders: (accountId: string) => `chatFolders:${accountId}`,
  chatSnapshots: (accountId: string) => `chatSnapshots:${accountId}`,
  uselessMeta: (accountId: string) => `uselessMeta:${accountId}`,
  settings: 'settings',
  schemaVersion: 'schemaVersion',
  reviewSessions: 'reviewSessions',
};
