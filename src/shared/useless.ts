/**
 * useless.ts - The AI-managed "useless" folder.
 *
 * When a review flags a chat as low-value it gets filed here rather than queued
 * for deletion: it drops out of the "All Chats" view so the sidebar stays
 * uncluttered, but nothing is ever removed from DeepSeek. The folder is
 * protected (see Folder.kind) so a stray rename or delete can't orphan it.
 */

import type { Folder, ReviewCandidate, ReviewSource, UselessEntry } from './types';
import { USELESS_FOLDER_NAME } from './constants';
import { createFolder } from './schema';
import { isoNow } from './utils';
import {
  getFolders,
  saveFolders,
  getChatFolders,
  saveChatFolders,
  getChatSnapshots,
  saveChatSnapshots,
  getUselessMeta,
  saveUselessMeta,
  getAllReviewSessions,
  dropReviewCandidates,
  withStorageLock,
} from './storage';

export function isUselessFolder(folder: Folder): boolean {
  return folder.kind === 'useless';
}

/** The account's useless folder id, or null if no review has created it yet. */
export function findUselessFolderId(folders: Folder[]): string | null {
  return folders.find(isUselessFolder)?.id ?? null;
}

/**
 * Find-or-create the protected folder. Returns it plus the full folder list.
 *
 * Unlocked: callers below run it inside withStorageLock, and taking the lock
 * here as well would deadlock.
 */
export async function ensureUselessFolder(
  accountId: string,
): Promise<{ folder: Folder; folders: Folder[] }> {
  const folders = await getFolders(accountId);
  const existing = folders.find(isUselessFolder);
  if (existing) return { folder: existing, folders };

  const folder: Folder = {
    ...createFolder(USELESS_FOLDER_NAME, null, folders.length),
    kind: 'useless',
  };
  const updated = [...folders, folder];
  await saveFolders(accountId, updated);
  return { folder, folders: updated };
}

export interface FileResult {
  /** Chats actually moved - excludes ones already sitting in the folder. */
  movedIds: string[];
  /** Non-null only when something moved, so callers can skip a no-op dispatch. */
  folders: Folder[] | null;
  chatFolders: Record<string, string | null> | null;
}

const NOTHING_MOVED: FileResult = { movedIds: [], folders: null, chatFolders: null };

/**
 * File the given chats into the useless folder, creating it if needed.
 *
 * `scored` carries the review candidates behind the move. Their confidence is
 * copied into uselessMeta so it outlives the review session - without it the
 * folder is just an undifferentiated pile and "erase everything the AI was sure
 * about" has nothing to sort on.
 */
export function fileChatsAsUseless(
  accountId: string,
  chatIds: string[],
  scored?: ReviewCandidate[],
  source: ReviewSource = 'ai',
): Promise<FileResult> {
  if (chatIds.length === 0) return Promise.resolve(NOTHING_MOVED);

  return withStorageLock(async () => {
    const { folder, folders } = await ensureUselessFolder(accountId);
    const chatFolders = await getChatFolders(accountId);

    const movedIds: string[] = [];
    for (const chatId of chatIds) {
      if (chatFolders[chatId] === folder.id) continue; // already filed
      chatFolders[chatId] = folder.id;
      movedIds.push(chatId);
    }

    // Scores are recorded even for chats that were already filed: a re-review
    // is the one chance to correct a stale confidence, and skipping it would
    // freeze whatever the first run happened to say.
    if (scored && scored.length > 0) {
      await recordUselessScores(accountId, scored, source);
    }

    if (movedIds.length === 0) return NOTHING_MOVED;

    await saveChatFolders(accountId, chatFolders);
    return { movedIds, folders, chatFolders };
  });
}

/** Merge review candidates into the account's uselessMeta record. */
async function recordUselessScores(
  accountId: string,
  candidates: ReviewCandidate[],
  source: ReviewSource,
): Promise<void> {
  const meta = await getUselessMeta(accountId);
  const now = isoNow();

  for (const c of candidates) {
    meta[c.chatId] = {
      chatId: c.chatId,
      title: c.title,
      confidence: c.confidence,
      reason: c.reason,
      explanation: c.explanation,
      filedAt: now,
      source,
    };
  }

  await saveUselessMeta(accountId, meta);
}

/**
 * File every candidate whose confidence clears `threshold`. This is the
 * auto-filing pass run when a review finishes; anything below the threshold is
 * deliberately left in the review list for the user to decide on.
 *
 * Returns the candidates it filed (not just their ids) so the caller can drop
 * them from the on-screen review list - they are in the folder now, and leaving
 * them listed is what made auto-filing look like it had done nothing.
 */
export async function autoFileCandidates(
  accountId: string,
  candidates: ReviewCandidate[],
  threshold: number,
  source: ReviewSource = 'ai',
): Promise<FileResult & { filed: ReviewCandidate[] }> {
  const qualifying = candidates.filter((c) => c.confidence >= threshold);
  const result = await fileChatsAsUseless(
    accountId,
    qualifying.map((c) => c.chatId),
    qualifying,
    source,
  );
  return { ...result, filed: qualifying };
}

/**
 * Take chats out of whatever folder they're in. `null` rather than a delete:
 * an unfiled chat is one that shows up under "All Chats", which is exactly
 * where something pulled out of a folder belongs.
 *
 * Any review score goes with it. A chat the user rescued from the useless
 * folder is one the AI got wrong, and leaving a 10 attached would mean that if
 * it were ever filed again by hand, an erase-by-confidence could sweep it away
 * on the strength of a verdict its owner has already overruled.
 */
export function unfileChats(
  accountId: string,
  chatIds: string[],
): Promise<{ chatFolders: Record<string, string | null> }> {
  if (chatIds.length === 0) {
    return getChatFolders(accountId).then((chatFolders) => ({ chatFolders }));
  }

  return withStorageLock(async () => {
    const [chatFolders, meta] = await Promise.all([
      getChatFolders(accountId),
      getUselessMeta(accountId),
    ]);

    let metaTouched = false;
    for (const chatId of chatIds) {
      chatFolders[chatId] = null;
      if (meta[chatId]) {
        delete meta[chatId];
        metaTouched = true;
      }
    }

    await saveChatFolders(accountId, chatFolders);
    if (metaTouched) await saveUselessMeta(accountId, meta);

    return { chatFolders };
  });
}

// ---------------------------------------------------------------------------
// Erasing
// ---------------------------------------------------------------------------

export interface ScoredUselessChat {
  chatId: string;
  title: string;
  /** null when the chat was filed by hand and never carried a review score. */
  confidence: number | null;
  reason: string;
  explanation: string;
}

/**
 * Recover scores for chats that were filed before uselessMeta existed (or by a
 * path that didn't record one) from whatever review sessions are still around,
 * and persist what it finds. Without this the folder a user already has looks
 * entirely unscored, and an erase-by-confidence would match nothing at all.
 */
async function backfillScores(
  accountId: string,
  meta: Record<string, UselessEntry>,
  filedIds: string[],
): Promise<Record<string, UselessEntry>> {
  const missing = filedIds.filter((id) => !meta[id]);
  if (missing.length === 0) return meta;

  const sessions = await getAllReviewSessions();
  if (sessions.length === 0) return meta;

  const wanted = new Set(missing);
  const best = new Map<string, { candidate: ReviewCandidate; source: ReviewSource }>();
  for (const session of sessions) {
    for (const c of session.candidates) {
      if (!wanted.has(c.chatId)) continue;
      const current = best.get(c.chatId);
      if (!current || c.confidence > current.candidate.confidence) {
        best.set(c.chatId, { candidate: c, source: session.source });
      }
    }
  }

  if (best.size === 0) return meta;

  const now = isoNow();
  const updated = { ...meta };
  for (const [chatId, { candidate, source }] of best) {
    updated[chatId] = {
      chatId,
      title: candidate.title,
      confidence: candidate.confidence,
      reason: candidate.reason,
      explanation: candidate.explanation,
      filedAt: now,
      source,
    };
  }

  await saveUselessMeta(accountId, updated);
  return updated;
}

/**
 * Everything currently sitting in the useless folder, joined with whatever
 * score got it there. Chats dragged in by hand have `confidence: null` and are
 * therefore never picked up by a "confidence ≥ N" erase.
 */
export async function listUselessChats(
  accountId: string,
): Promise<ScoredUselessChat[]> {
  const folders = await getFolders(accountId);
  const uselessId = findUselessFolderId(folders);
  if (uselessId === null) return [];

  const [chatFolders, storedMeta, snapshots] = await Promise.all([
    getChatFolders(accountId),
    getUselessMeta(accountId),
    getChatSnapshots(accountId),
  ]);

  const filedIds = Object.entries(chatFolders)
    .filter(([, folderId]) => folderId === uselessId)
    .map(([chatId]) => chatId);
  const meta = await backfillScores(accountId, storedMeta, filedIds);

  const rows: ScoredUselessChat[] = [];
  for (const [chatId, folderId] of Object.entries(chatFolders)) {
    if (folderId !== uselessId) continue;
    const entry = meta[chatId];
    rows.push({
      chatId,
      title: snapshots[chatId]?.title ?? entry?.title ?? 'Untitled',
      confidence: entry ? entry.confidence : null,
      reason: entry?.reason ?? '',
      explanation: entry?.explanation ?? '',
    });
  }

  // Most-confident first: that's the order an erase-by-threshold cuts through.
  return rows.sort((a, b) => (b.confidence ?? -1) - (a.confidence ?? -1));
}

/** The useless-folder chats an erase at `threshold` would take. */
export function selectForErase(
  chats: ScoredUselessChat[],
  threshold: number,
): ScoredUselessChat[] {
  return chats.filter((c) => c.confidence !== null && c.confidence >= threshold);
}

/**
 * Forget everything we know about chats that no longer exist on DeepSeek.
 * Called only for ids the delete API actually confirmed - a chat that failed to
 * delete must keep its records, or it comes back as an unfiled stranger.
 */
export function forgetChats(
  accountId: string,
  chatIds: string[],
): Promise<{ chatFolders: Record<string, string | null> }> {
  return withStorageLock(async () => {
    const [chatFolders, snapshots, meta] = await Promise.all([
      getChatFolders(accountId),
      getChatSnapshots(accountId),
      getUselessMeta(accountId),
    ]);

    for (const chatId of chatIds) {
      delete chatFolders[chatId];
      delete snapshots[chatId];
      delete meta[chatId];
    }

    await Promise.all([
      saveChatFolders(accountId, chatFolders),
      saveChatSnapshots(accountId, snapshots),
      saveUselessMeta(accountId, meta),
      dropReviewCandidates(chatIds),
    ]);

    return { chatFolders };
  });
}
