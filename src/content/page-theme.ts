/**
 * page-theme.ts - ISOLATED world
 *
 * Drives DeepSeek's own light/dark theme from the extension's Appearance
 * setting. Picking "Light" that only repainted the organizer's own section left
 * a light panel sitting in a dark page, which is worse than not offering the
 * setting at all.
 *
 * Two mechanisms, because either alone is incomplete:
 *
 *  1. The `data-ds-dark-theme` attribute on <body> - what DeepSeek's stylesheet
 *     keys off, so writing it repaints immediately. Their app rewrites the
 *     attribute on its own re-renders, so an observer puts it back.
 *  2. Whatever localStorage key their app persists the choice in. That's what
 *     survives a reload, and it's discovered rather than hard-coded: the scan
 *     below only touches keys whose *name* looks theme-related and whose
 *     *value* is already a theme word, so a wrong guess can't corrupt anything.
 *
 * Both are DeepSeek's private markup and may change on a deploy. Nothing here
 * throws if that happens - the setting simply stops reaching the page, and
 * `probePageTheme()` reports it for the health check.
 */

const THEME_ATTR = 'data-ds-dark-theme';

/** Keys whose *name* suggests a theme preference. */
const THEME_KEY_RE = /theme|appearance|color[-_]?scheme|dark[-_]?mode/i;

/** Values a theme preference is allowed to hold - anything else is left alone. */
const THEME_VALUE_RE = /^(dark|light|system|auto)$/i;

/** Field names inside a JSON-wrapped preference that may hold the theme word. */
const FIELD_RE = /^(value|theme|mode|colou?rScheme|appearance|dark[-_]?mode)$/i;

/** How deep to look inside a wrapper. Enough for the `{state:{theme}}` shape
 *  that persisted-store libraries produce, without walking a whole cache. */
const MAX_DEPTH = 4;

type Resolved = 'dark' | 'light';

/** null = "follow the page", i.e. don't touch it at all. */
let enforced: Resolved | null = null;
let observer: MutationObserver | null = null;

// ---------------------------------------------------------------------------
// The attribute
// ---------------------------------------------------------------------------

function writeAttribute(theme: Resolved): void {
  const body = document.body;
  if (!body) return;
  if (body.getAttribute(THEME_ATTR) === theme) return;
  body.setAttribute(THEME_ATTR, theme);
}

/**
 * Put the attribute back when DeepSeek's app overwrites it. Attribute-filtered
 * and value-compared, so our own write doesn't re-enter this in a loop.
 */
function startEnforcing(): void {
  if (observer || !document.body) return;
  observer = new MutationObserver(() => {
    if (enforced) writeAttribute(enforced);
  });
  observer.observe(document.body, {
    attributes: true,
    attributeFilter: [THEME_ATTR, 'class'],
  });
}

function stopEnforcing(): void {
  observer?.disconnect();
  observer = null;
}

// ---------------------------------------------------------------------------
// The stored preference
// ---------------------------------------------------------------------------

/**
 * Rewrite theme fields inside a parsed value, in place. Both guards have to
 * hold - the field is named like a theme setting *and* already holds a theme
 * word - so a wrapper full of unrelated data is walked and left alone.
 */
function rewriteFields(node: unknown, theme: Resolved, depth: number): boolean {
  if (depth > MAX_DEPTH || !node || typeof node !== 'object') return false;

  let touched = false;
  for (const [field, current] of Object.entries(node as Record<string, unknown>)) {
    if (
      typeof current === 'string' &&
      FIELD_RE.test(field) &&
      THEME_VALUE_RE.test(current.trim())
    ) {
      (node as Record<string, unknown>)[field] = theme;
      touched = true;
    } else if (current && typeof current === 'object') {
      touched = rewriteFields(current, theme, depth + 1) || touched;
    }
  }
  return touched;
}

/** Rewrite a stored value, preserving whatever shape it was in. */
function rewriteStoredValue(raw: string, theme: Resolved): string | null {
  if (THEME_VALUE_RE.test(raw.trim())) return theme;

  try {
    const parsed = JSON.parse(raw);
    if (typeof parsed === 'string') {
      return THEME_VALUE_RE.test(parsed.trim()) ? JSON.stringify(theme) : null;
    }
    if (rewriteFields(parsed, theme, 0)) return JSON.stringify(parsed);
  } catch {
    // Not JSON, and not a bare theme word - not ours to touch.
  }
  return null;
}

/**
 * Persist the choice into DeepSeek's own preference so a reload keeps it.
 * Returns the keys it updated (empty when their scheme doesn't match any of
 * the shapes above, which is a no-op rather than an error).
 */
function persistToPageStorage(theme: Resolved): string[] {
  const updated: string[] = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key || !THEME_KEY_RE.test(key)) continue;

      const raw = localStorage.getItem(key);
      if (raw === null) continue;

      const next = rewriteStoredValue(raw, theme);
      if (next !== null && next !== raw) {
        localStorage.setItem(key, next);
        updated.push(key);
      }
    }
  } catch {
    // localStorage blocked - the attribute write above still repaints the page
  }
  return updated;
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Apply the extension's Appearance setting to DeepSeek's page.
 *
 * 'auto' releases the page entirely: the organizer follows whatever theme
 * DeepSeek is in and never writes to it, which is the right behaviour for a
 * user who manages the theme from DeepSeek's own settings.
 */
export function setPageTheme(theme: 'dark' | 'light' | 'auto'): void {
  if (theme !== 'dark' && theme !== 'light') {
    enforced = null;
    stopEnforcing();
    return;
  }

  const first = enforced !== theme;
  enforced = theme;
  writeAttribute(theme);
  startEnforcing();

  if (first) {
    const keys = persistToPageStorage(theme);
    console.log(
      `[DS Org] Page theme set to ${theme}` +
        (keys.length > 0 ? ` (persisted to ${keys.join(', ')})` : ' (session only)'),
    );
  }
}

/**
 * Whether DeepSeek still marks its theme the way we expect. Used by the
 * selector health check - if this goes false after a DeepSeek deploy, the
 * Appearance setting has stopped reaching the page and that is worth knowing.
 */
export function probePageTheme(): { ok: boolean; value: string | null } {
  const value = document.body?.getAttribute(THEME_ATTR) ?? null;
  return { ok: value !== null, value };
}
