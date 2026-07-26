// popup/main.ts - Browser action popup for DeepSeek Chat Organizer

import { getSettings } from '../shared/storage';
import type { Settings } from '../shared/types';

/** Read from the manifest so the footer can't drift from the real version. */
const EXT_VERSION = chrome.runtime.getManifest().version;

/** Paint the popup in the theme the user picked (see popup/styles.css). */
function applyTheme(theme: Settings['theme']): void {
  const resolved =
    theme === 'dark' || theme === 'light'
      ? theme
      : window.matchMedia('(prefers-color-scheme: light)').matches
        ? 'light'
        : 'dark';
  document.documentElement.setAttribute('data-theme', resolved);
}

interface StorageCounts {
  folderCount: number;
  chatCount: number;
  /** Chats the AI filed into the "useless" folder (hidden, never deleted). */
  uselessCount: number;
}

async function getCounts(): Promise<StorageCounts> {
  const settings = await getSettings();
  applyTheme(settings.theme);

  // We need an accountId to read scoped data. Try a common approach:
  // read all storage keys to discover accountIds, or fall back to empty.
  const all = await chrome.storage.local.get(null);

  const folderKeys = Object.keys(all).filter(k => k.startsWith('folders:'));
  const snapshotKeys = Object.keys(all).filter(k => k.startsWith('chatSnapshots:'));

  let folderCount = 0;
  let chatCount = 0;
  let uselessCount = 0;

  // Ids of every account's "useless" folder, so the mapping scan below can tell
  // a filed chat from one sitting in an ordinary user folder.
  const uselessIds = new Set<string>();
  for (const k of folderKeys) {
    const folders = all[k];
    if (!Array.isArray(folders)) continue;
    for (const f of folders as { id?: string; kind?: string }[]) {
      if (f?.kind === 'useless' && f.id) uselessIds.add(f.id);
      else folderCount += 1; // the managed bucket isn't a folder the user made
    }
  }

  for (const k of snapshotKeys) {
    const snapshots = all[k];
    if (snapshots && typeof snapshots === 'object') {
      chatCount += Object.keys(snapshots).length;
    }
  }

  for (const k of Object.keys(all).filter(k => k.startsWith('chatFolders:'))) {
    const mapping = all[k];
    if (!mapping || typeof mapping !== 'object') continue;
    for (const folderId of Object.values(mapping as Record<string, string | null>)) {
      if (folderId && uselessIds.has(folderId)) uselessCount += 1;
    }
  }

  return { folderCount, chatCount, uselessCount };
}

function openDeepSeek(): void {
  chrome.tabs.query({ url: '*://chat.deepseek.com/*' }, (tabs) => {
    if (tabs.length > 0 && typeof tabs[0].id === 'number') {
      chrome.tabs.update(tabs[0].id, { active: true });
      if (tabs[0].windowId !== undefined) {
        chrome.windows.update(tabs[0].windowId, { focused: true });
      }
    } else {
      chrome.tabs.create({ url: 'https://chat.deepseek.com' });
    }
  });
}

function openSettings(): void {
  chrome.runtime.openOptionsPage();
}

function renderApp(counts: StorageCounts): void {
  const app = document.getElementById('app')!;

  app.innerHTML = `
    <div class="header">
      <span class="header-icon">&#x1F50D;</span>
      <h1>DeepSeek Chat Organizer</h1>
    </div>
    <div class="stats">
      <div class="stat-row">
        <span class="stat-label">&#x1F4C1; Folders</span>
        <span class="stat-value">${counts.folderCount}</span>
      </div>
      <div class="stat-row">
        <span class="stat-label">&#x1F4AC; Chats tracked</span>
        <span class="stat-value">${counts.chatCount}</span>
      </div>
      <div class="stat-row">
        <span class="stat-label">&#x1F5C3;&#xFE0F; Filed as useless</span>
        <span class="stat-value">${counts.uselessCount}</span>
      </div>
    </div>
    <div class="actions">
      <button class="btn btn-primary" id="openDeepSeekBtn">&#x1F4AC; Open DeepSeek</button>
      <button class="btn btn-secondary" id="settingsBtn">&#x2699;&#xFE0F; Settings</button>
    </div>
    <div class="footer">v${EXT_VERSION}</div>
  `;

  document.getElementById('openDeepSeekBtn')!.addEventListener('click', openDeepSeek);
  document.getElementById('settingsBtn')!.addEventListener('click', openSettings);
}

async function init(): Promise<void> {
  try {
    const counts = await getCounts();
    renderApp(counts);
  } catch (err) {
    // If storage fails, render with zeros
    renderApp({ folderCount: 0, chatCount: 0, uselessCount: 0 });
  }
}

init();
