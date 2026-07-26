/**
 * chat-dom.ts - ISOLATED world helpers for reading DeepSeek chat rows.
 *
 * Shared by dom-watcher (title discovery) and native-list-filter (folder/search
 * filtering of the native chat list). Keeps the chat-id regex in one place.
 */

export const CHAT_HREF_RE = /\/a\/chat\/s\/([a-f0-9-]+)/i;

/** Extract the chat session id from a `/a/chat/s/{uuid}` href string. */
export function getChatIdFromHref(href: string | null | undefined): string | null {
  if (!href) return null;
  const m = href.match(CHAT_HREF_RE);
  return m ? m[1] : null;
}

/** Iterate every chat anchor under `root` (default: document). */
export function forEachChatAnchor(
  fn: (anchor: HTMLAnchorElement, chatId: string) => void,
  root: ParentNode = document,
): void {
  const anchors = root.querySelectorAll('a[href^="/a/chat/s/"]');
  for (const a of Array.from(anchors)) {
    const id = getChatIdFromHref((a as HTMLAnchorElement).getAttribute('href'));
    if (id) fn(a as HTMLAnchorElement, id);
  }
}
