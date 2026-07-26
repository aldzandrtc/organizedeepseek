/**
 * sidebar-inject.ts - ISOLATED world
 *
 * Mounts the organizer as an in-flow section inside DeepSeek's left sidebar,
 * directly above the native chat list (the one stable DOM anchor we have - see
 * selector-config.ts). Replaces the old right-edge shadow-DOM panel.
 *
 * Returns the shadow root for the Preact app to render into.
 *
 * Safe to call multiple times - if the host already exists, returns its shadow
 * root. Also provides a re-injection watcher for SPA navigation that may
 * re-mount the chat list container.
 */

import UI_STYLES from '../ui/styles.css';
import type { Settings } from '../shared/types';
import { getSettings } from '../shared/storage';
import { querySelectorFirst } from './selector-config';
import { setPageTheme } from './page-theme';

const HOST_ID = 'ds-org-sidebar-host';

// SIDEBAR_STYLES is injected AFTER UI_STYLES so its :host rule wins and makes
// the host an in-flow block (UI_STYLES' :host has `all: initial` which would
// otherwise collapse it to inline).
const SIDEBAR_STYLES = `
:host {
  all: initial;
  display: block;
  width: 100%;
  /* Same stack DeepSeek renders its sidebar with, so our rows and theirs are
     visually identical rather than a near-miss. */
  font-family: Inter, system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI',
    Roboto, Oxygen, Ubuntu, Cantarell, 'Open Sans', 'Helvetica Neue', sans-serif;
  font-size: 14px;
  color: var(--dso-text);
  line-height: 1.5;
  -webkit-font-smoothing: antialiased;
  -moz-osx-font-smoothing: grayscale;
}

#ds-org-sidebar {
  display: block;
  width: 100%;
}
`;

interface HostWithShadow extends HTMLElement {
  _dsOrgShadow?: ShadowRoot;
}

// ---------------------------------------------------------------------------
// Theme sync
//
// Settings.theme decides: 'dark'/'light' pin the palette, 'auto' follows the
// page. Auto can't read DeepSeek's markup - it has no `.dark` class on <html>,
// it marks the theme with `<body data-ds-dark-theme="dark">`, an attribute just
// as deploy-fragile as the hashed class names in selector-config.ts. So instead
// of matching their markup we measure what actually got painted: the nearest
// ancestor background that isn't fully transparent, reduced to a luminance.
// Either way the result is stamped on our host as data-dso-theme, which is what
// styles.css keys the light token block off. prefers-color-scheme is the
// fallback if nothing paints a background at all.
// ---------------------------------------------------------------------------

/** Mirrors Settings.theme. 'auto' until the stored setting has been read. */
let themePreference: Settings['theme'] = 'auto';

/** Parse a computed rgb()/rgba() colour. Null when absent or fully transparent. */
function parseOpaqueRgb(value: string): [number, number, number] | null {
  const match = value.match(/rgba?\(([^)]+)\)/);
  if (!match) return null;
  const [r, g, b, a = 1] = match[1].split(',').map((part) => parseFloat(part));
  if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) return null;
  if (a === 0) return null;
  return [r, g, b];
}

function detectPageTheme(): 'dark' | 'light' {
  for (let el: Element | null = document.body; el; el = el.parentElement) {
    const rgb = parseOpaqueRgb(getComputedStyle(el).backgroundColor);
    if (!rgb) continue;
    // Rec. 601 luma - ample to tell a dark chrome from a light one.
    const luma = (0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]) / 255;
    return luma < 0.5 ? 'dark' : 'light';
  }
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

/** The palette to paint: the user's choice, or the page's when it's 'auto'. */
function resolveTheme(): 'dark' | 'light' {
  return themePreference === 'auto' ? detectPageTheme() : themePreference;
}

/** Stamp the resolved theme onto the current host, if one is mounted. */
export function applyHostTheme(): void {
  const host = document.getElementById(HOST_ID);
  if (host) host.setAttribute('data-dso-theme', resolveTheme());
}

/**
 * Adopt a new Settings.theme value and repaint - both our section and, when
 * the choice is explicit, DeepSeek's page around it. A light organizer inside
 * a dark page was never what "Light" meant.
 */
export function setThemePreference(theme: Settings['theme']): void {
  themePreference = theme === 'light' || theme === 'dark' ? theme : 'auto';
  setPageTheme(themePreference);
  applyHostTheme();
}

/**
 * Re-stamp the theme when the setting changes or - in 'auto' - when DeepSeek
 * toggles its own. Looks up the host by id on each run so it keeps working
 * across the SPA re-injections above. Returns a teardown function.
 */
export function watchTheme(): () => void {
  const observer = new MutationObserver(applyHostTheme);
  // Attributes only, no subtree - our own host lives under <body>, and watching
  // its subtree would re-trigger on the attribute we just wrote.
  const opts: MutationObserverInit = {
    attributes: true,
    attributeFilter: ['class', 'style', 'data-ds-dark-theme'],
  };
  observer.observe(document.body, opts);
  observer.observe(document.documentElement, opts);

  const media = window.matchMedia('(prefers-color-scheme: dark)');
  media.addEventListener('change', applyHostTheme);

  // Pick up the stored preference, then keep following it. Saving on the
  // options page writes the whole settings object, so the listener below is
  // what makes the Appearance dropdown take effect in an already-open tab.
  getSettings()
    .then((settings) => setThemePreference(settings.theme))
    .catch(() => {
      /* storage unreadable - stay on auto */
    });

  const onStorage = (
    changes: Record<string, chrome.storage.StorageChange>,
    area: string,
  ) => {
    if (area !== 'local') return;
    const change = changes['settings'];
    if (!change) return;
    const next = (change.newValue as Settings | undefined)?.theme;
    if (next) setThemePreference(next);
  };
  chrome.storage.onChanged.addListener(onStorage);

  return () => {
    observer.disconnect();
    media.removeEventListener('change', applyHostTheme);
    chrome.storage.onChanged.removeListener(onStorage);
  };
}

/**
 * Create the shadow-DOM host, inject styles, and insert it as the previous
 * sibling of the chat-list container (so the section appears above the native
 * chat list). Returns the shadow root, or null if the container can't be found.
 */
export function injectSidebar(): ShadowRoot | null {
  const existing = document.getElementById(HOST_ID) as HostWithShadow | null;
  if (existing && existing._dsOrgShadow) {
    return existing._dsOrgShadow;
  }

  const container = querySelectorFirst('chatListContainer');
  if (!container || !container.parentElement) {
    console.warn('[DS Org] sidebar-inject: chat list container not found');
    return null;
  }

  const host = document.createElement('div');
  host.id = HOST_ID;

  let shadow: ShadowRoot;
  try {
    shadow = host.attachShadow({ mode: 'closed' });
  } catch {
    console.error('[DS Org] sidebar-inject: failed to attach shadow DOM');
    return null;
  }

  const style = document.createElement('style');
  // SIDEBAR_STYLES last so its :host overrides UI_STYLES' :host{all:initial}.
  style.textContent = UI_STYLES + '\n' + SIDEBAR_STYLES;
  shadow.appendChild(style);

  const panel = document.createElement('div');
  panel.id = 'ds-org-sidebar';
  shadow.appendChild(panel);

  container.parentElement.insertBefore(host, container);
  (host as HostWithShadow)._dsOrgShadow = shadow;
  applyHostTheme();

  return shadow;
}

/** Retrieve the panel container element inside the sidebar shadow root. */
export function getSidebarContainer(shadowRoot: ShadowRoot): HTMLElement | null {
  return shadowRoot.getElementById('ds-org-sidebar');
}

/**
 * Watch #root for SPA re-mounts of the chat list container. If our host
 * disappears but the container returns, re-inject and call `onReinject` so the
 * caller can re-mount the Preact app into the new shadow root.
 */
export function watchForSidebarReinject(onReinject: () => void): () => void {
  const observer = new MutationObserver(() => {
    const host = document.getElementById(HOST_ID);
    const container = querySelectorFirst('chatListContainer');
    if (container && (!host || !((host as HostWithShadow)._dsOrgShadow))) {
      // Container present but our host is gone (or detached) - re-inject.
      const shadow = injectSidebar();
      if (shadow) onReinject();
    }
  });

  const root = document.querySelector('#root') ?? document.body;
  observer.observe(root, { childList: true, subtree: true });
  return () => observer.disconnect();
}
