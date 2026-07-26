/**
 * local-heuristics.ts - Offline (no API key) chat review analysis
 *
 * Flags chats based on deterministic rules:
 *   - "New Chat" / "Untitled" auto-generated titles
 *   - No activity in >90 days
 *   - Very short titles (<4 characters)
 *   - Duplicate titles (keeps the most recent, flags the rest)
 *
 * Each flag maps to one of VALID_REASONS with a confidence score 4–8.
 * Results sorted descending by confidence so the most actionable appear first.
 */

import type { ReviewCandidate, ChatInput } from '../shared/types';
import { VALID_REASONS } from '../shared/constants';

/** A conversation this short is a greeting or a false start, not work. */
const STUB_MESSAGE_COUNT = 2;
const STUB_TOTAL_CHARS = 200;

/**
 * True when message content shows real work happened. Used to veto the
 * title-only rules, which can't tell a throwaway from a long conversation
 * that merely got a bad auto-title. Chats without content return false, so
 * behaviour is unchanged for them.
 */
function isSubstantial(chat: ChatInput): boolean {
  return (chat.messageCount ?? 0) > 4 || (chat.totalChars ?? 0) > 1500;
}

export function runHeuristics(
  chats: ChatInput[],
): ReviewCandidate[] {
  if (chats.length === 0) return [];

  const candidates: ReviewCandidate[] = [];
  const titleCount = new Map<string, number>();

  // First pass: count title occurrences for duplicate detection
  for (const chat of chats) {
    const normalized = normalizeTitle(chat.title);
    titleCount.set(normalized, (titleCount.get(normalized) ?? 0) + 1);
  }

  const seenTitles = new Map<string, string>(); // normalized → id of first seen

  for (const chat of chats) {
    const title = chat.title ?? '';
    const normalized = normalizeTitle(title);

    // ---- Determine the best reason for this chat ----
    let reason: string | null = null;
    let confidence = 0;
    let explanation = '';

    // 1. "New Chat" auto-generated title (highest priority)
    if (isNewChat(title)) {
      reason = 'greeting_only';
      confidence = 8;
      explanation =
        'Auto-generated title "New Chat" — likely an abandoned or test conversation.';
    }

    // 2. "Untitled" auto-generated title
    if (!reason && isUntitled(title)) {
      reason = 'greeting_only';
      confidence = 7;
      explanation =
        'Auto-generated title "Untitled" — conversation was never named.';
    }

    // 3. Inactive for >90 days (but only if title doesn't already flag it)
    if (!reason && isInactive(chat.lastActivity)) {
      reason = 'inactive';
      confidence = 6;
      explanation = formatInactiveExplanation(chat.lastActivity);
    }

    // 4. Barely-started conversation. Checked before the title rules below
    //    because actual message counts beat guessing from a title: a 3-char
    //    title on a 40-message chat is not throwaway, and this is the signal
    //    that says so. Only applies to chats that were content-enriched.
    if (
      !reason &&
      typeof chat.messageCount === 'number' &&
      chat.messageCount <= STUB_MESSAGE_COUNT &&
      (chat.totalChars ?? 0) < STUB_TOTAL_CHARS
    ) {
      reason = 'very_short';
      confidence = 8;
      explanation = `Only ${chat.messageCount} message${
        chat.messageCount === 1 ? '' : 's'
      } totalling ${chat.totalChars ?? 0} characters — abandoned almost immediately.`;
    }

    // 5. Very short title (<4 chars, not already caught by above). Skipped
    //    when content says the chat is substantial.
    if (
      !reason &&
      title.length > 0 &&
      title.length < 4 &&
      !isSubstantial(chat)
    ) {
      reason = 'low_value';
      confidence = 5;
      explanation = `Title "${title}" is very short (${title.length} chars) — likely a throwaway query.`;
    }

    // 6. Duplicate title (keep most recent, flag older copies)
    if (!reason && !isSubstantial(chat) && titleCount.get(normalized)! > 1) {
      const firstId = seenTitles.get(normalized);
      if (firstId !== undefined && firstId !== chat.id) {
        const firstChat = chats.find((c) => c.id === firstId);
        if (
          !firstChat ||
          isMoreRecent(chat.lastActivity, firstChat.lastActivity)
        ) {
          // This chat is the more recent one → skip (keep the old one flagged instead)
          continue;
        }
        reason = 'duplicate';
        confidence = 4;
        explanation = `Duplicate title "${title}" — same topic as another conversation.`;
      }
    }

    // Track the first occurrence of this title for duplicate detection
    if (normalized && !seenTitles.has(normalized)) {
      seenTitles.set(normalized, chat.id);
    }

    if (reason) {
      candidates.push({
        chatId: chat.id,
        title,
        reason,
        confidence,
        explanation,
      });
    }
  }

  // Sort descending by confidence
  candidates.sort((a, b) => b.confidence - a.confidence);

  return candidates;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const NEW_CHAT_RE = /^new\s*chat$/i;
const UNTITLED_RE = /^untitled$/i;

function isNewChat(title: string): boolean {
  return NEW_CHAT_RE.test(title.trim());
}

function isUntitled(title: string): boolean {
  return UNTITLED_RE.test(title.trim());
}

/** 90 days in milliseconds */
const INACTIVE_MS = 90 * 24 * 60 * 60 * 1000;

function isInactive(lastActivity: string | null | undefined): boolean {
  if (!lastActivity) return true; // no date → assume very old
  const age = Date.now() - new Date(lastActivity).getTime();
  return age > INACTIVE_MS;
}

function formatInactiveExplanation(
  lastActivity: string | null | undefined,
): string {
  if (!lastActivity) return 'No recorded activity — chat may be abandoned.';
  const days = Math.floor(
    (Date.now() - new Date(lastActivity).getTime()) / 86_400_000,
  );
  return `No activity in ${days} days — likely abandoned.`;
}

/** Normalize a title for duplicate comparison (lowercase, trimmed). */
function normalizeTitle(title: string): string {
  return title.trim().toLowerCase();
}

/** Compare two ISO dates; return true if `a` is more recent than `b`. */
function isMoreRecent(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  if (!a && !b) return false;
  if (!a) return false;
  if (!b) return true;
  return new Date(a).getTime() > new Date(b).getTime();
}
