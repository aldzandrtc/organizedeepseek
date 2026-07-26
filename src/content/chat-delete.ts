/**
 * chat-delete.ts - ISOLATED world half of the chat-deletion handshake.
 *
 * Erasing a chat is the one destructive thing the organizer does, and it is
 * the only path that leaves DeepSeek's own state changed. The request has to
 * be made from the MAIN world (bearer token in page localStorage), so this
 * module owns the postMessage round-trip: send DELETE_CHATS, wait for
 * CHATS_DELETED, hand the per-chat outcomes back to the caller.
 *
 * Lives apart from content/main.ts so UI components can import it without
 * pulling the content-script bootstrap (and its `import App from '../ui/app'`)
 * into a cycle.
 */

const ORIGIN_LOCK = 'https://chat.deepseek.com';
const INTERCEPTOR_SOURCE = 'deepseek-org-interceptor';

/**
 * Deletes go out in batches rather than one giant request. The MAIN world
 * answers once per batch, so a stall costs only that batch: with a single
 * request covering hundreds of chats, one timeout would report every chat as
 * failed even though the server had already deleted most of them - and we'd
 * then keep local records for chats that no longer exist.
 */
const BATCH_SIZE = 20;
/** ~250ms per chat in the MAIN world, so a batch of 20 needs ~5s. */
const BATCH_TIMEOUT = 60_000;

export interface DeleteOutcome {
  chatId: string;
  ok: boolean;
  error?: string;
}

export interface DeleteResult {
  deleted: string[];
  failed: DeleteOutcome[];
}

let requestSeq = 0;
const pending = new Map<string, (outcomes: DeleteOutcome[]) => void>();
let listening = false;

/** Register the CHATS_DELETED listener. Idempotent; called from init. */
export function startChatDeleteListener(): void {
  if (listening) return;
  listening = true;

  window.addEventListener('message', (event: MessageEvent) => {
    if (event.origin !== ORIGIN_LOCK) return;
    if (event.source !== window) return;

    const data = event.data as Record<string, unknown> | undefined;
    if (!data || data.source !== INTERCEPTOR_SOURCE) return;
    if (data.type !== 'CHATS_DELETED') return;

    const requestId = data.requestId;
    if (typeof requestId !== 'string') return;

    const resolve = pending.get(requestId);
    if (!resolve) return;
    pending.delete(requestId);
    resolve(Array.isArray(data.outcomes) ? (data.outcomes as DeleteOutcome[]) : []);
  });
}

/** Send one batch and wait for its outcomes. Never rejects. */
function deleteBatch(chatIds: string[]): Promise<DeleteOutcome[]> {
  return new Promise<DeleteOutcome[]>((resolve) => {
    const requestId = `del-${Date.now()}-${++requestSeq}`;

    const timer = setTimeout(() => {
      if (pending.delete(requestId)) {
        console.error('[DS Org] Delete batch timed out — MAIN world silent.');
        resolve(
          chatIds.map((chatId) => ({
            chatId,
            ok: false,
            error: 'Timed out waiting for DeepSeek',
          })),
        );
      }
    }, BATCH_TIMEOUT);

    pending.set(requestId, (rows) => {
      clearTimeout(timer);
      resolve(rows);
    });

    window.postMessage(
      { source: 'ds-org-iso', type: 'DELETE_CHATS', chatIds, requestId },
      ORIGIN_LOCK,
    );
  });
}

/**
 * Delete chats from DeepSeek. Resolves with what actually happened per chat -
 * callers must only forget the ids in `deleted`, because a chat that failed to
 * delete is still there and still needs its folder mapping.
 *
 * `onProgress` fires after each batch so a long erase can show its progress
 * rather than looking hung.
 */
export async function deleteChats(
  chatIds: string[],
  onProgress?: (done: number, total: number) => void,
): Promise<DeleteResult> {
  if (chatIds.length === 0) return { deleted: [], failed: [] };

  // A caller that never ran init would otherwise hang until the timeout.
  startChatDeleteListener();

  const outcomes: DeleteOutcome[] = [];
  for (let i = 0; i < chatIds.length; i += BATCH_SIZE) {
    const batch = chatIds.slice(i, i + BATCH_SIZE);
    outcomes.push(...(await deleteBatch(batch)));
    onProgress?.(Math.min(i + BATCH_SIZE, chatIds.length), chatIds.length);
  }

  // Anything the MAIN world didn't report on counts as a failure: silence is
  // not confirmation, and this decides what gets erased from local storage.
  const reported = new Set(outcomes.map((o) => o.chatId));
  const missing: DeleteOutcome[] = chatIds
    .filter((id) => !reported.has(id))
    .map((chatId) => ({ chatId, ok: false, error: 'No response for this chat' }));

  return {
    deleted: outcomes.filter((o) => o.ok).map((o) => o.chatId),
    failed: [...outcomes.filter((o) => !o.ok), ...missing],
  };
}
