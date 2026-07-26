/**
 * message-handler.ts - Routes incoming messages from content scripts / popup
 *
 * Message types handled:
 *   REQUEST_AI_REVIEW    → analyzer.analyzeChats() → AI_REVIEW_RESULT
 *   AI_REVIEW_KEEPALIVE  → No-op (keeps message channel alive)
 *   TEST_API_CONNECTION  → callAI with minimal prompt → TEST_RESULT
 *   CONTENT_SCRIPT_READY → No-op (acknowledges content script loaded)
 */

import type {
  MessageToSW,
  MessageFromSW,
  ChatSnapshot,
  ChatInput,
} from '../shared/types';
import { saveReviewSession, getSettings } from '../shared/storage';
import { nanoid, isoNow } from '../shared/utils';
import { analyzeChats } from './analyzer';
import { callAI } from './ai-client';

/**
 * Main message dispatcher.
 * Called from the onMessage listener in main.ts.
 * Does NOT return the promise - main.ts returns `true` to keep the channel open.
 */
export async function handleMessage(
  message: MessageToSW,
  _sender: chrome.runtime.MessageSender,
  sendResponse: (response: MessageFromSW) => void,
): Promise<void> {
  try {
    switch (message.type) {
      case 'REQUEST_AI_REVIEW':
        await handleReviewRequest(message, sendResponse);
        break;

      case 'AI_REVIEW_KEEPALIVE':
        // No-op - just keeps the message channel alive
        break;

      case 'TEST_API_CONNECTION':
        await handleTestConnection(message, sendResponse);
        break;

      case 'CONTENT_SCRIPT_READY':
        // Content script loaded and ready - nothing to do
        break;

      default:
        console.warn('[DS-Org] Unknown message type:', (message as any).type);
    }
  } catch (err) {
    console.error('[DS-Org] Message handler error:', err);

    // A throw before sendResponse leaves the review UI spinning until its
    // 120s safety timeout with no explanation. Always answer.
    if (message?.type === 'REQUEST_AI_REVIEW') {
      sendResponse({
        type: 'AI_REVIEW_RESULT',
        candidates: [],
        source: 'heuristic',
        folderId: message.folderId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
}

// ---------------------------------------------------------------------------
// REQUEST_AI_REVIEW
// ---------------------------------------------------------------------------

async function handleReviewRequest(
  message: MessageToSW & { type: 'REQUEST_AI_REVIEW' },
  sendResponse: (response: MessageFromSW) => void,
): Promise<void> {
  const { chatIds, folderId } = message;

  // Read settings from storage (has the real apiKey - don't trust content script)
  const settings = await getSettings();

  // Pull message bodies in first. Only a DeepSeek tab can do this (the API
  // needs the bearer token from page localStorage), so we ask one and wait.
  // Best-effort: with no tab open, review falls back to titles alone.
  await requestContentEnrichment(chatIds);

  // Resolve chat IDs to chat data from storage
  const chats = await resolveChats(chatIds);

  if (chats.length === 0) {
    sendResponse({
      type: 'AI_REVIEW_RESULT',
      candidates: [],
      source: 'heuristic',
      folderId,
    });
    return;
  }

  // Create a ReviewSession (status: 'loading') before analysis begins
  const sessionId = nanoid();
  const now = isoNow();

  await saveReviewSession({
    id: sessionId,
    folderId,
    candidates: [],
    status: 'loading',
    source: 'ai',
    createdAt: now,
  });

  // Run analysis with real settings (including apiKey)
  const result = await analyzeChats(chats, folderId, settings);

  // Save completed session
  await saveReviewSession({
    id: sessionId,
    folderId,
    candidates: result.candidates,
    status: 'ready',
    source: result.source,
    createdAt: now,
  });

  console.log(
    `[DS-Org] Review complete: ${result.candidates.length} candidates (source: ${result.source})`,
  );

  let error = result.error;
  if (error && result.failedChunks) {
    // Make clear these results aren't what was asked for.
    error =
      result.source === 'heuristic'
        ? `AI review failed — showing offline heuristic results instead. ${error}`
        : `${result.failedChunks} batch(es) failed and fell back to heuristics. ${error}`;
  }

  sendResponse({
    type: 'AI_REVIEW_RESULT',
    candidates: result.candidates,
    source: result.source,
    folderId,
    error,
  });
}

// ---------------------------------------------------------------------------
// TEST_API_CONNECTION
// ---------------------------------------------------------------------------

async function handleTestConnection(
  message: MessageToSW & { type: 'TEST_API_CONNECTION' },
  sendResponse: (response: MessageFromSW) => void,
): Promise<void> {
  try {
    const content = await callAI(
      message.endpoint,
      message.key,
      message.model,
      [{ role: 'user', content: 'Reply with exactly one word: ok' }],
    );

    if (content.trim().length > 0) {
      sendResponse({ type: 'TEST_RESULT', ok: true });
    } else {
      sendResponse({
        type: 'TEST_RESULT',
        ok: false,
        error: 'Empty response from API',
      });
    }
  } catch (err) {
    const error =
      err instanceof Error ? err.message : 'Unknown connection error';
    console.error('[DS-Org] API connection test failed:', error);
    sendResponse({ type: 'TEST_RESULT', ok: false, error });
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Ask an open DeepSeek tab to fetch message bodies for these chats and write
 * them onto the snapshots. Resolves either way: a failure here just means the
 * review runs on titles alone, which is worse but still functional.
 */
async function requestContentEnrichment(chatIds: string[]): Promise<void> {
  if (chatIds.length === 0) return;

  try {
    const tabs = await chrome.tabs.query({ url: 'https://chat.deepseek.com/*' });
    for (const tab of tabs) {
      if (!tab.id) continue;
      try {
        const res = (await chrome.tabs.sendMessage(tab.id, {
          type: 'REQUEST_CONTENT_ENRICH',
          chatIds,
        })) as { ok?: boolean; enriched?: number } | undefined;
        console.log(
          `[DS-Org] Content enrichment via tab ${tab.id}: ${res?.enriched ?? 0} chats`,
        );
        return; // first responsive tab wins
      } catch {
        continue; // tab has no content script yet - try the next
      }
    }
    console.warn(
      '[DS-Org] No DeepSeek tab could fetch message content — reviewing titles only',
    );
  } catch (err) {
    console.warn('[DS-Org] Content enrichment failed:', err);
  }
}

/**
 * Resolve chatId[] to the objects the analyzer needs. Searches across all
 * accounts' chatSnapshots storage. Content fields are optional - chats that
 * were never enriched simply carry no excerpt.
 */
async function resolveChats(chatIds: string[]): Promise<ChatInput[]> {
  if (chatIds.length === 0) return [];

  // Collect snapshots from all accounts
  const allData = await chrome.storage.local.get(null);
  const results: ChatInput[] = [];

  for (const [key, value] of Object.entries(allData)) {
    if (!key.startsWith('chatSnapshots:')) continue;

    const snapshots = value as Record<string, ChatSnapshot> | undefined;
    if (!snapshots || typeof snapshots !== 'object') continue;

    for (const chatId of chatIds) {
      const snapshot = snapshots[chatId];
      if (snapshot) {
        results.push({
          id: snapshot.id,
          title: snapshot.title,
          lastActivity: snapshot.lastActivity,
          messageCount: snapshot.messageCount,
          totalChars: snapshot.totalChars,
          excerpt: snapshot.excerpt,
        });
      }
    }
  }

  // Maintain original ordering from chatIds
  const map = new Map(results.map((r) => [r.id, r]));
  return chatIds.map((id) => map.get(id)).filter(Boolean) as typeof results;
}

