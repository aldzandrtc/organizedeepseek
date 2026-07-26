/**
 * selector-config.ts - ISOLATED world
 *
 * CSS selector definitions for DeepSeek Chat DOM elements.
 * Hash-prefixed class names (e.g. `._3098d02`) may change on DeepSeek deploys;
 * structural fallbacks are provided after the primary selector.
 *
 * The page renders a `<ds-virtual-list>` component inside `<div id="root">`.
 * Each chat row is an `<a href="/a/chat/s/{uuid}">` element.
 *
 * runHealthCheck() tests each selector group against the live DOM and logs
 * results, useful for debugging after a DeepSeek deployment.
 */

export const SELECTORS = {
  /** Container holding the chat list rows */
  chatListContainer: [
    'div._3098d02',                                            // current hash
    'div[class]:has(> a[href^="/a/chat/s/"])',                // structural fallback
  ] as const,

  /** Individual chat item anchor elements */
  chatItem: [
    'a[href^="/a/chat/s/"]',                                  // URL pattern - stable
  ] as const,

  /** Title text element inside a chat item */
  chatTitle: [
    'div.c08e6e93',                                            // current hash
    'a[href^="/a/chat/s/"] > div:nth-child(2)',               // structural: after focus-ring
  ] as const,

  /** The virtual-scroll container */
  scrollArea: [
    'div._6d215eb.ds-scroll-area',
  ] as const,

  /** Application root */
  appRoot: [
    '#root',
  ] as const,
} as const;

// ---------------------------------------------------------------------------
// Type helpers
// ---------------------------------------------------------------------------

export type SelectorName = keyof typeof SELECTORS;

export interface HealthCheckResult {
  selector: SelectorName;
  ok: boolean;
  matchedBy: string | null;
}

// ---------------------------------------------------------------------------
// Health check
// ---------------------------------------------------------------------------

/**
 * Test every selector group against the current DOM.
 *
 * Only failures are logged: this runs on every page load now (it used to be
 * behind a "debug mode" checkbox nobody would ever find), and the point is
 * that a DeepSeek deploy which moves the DOM out from under us leaves a clear
 * explanation in the console instead of a silently empty sidebar. Pass
 * `verbose` to log the matches too.
 *
 * Safe to call before the chat list is present - selectors that don't match
 * simply report `ok: false`.
 */
export function runHealthCheck(
  verbose = false,
): Record<SelectorName, HealthCheckResult> {
  const results = {} as Record<SelectorName, HealthCheckResult>;

  for (const [name, selectors] of Object.entries(SELECTORS)) {
    const key = name as SelectorName;
    let matchedBy: string | null = null;

    for (const sel of selectors) {
      try {
        if (document.querySelector(sel)) {
          matchedBy = sel;
          break;
        }
      } catch {
        // Invalid selector syntax - skip and try the next fallback
        continue;
      }
    }

    const ok = matchedBy !== null;
    results[key] = { selector: key, ok, matchedBy };

    if (ok) {
      if (!verbose) continue;
      console.log(
        `[DS Org] Selector "%c${key}%c": OK (matched by "%c${matchedBy}%c")`,
        'font-weight:bold;color:#4caf50',
        '',
        'font-family:monospace;color:#888',
        '',
      );
    } else {
      console.warn(
        `[DS Org] Selector "%c${key}%c": NOT FOUND — tried: %c${selectors.join(', ')}`,
        'font-weight:bold;color:#f44336',
        '',
        'font-family:monospace;color:#ff9800',
      );
    }
  }

  return results;
}

/**
 * Attempt to find the first matching selector for a given group.
 * Returns the raw element or null.
 */
export function querySelectorFirst(
  name: SelectorName,
  parent: ParentNode = document,
): Element | null {
  const selectors = SELECTORS[name];
  for (const sel of selectors) {
    try {
      const el = parent.querySelector(sel);
      if (el) return el;
    } catch {
      continue;
    }
  }
  return null;
}

