// storage.ts - chrome.storage.local typed wrappers
// Content script calls these directly. The SW touches only settings and review sessions.

import type {
  Folder,
  ChatSnapshot,
  Settings,
  ReviewSession,
  UselessEntry,
} from './types';
import { DEFAULT_SETTINGS, STORAGE_KEYS } from './constants';

function key(accountId: string, getter: (id: string) => string): string {
  return getter(accountId);
}

// ===========================================================================
// Write serialisation
// ===========================================================================

/**
 * Every folder operation is a read-modify-write across two or three keys, and
 * chrome.storage is async at every step. Run two of them at once - auto-filing
 * a review while the user drags a chat, two quick right-click "move"s - and the
 * second read starts before the first write lands, so one of the changes is
 * silently dropped. Measured: 20 overlapping files produced 1 filed chat.
 *
 * This queue makes each operation atomic with respect to the others in this
 * page. It is NOT a cross-tab lock; two tabs writing in the same instant can
 * still interleave, which is a far narrower window and would need a different
 * mechanism entirely.
 *
 * Callers must not nest: a locked operation calling another locked operation
 * deadlocks. Compose with the unlocked getters and setters instead.
 */
let writeQueue: Promise<unknown> = Promise.resolve();

export function withStorageLock<T>(job: () => Promise<T>): Promise<T> {
  const run = writeQueue.then(job, job);
  // Keep the chain alive even when a job throws, or every later write hangs.
  writeQueue = run.catch(() => undefined);
  return run;
}

// === Folders ===

export async function getFolders(accountId: string): Promise<Folder[]> {
  const result = await chrome.storage.local.get(key(accountId, STORAGE_KEYS.folders));
  return result[key(accountId, STORAGE_KEYS.folders)] ?? [];
}

export async function saveFolders(accountId: string, folders: Folder[]): Promise<void> {
  await chrome.storage.local.set({
    [key(accountId, STORAGE_KEYS.folders)]: folders,
    _lastModified: Date.now(),
  });
}

// === Chat Folders (mapping) ===

export async function getChatFolders(
  accountId: string
): Promise<Record<string, string | null>> {
  const result = await chrome.storage.local.get(key(accountId, STORAGE_KEYS.chatFolders));
  return result[key(accountId, STORAGE_KEYS.chatFolders)] ?? {};
}

export async function saveChatFolders(
  accountId: string,
  mapping: Record<string, string | null>
): Promise<void> {
  await chrome.storage.local.set({
    [key(accountId, STORAGE_KEYS.chatFolders)]: mapping,
    _lastModified: Date.now(),
  });
}

// === Chat Snapshots ===

export async function getChatSnapshots(
  accountId: string
): Promise<Record<string, ChatSnapshot>> {
  const result = await chrome.storage.local.get(key(accountId, STORAGE_KEYS.chatSnapshots));
  return result[key(accountId, STORAGE_KEYS.chatSnapshots)] ?? {};
}

export async function saveChatSnapshots(
  accountId: string,
  snapshots: Record<string, ChatSnapshot>
): Promise<void> {
  await chrome.storage.local.set({
    [key(accountId, STORAGE_KEYS.chatSnapshots)]: snapshots,
    _lastModified: Date.now(),
  });
}

// === Useless-folder metadata (why each filed chat was filed) ===

export async function getUselessMeta(
  accountId: string
): Promise<Record<string, UselessEntry>> {
  const result = await chrome.storage.local.get(key(accountId, STORAGE_KEYS.uselessMeta));
  return result[key(accountId, STORAGE_KEYS.uselessMeta)] ?? {};
}

export async function saveUselessMeta(
  accountId: string,
  meta: Record<string, UselessEntry>
): Promise<void> {
  await chrome.storage.local.set({
    [key(accountId, STORAGE_KEYS.uselessMeta)]: meta,
    _lastModified: Date.now(),
  });
}

// === Settings ===

/**
 * Model names DeepSeek has retired. The API rejects these with a 400
 * ("The supported API model names are …"), and because stored settings win
 * over DEFAULT_SETTINGS below, simply changing the default would not rescue
 * anyone who had already saved one.
 */
const RETIRED_MODELS = new Set(['deepseek-chat', 'deepseek-reasoner']);

export async function getSettings(): Promise<Settings> {
  const result = await chrome.storage.local.get(STORAGE_KEYS.settings);
  const settings: Settings = { ...DEFAULT_SETTINGS, ...result[STORAGE_KEYS.settings] };

  if (RETIRED_MODELS.has(settings.apiModel)) {
    console.warn(
      `[DS-Org] Stored model "${settings.apiModel}" is retired — using "${DEFAULT_SETTINGS.apiModel}"`,
    );
    settings.apiModel = DEFAULT_SETTINGS.apiModel;
  }

  return settings;
}

/** Returns settings WITHOUT apiKey - safe for content script context */
export async function getSanitizedSettings(): Promise<
  Omit<Settings, 'apiKey'> & { apiKey: ''; hasApiKey: boolean }
> {
  const settings = await getSettings();
  return {
    ...settings,
    apiKey: '',
    hasApiKey: settings.apiKey.length > 0,
  };
}

export async function saveSettings(settings: Settings): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_KEYS.settings]: settings });
}

// === Review Sessions ===

export async function getReviewSession(
  folderId: string
): Promise<ReviewSession | null> {
  const result = await chrome.storage.local.get(STORAGE_KEYS.reviewSessions);
  const sessions: Record<string, ReviewSession> =
    result[STORAGE_KEYS.reviewSessions] ?? {};
  return sessions[folderId] ?? null;
}

export async function saveReviewSession(session: ReviewSession): Promise<void> {
  const result = await chrome.storage.local.get(STORAGE_KEYS.reviewSessions);
  const sessions: Record<string, ReviewSession> =
    result[STORAGE_KEYS.reviewSessions] ?? {};
  sessions[session.folderId] = session;
  await chrome.storage.local.set({ [STORAGE_KEYS.reviewSessions]: sessions });
}

export async function getAllReviewSessions(): Promise<ReviewSession[]> {
  const result = await chrome.storage.local.get(STORAGE_KEYS.reviewSessions);
  const sessions: Record<string, ReviewSession> =
    result[STORAGE_KEYS.reviewSessions] ?? {};
  return Object.values(sessions);
}

/**
 * Drop the given chats from every stored session's candidate list. Called when
 * chats are erased for good: the review tab hides candidates that are sitting
 * in the useless folder, so a chat that is deleted outright (and therefore
 * leaves the folder mapping too) would otherwise pop back into the list.
 */
export async function dropReviewCandidates(chatIds: string[]): Promise<void> {
  if (chatIds.length === 0) return;
  const drop = new Set(chatIds);

  const result = await chrome.storage.local.get(STORAGE_KEYS.reviewSessions);
  const sessions: Record<string, ReviewSession> =
    result[STORAGE_KEYS.reviewSessions] ?? {};

  let changed = false;
  for (const [folderId, session] of Object.entries(sessions)) {
    const kept = session.candidates.filter((c) => !drop.has(c.chatId));
    if (kept.length !== session.candidates.length) {
      sessions[folderId] = { ...session, candidates: kept };
      changed = true;
    }
  }

  if (changed) {
    await chrome.storage.local.set({ [STORAGE_KEYS.reviewSessions]: sessions });
  }
}

// === Schema Version ===

export async function getSchemaVersion(): Promise<number> {
  const result = await chrome.storage.local.get(STORAGE_KEYS.schemaVersion);
  return result[STORAGE_KEYS.schemaVersion] ?? 0;
}

export async function setSchemaVersion(version: number): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_KEYS.schemaVersion]: version });
}

// === Raw storage access (for export/import, sync listener) ===

export async function getAllData(): Promise<Record<string, unknown>> {
  return chrome.storage.local.get(null);
}

export async function setDataBatch(data: Record<string, unknown>): Promise<void> {
  await chrome.storage.local.set(data);
}
