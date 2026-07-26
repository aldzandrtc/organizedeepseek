/**
 * analyzer.ts - Orchestrates AI-based chat review analysis
 *
 * If the user has an API key configured, chunks chats (50 at a time) and
 * sends each chunk to the AI API via ai-client. Results are merged and
 * checkpoints are saved to storage after each chunk so the service worker
 * can resume if interrupted (Chrome may terminate the SW at any time).
 *
 * If no API key is configured, falls back to local-heuristics (offline rules).
 *
 * Normalises AI confidence 0–1 → 0–10 and validates reasons against
 * the VALID_REASONS enum.
 */

import type { Settings, ReviewCandidate, ChatInput } from '../shared/types';
import { VALID_REASONS } from '../shared/constants';
import { hasApiKey } from '../shared/utils';
import { callAI } from './ai-client';
import { runHeuristics } from './local-heuristics';
import { getReviewSession, saveReviewSession } from '../shared/storage';

/**
 * Chunking is budgeted by characters, not a fixed count. Chats now carry an
 * excerpt of their opening exchange, so a flat "50 per request" could hand the
 * model anywhere from 2 KB to 40 KB. An oversized chunk fails as a whole and
 * falls back to title-only heuristics. MAX_CHATS still caps the count so one
 * reply doesn't have to enumerate too many objects.
 */
const CHUNK_MAX_CHARS = 24_000;
const CHUNK_MAX_CHATS = 40;

export interface AnalyzeResult {
  candidates: ReviewCandidate[];
  source: 'ai' | 'heuristic';
  /**
   * First API failure, if any. The per-chunk heuristic fallback keeps a review
   * usable when the API is down, but returning title-only results silently
   * would make a misconfigured key or retired model name look like a working
   * review that just found less. That's why we surface the error.
   */
  error?: string;
  /** How many chunks fell back to heuristics because the API call failed. */
  failedChunks?: number;
}

export async function analyzeChats(
  chats: ChatInput[],
  folderId: string,
  settings: Settings,
): Promise<AnalyzeResult> {
  // ---- No API key → use local heuristics ----
  if (!hasApiKey(settings)) {
    const candidates = runHeuristics(chats);
    return { candidates, source: 'heuristic' };
  }

  // ---- API key present → use AI ----
  const allCandidates: ReviewCandidate[] = [];
  const chunks = buildChunks(chats);
  let processed = 0;
  let firstError: string | undefined;
  let failedChunks = 0;

  for (const chunk of chunks) {
    const { candidates: chunkCandidates, error } = await analyzeChunk(chunk, settings);

    if (error) {
      failedChunks += 1;
      if (!firstError) firstError = error;
    }

    for (const c of chunkCandidates) {
      allCandidates.push(c);
    }

    processed += chunk.length;
    // ---- Checkpoint: save progress after each chunk ----
    await checkpoint(folderId, allCandidates, processed, chats.length);
  }

  // De-duplicate by chatId (keep highest confidence entry for each chat)
  const deduped = deduplicateCandidates(allCandidates);

  return {
    candidates: deduped,
    // If every chunk failed, this was a heuristic review, not an AI one.
    source: failedChunks === chunks.length ? 'heuristic' : 'ai',
    error: firstError,
    failedChunks,
  };
}

// ---------------------------------------------------------------------------
// Chunk analysis
// ---------------------------------------------------------------------------

async function analyzeChunk(
  chunk: ChatInput[],
  settings: Settings,
): Promise<{ candidates: ReviewCandidate[]; error?: string }> {
  const prompt = buildPrompt(chunk, settings.reviewPrompt);

  try {
    const raw = await callAI(
      settings.apiEndpoint,
      settings.apiKey,
      settings.apiModel,
      [{ role: 'user', content: prompt }],
    );

    const parsed = parseAIResponse(raw);
    return { candidates: normalizeCandidates(parsed, chunk) };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.warn(`[DS-Org] AI chunk analysis failed: ${message}`);
    // Fall back to heuristics so the user still gets a result, but report the
    // failure up so the UI can show the AI never ran.
    return { candidates: runHeuristics(chunk), error: message };
  }
}

// ---------------------------------------------------------------------------
// Prompt building
// ---------------------------------------------------------------------------

/** One chat's rendered prompt line, including its content excerpt if present. */
function formatChat(c: ChatInput, idx: number): string {
  const meta: string[] = [];
  if (c.lastActivity) meta.push(`last activity ${c.lastActivity}`);
  if (typeof c.messageCount === 'number') meta.push(`${c.messageCount} messages`);

  let line = `${idx + 1}. [ID: ${c.id}] "${c.title}"`;
  if (meta.length > 0) line += ` — ${meta.join(', ')}`;
  // The excerpt is what makes enrichment worth doing: a title says "New Chat",
  // the opening exchange says whether anything actually happened.
  if (c.excerpt) line += `\n   Content: ${c.excerpt}`;
  return line;
}

/**
 * Group chats into requests that stay inside CHUNK_MAX_CHARS. A single chat
 * that somehow exceeds the budget still gets its own chunk rather than being
 * dropped.
 */
function buildChunks(chats: ChatInput[]): ChatInput[][] {
  const chunks: ChatInput[][] = [];
  let current: ChatInput[] = [];
  let currentChars = 0;

  for (const chat of chats) {
    const size = formatChat(chat, 0).length;
    const wouldOverflow =
      current.length > 0 &&
      (currentChars + size > CHUNK_MAX_CHARS || current.length >= CHUNK_MAX_CHATS);

    if (wouldOverflow) {
      chunks.push(current);
      current = [];
      currentChars = 0;
    }
    current.push(chat);
    currentChars += size;
  }

  if (current.length > 0) chunks.push(current);
  return chunks;
}

function buildPrompt(chunk: ChatInput[], basePrompt: string): string {
  const chatList = chunk.map(formatChat).join('\n');

  // Replace the placeholder or append the list
  if (basePrompt.includes('{{CHAT_LIST}}')) {
    return basePrompt.replace('{{CHAT_LIST}}', chatList);
  }
  return `${basePrompt}\n\nChats to review:\n${chatList}`;
}

// ---------------------------------------------------------------------------
// Response parsing
// ---------------------------------------------------------------------------

/**
 * Parse the AI response text as a JSON array.
 * Handles markdown code fences and leading/trailing non-JSON text.
 */
function parseAIResponse(raw: string): unknown[] {
  const trimmed = raw.trim();

  // Try direct JSON parse first
  try {
    const parsed = JSON.parse(trimmed);
    if (Array.isArray(parsed)) return parsed;
    return [];
  } catch {
    // Not valid JSON directly - try extracting from markdown code fence
  }

  // Try extracting JSON array from ```json ... ``` block
  const fenceMatch = trimmed.match(/```(?:json)?\s*\n?(\[[\s\S]*?\])\n?\s*```/);
  if (fenceMatch) {
    try {
      const parsed = JSON.parse(fenceMatch[1]);
      if (Array.isArray(parsed)) return parsed;
    } catch {
      // Fall through
    }
  }

  // Last resort: find the first [ and last ] and try that
  const firstBracket = trimmed.indexOf('[');
  const lastBracket = trimmed.lastIndexOf(']');
  if (firstBracket !== -1 && lastBracket > firstBracket) {
    try {
      const extracted = trimmed.slice(firstBracket, lastBracket + 1);
      const parsed = JSON.parse(extracted);
      if (Array.isArray(parsed)) return parsed;
    } catch {
      // Give up
    }
  }

  return [];
}

// ---------------------------------------------------------------------------
// Normalisation
// ---------------------------------------------------------------------------

/**
 * Normalise AI response entries: validate reasons, convert confidence 0–1 → 0–10.
 * Filters out entries that don't match known chats.
 */
function normalizeCandidates(
  entries: unknown[],
  chunk: ChatInput[],
): ReviewCandidate[] {
  const knownIds = new Set(chunk.map((c) => c.id));
  const chatMap = new Map(chunk.map((c) => [c.id, c.title]));
  const results: ReviewCandidate[] = [];

  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') continue;

    const e = entry as Record<string, unknown>;

    const chatId = String(e.id ?? '');
    if (!chatId || !knownIds.has(chatId)) continue;

    const reason = normalizeReason(String(e.reason ?? ''));
    if (!reason) continue;

    // Confidence: AI returns 0–1, we want 0–10
    let confidence = parseConfidence(e.confidence);

    // Clamp to 0–10
    confidence = Math.max(0, Math.min(10, Math.round(confidence)));

    const explanation = String(e.explanation ?? '').slice(0, 500);

    results.push({
      chatId,
      title: chatMap.get(chatId) ?? '',
      reason,
      confidence,
      explanation,
    });
  }

  return results;
}

/**
 * Normalise a reason string to one of the VALID_REASONS values.
 * Accepts partial matches and common typos.
 *
 * Separators are folded to underscores before the non-letter strip, not after:
 * models routinely answer "greeting-only" or "greeting only" instead of the
 * enum spelling, and stripping the separator outright turned those into
 * "greetingonly", which matches nothing - so a perfectly good flag was thrown
 * away along with its confidence.
 */
function normalizeReason(reason: string): string | null {
  const lower = reason
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_')
    .replace(/[^a-z_]/g, '')
    .replace(/^_+|_+$/g, '');

  for (const valid of VALID_REASONS) {
    if (lower === valid) return valid;
  }

  // Too short to fuzzy-match on. Notably "": `valid.includes('')` is true for
  // every entry, so a missing reason used to silently become "inactive".
  if (lower.length < 4) return null;

  // Fuzzy match: check if reason contains a valid value or vice versa
  for (const valid of VALID_REASONS) {
    if (lower.includes(valid) || valid.includes(lower)) return valid;
  }

  return null;
}

/**
 * Parse a confidence value that may be 0–1 (AI) or already 0–10.
 * Scale from 0–1 if the value is ≤ 1.
 */
function parseConfidence(value: unknown): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (isNaN(num)) return 0;
  if (num <= 1) return Math.round(num * 10);
  return num;
}

// ---------------------------------------------------------------------------
// Deduplication
// ---------------------------------------------------------------------------

/**
 * Keep only the highest-confidence entry per chatId.
 */
function deduplicateCandidates(
  candidates: ReviewCandidate[],
): ReviewCandidate[] {
  const best = new Map<string, ReviewCandidate>();

  for (const c of candidates) {
    const existing = best.get(c.chatId);
    if (!existing || c.confidence > existing.confidence) {
      best.set(c.chatId, c);
    }
  }

  return Array.from(best.values()).sort(
    (a, b) => b.confidence - a.confidence,
  );
}

// ---------------------------------------------------------------------------
// Checkpoint
// ---------------------------------------------------------------------------

/**
 * Save progress to storage so the SW can resume if interrupted.
 * Reads the existing session object (keyed by folderId) and updates
 * candidates + checkpoint index.
 */
async function checkpoint(
  folderId: string,
  candidates: ReviewCandidate[],
  processed: number,
  total: number,
): Promise<void> {
  try {
    const session = await getReviewSession(folderId);
    if (!session) return; // session not yet created → nothing to checkpoint

    session.candidates = candidates;
    session.checkpoint = processed;
    await saveReviewSession(session);

    console.log(
      `[DS-Org] Checkpoint saved: ${processed}/${total} chats analyzed, ${candidates.length} candidates found`,
    );
  } catch (err) {
    // Non-fatal - log and continue
    console.warn('[DS-Org] Checkpoint save failed:', err);
  }
}
