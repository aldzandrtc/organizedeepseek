// options/main.ts - Full settings page for DeepSeek Chat Organizer

import { h, render } from 'preact';
import { getSettings, saveSettings } from '../shared/storage';
import { DEFAULT_SETTINGS } from '../shared/constants';
import { exportData, downloadJSON, importData, pickJSONFile } from '../shared/export-import';
import type { Settings } from '../shared/types';
import type { MessageToSW } from '../shared/types';
import OptionsApp from './app';
import UI_STYLES from '../ui/styles.css';

// --- DOM refs ---

function $<T extends HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

interface FormElements {
  apiEndpoint: HTMLInputElement;
  apiModel: HTMLSelectElement;
  apiKey: HTMLInputElement;
  reviewPrompt: HTMLTextAreaElement;
  uselessConfidenceThreshold: HTMLInputElement;
  theme: HTMLSelectElement;
}

function getForm(): FormElements {
  return {
    apiEndpoint: $<HTMLInputElement>('apiEndpoint'),
    apiModel: $<HTMLSelectElement>('apiModel'),
    apiKey: $<HTMLInputElement>('apiKey'),
    reviewPrompt: $<HTMLTextAreaElement>('reviewPrompt'),
    uselessConfidenceThreshold: $<HTMLInputElement>('uselessConfidenceThreshold'),
    theme: $<HTMLSelectElement>('theme'),
  };
}

/**
 * Parse the auto-file threshold, clamped to 0–10. Not `parseInt(...) || default`
 * like the fields above: 0 is a legitimate value here (file every flag) and
 * would be swallowed by the falsy check.
 */
function readThreshold(raw: string): number {
  const n = parseInt(raw, 10);
  if (!Number.isFinite(n)) return DEFAULT_SETTINGS.uselessConfidenceThreshold;
  return Math.max(0, Math.min(10, n));
}

/**
 * The settings last read from storage. Kept so readForm() can carry through
 * the fields this page has no control over - it used to hard-code
 * `onboardingDismissed: false`, which made every save re-open the onboarding
 * banner in the sidebar.
 */
let loadedSettings: Settings = { ...DEFAULT_SETTINGS };

// ---------------------------------------------------------------------------
// Theme
//
// Settings.theme drives two surfaces here: this page (data-theme on <html>,
// see options/styles.css) and the shadow host holding the AI Review view
// (data-dso-theme, see ui/styles.css). Previously it drove neither, so the
// Appearance dropdown saved a value that nothing ever read.
// ---------------------------------------------------------------------------

function resolveTheme(theme: Settings['theme']): 'dark' | 'light' {
  if (theme === 'dark' || theme === 'light') return theme;
  return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
}

function applyTheme(theme: Settings['theme']): void {
  const resolved = resolveTheme(theme);
  document.documentElement.setAttribute('data-theme', resolved);
  document.getElementById('organizerMount')?.setAttribute('data-dso-theme', resolved);
}

function readForm(): Settings {
  const f = getForm();
  return {
    ...loadedSettings,
    apiKey: f.apiKey.value,
    apiEndpoint: f.apiEndpoint.value,
    apiModel: f.apiModel.value,
    reviewPrompt: f.reviewPrompt.value,
    uselessConfidenceThreshold: readThreshold(f.uselessConfidenceThreshold.value),
    theme: f.theme.value as Settings['theme'],
  };
}

// --- Toast ---

let toastTimer: ReturnType<typeof setTimeout> | null = null;

function showToast(message: string, type: 'success' | 'error' | 'info' = 'info', duration = 3000): void {
  const toast = $<HTMLDivElement>('toast');
  toast.textContent = message;
  toast.className = `toast ${type}`;
  toast.classList.remove('hidden');

  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toast.classList.add('hidden');
  }, duration);
}

// --- Test Connection ---

async function testConnection(): Promise<void> {
  const f = getForm();
  const btn = $<HTMLButtonElement>('testConnBtn');
  const statusEl = $<HTMLDivElement>('testConnStatus');

  const endpoint = f.apiEndpoint.value.trim();
  const key = f.apiKey.value.trim();
  const model = f.apiModel.value;

  if (!endpoint) {
    statusEl.textContent = 'Please enter an API endpoint.';
    statusEl.className = 'conn-status conn-error';
    return;
  }

  if (!key) {
    statusEl.textContent = 'Please enter an API key.';
    statusEl.className = 'conn-status conn-error';
    return;
  }

  // Show spinner
  btn.disabled = true;
  btn.innerHTML = '<span class="spinner"></span> Testing...';
  statusEl.textContent = '';
  statusEl.className = 'conn-status';

  try {
    const msg: MessageToSW = { type: 'TEST_API_CONNECTION', endpoint, key, model };
    const response = await chrome.runtime.sendMessage(msg) as { ok: boolean; error?: string };

    if (response.ok) {
      statusEl.textContent = 'Connection successful!';
      statusEl.className = 'conn-status conn-success';
    } else {
      statusEl.textContent = response.error || 'Connection failed.';
      statusEl.className = 'conn-status conn-error';
    }
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    statusEl.textContent = `Error: ${msg}`;
    statusEl.className = 'conn-status conn-error';
  } finally {
    btn.disabled = false;
    btn.textContent = 'Test Connection';
  }
}

// --- Import ---

async function handleImport(): Promise<void> {
  try {
    const json = await pickJSONFile();
    const modeRadios = document.querySelectorAll<HTMLInputElement>('input[name="importMode"]');
    let mode: 'merge' | 'replace' = 'merge';
    for (const radio of modeRadios) {
      if (radio.checked) {
        mode = radio.value as 'merge' | 'replace';
        break;
      }
    }

    const result = await importData(json, mode);
    if (result.success) {
      showToast('Data imported successfully.', 'success');
    } else {
      showToast(result.error || 'Import failed.', 'error');
    }
  } catch (err: unknown) {
    if (err instanceof Error && err.message === 'No file selected') {
      // User cancelled
      return;
    }
    showToast('Import cancelled or failed.', 'error');
  }
}

// --- Export ---

async function handleExport(): Promise<void> {
  try {
    const data = await exportData();
    const filename = `deepseek-organizer-export-${new Date().toISOString().slice(0, 10)}.json`;
    downloadJSON(data, filename);
    showToast('Data exported successfully.', 'success');
  } catch (err: unknown) {
    showToast('Export failed.', 'error');
  }
}

// --- Save ---

async function handleSave(): Promise<void> {
  try {
    const settings = readForm();
    await saveSettings(settings);
    loadedSettings = settings;
    applyTheme(settings.theme);
    showToast('Settings saved successfully.', 'success');
  } catch (err: unknown) {
    showToast('Failed to save settings.', 'error');
  }
}

// --- Populate form from settings ---

function populateForm(settings: Settings): void {
  loadedSettings = settings;
  const f = getForm();
  f.apiEndpoint.value = settings.apiEndpoint;
  f.apiModel.value = settings.apiModel;
  f.apiKey.value = settings.apiKey;
  f.reviewPrompt.value = settings.reviewPrompt;
  f.uselessConfidenceThreshold.value = String(settings.uselessConfidenceThreshold);
  f.theme.value = settings.theme;
  applyTheme(settings.theme);
}

// --- Reset prompt to default ---

function resetPrompt(): void {
  getForm().reviewPrompt.value = DEFAULT_SETTINGS.reviewPrompt;
  showToast('Review prompt reset to default.', 'info');
}

// --- Toggle API key visibility ---

function toggleApiKeyVisibility(): void {
  const f = getForm();
  const btn = $<HTMLButtonElement>('toggleKeyBtn');
  if (f.apiKey.type === 'password') {
    f.apiKey.type = 'text';
    btn.textContent = 'Hide';
  } else {
    f.apiKey.type = 'password';
    btn.textContent = 'Show';
  }
}

// --- Build the settings UI ---

function renderApp(): void {
  const app = $<HTMLDivElement>('app');

  app.innerHTML = `
    <div class="tab-bar" role="tablist" aria-label="Options sections">
      <button class="tab-btn tab-btn--active" data-view="settings" role="tab">Settings</button>
      <button class="tab-btn" data-view="review" role="tab">AI Review</button>
    </div>

    <div id="settingsView">
    <div class="page-title">
      <span style="font-size:24px">&#x2699;&#xFE0F;</span>
      <h1>DeepSeek Chat Organizer &mdash; Settings</h1>
    </div>

    <!-- AI Review Section -->
    <div class="section">
      <div class="section-title">AI Review</div>

      <div class="form-group">
        <label for="apiEndpoint">API Endpoint</label>
        <input type="url" id="apiEndpoint" placeholder="https://api.deepseek.com/v1" />
      </div>

      <div class="form-group">
        <label for="apiModel">Model</label>
        <select id="apiModel">
          <option value="deepseek-v4-pro">deepseek-v4-pro</option>
          <option value="deepseek-v4-flash">deepseek-v4-flash (faster, cheaper)</option>
        </select>
        <div class="hint">
          The API rejects retired names such as <code>deepseek-chat</code> with a
          400. If you saved one earlier, re-pick a model here and save.
        </div>
      </div>

      <div class="form-group">
        <label for="apiKey">API Key</label>
        <div class="inline-group">
          <input type="password" id="apiKey" placeholder="sk-..." autocomplete="off" />
          <button class="btn btn-icon btn-sm" id="toggleKeyBtn">Show</button>
        </div>
      </div>

      <div class="form-group">
        <button class="btn btn-secondary" id="testConnBtn">Test Connection</button>
        <div id="testConnStatus" class="conn-status"></div>
      </div>

      <div class="form-group">
        <label for="reviewPrompt">Review Prompt (customizable)</label>
        <textarea id="reviewPrompt" rows="8"></textarea>
        <div class="hint">Use <code>{{CHAT_LIST}}</code> as a placeholder for the chat list.</div>
      </div>

      <div class="form-group">
        <button class="btn btn-danger btn-sm" id="resetPromptBtn">Reset to Default</button>
      </div>

      <div class="form-group">
        <label for="uselessConfidenceThreshold">Auto-file confidence (0–10)</label>
        <input type="number" id="uselessConfidenceThreshold" min="0" max="10" />
        <div class="hint">
          Flags at or above this confidence are filed into the <code>useless</code>
          folder automatically. Lower-confidence flags wait for you to approve them.
          Nothing is ever deleted — filed chats just leave the All Chats view.
        </div>
      </div>
    </div>

    <!-- Appearance Section -->
    <div class="section">
      <div class="section-title">Appearance</div>

      <div class="form-group">
        <label for="theme">Theme</label>
        <select id="theme">
          <option value="auto">Auto (match DeepSeek)</option>
          <option value="dark">Dark</option>
          <option value="light">Light</option>
        </select>
        <div class="hint">
          <code>Dark</code> and <code>Light</code> switch DeepSeek's page too,
          and keep it there. <code>Auto</code> hands control back to DeepSeek and
          simply follows whichever theme the page is painted in.
        </div>
      </div>
    </div>

    <!-- Data Section -->
    <div class="section">
      <div class="section-title">Data</div>

      <div class="data-actions">
        <button class="btn btn-secondary" id="exportBtn">Export Data</button>
        <button class="btn btn-secondary" id="importBtn">Import Data</button>
      </div>

      <div id="importOptions" class="import-mode-group" style="display:none">
        <label>
          <input type="radio" name="importMode" value="merge" checked /> Merge
        </label>
        <label>
          <input type="radio" name="importMode" value="replace" /> Replace
        </label>
        <div class="import-confirm-row">
          <button class="btn btn-primary btn-sm" id="confirmImportBtn">Confirm Import</button>
          <button class="btn btn-secondary btn-sm" id="cancelImportBtn">Cancel</button>
        </div>
      </div>
    </div>

    <!-- Save -->
    <div class="save-row">
      <button class="btn btn-primary" id="saveBtn">Save Settings</button>
    </div>
    </div><!-- /#settingsView -->

    <div id="organizerMount" class="organizer-mount" hidden></div>
  `;

  // --- Wire up event listeners ---

  // When user clicks the initial "Import Data" button, show the mode selector
  $<HTMLButtonElement>('importBtn').addEventListener('click', () => {
    const importOptions = $<HTMLDivElement>('importOptions');
    importOptions.style.display = importOptions.style.display === 'none' ? 'flex' : 'none';
  });

  $<HTMLButtonElement>('confirmImportBtn').addEventListener('click', () => {
    handleImport();
    $<HTMLDivElement>('importOptions').style.display = 'none';
  });

  $<HTMLButtonElement>('cancelImportBtn').addEventListener('click', () => {
    $<HTMLDivElement>('importOptions').style.display = 'none';
  });

  $<HTMLButtonElement>('exportBtn').addEventListener('click', handleExport);
  $<HTMLButtonElement>('saveBtn').addEventListener('click', handleSave);
  $<HTMLButtonElement>('testConnBtn').addEventListener('click', testConnection);
  $<HTMLButtonElement>('resetPromptBtn').addEventListener('click', resetPrompt);
  $<HTMLButtonElement>('toggleKeyBtn').addEventListener('click', toggleApiKeyVisibility);

  // Repaint as soon as the dropdown moves, before the save - a theme picker
  // that only takes effect after "Save Settings" reads as a broken one.
  $<HTMLSelectElement>('theme').addEventListener('change', () => {
    applyTheme(getForm().theme.value as Settings['theme']);
  });

  // Keep 'auto' honest when the OS flips.
  window
    .matchMedia('(prefers-color-scheme: light)')
    .addEventListener('change', () => {
      applyTheme(getForm().theme.value as Settings['theme']);
    });

  // --- Tab switching + organizer (Pending / Review) shadow-DOM mount ---
  // Mounted before the settings load so applyTheme() can find #organizerMount.
  mountOrganizerTabs();

  // Load current settings
  getSettings().then(settings => {
    populateForm(settings);
  }).catch(() => {
    populateForm(DEFAULT_SETTINGS);
  });
}

/** Mount the Pending/Review Preact views in a shadow host (so dso styles apply). */
function mountOrganizerTabs(): void {
  const mount = document.getElementById('organizerMount');
  if (!mount) return;

  // Create a shadow root and inject the dso stylesheet (+ a small host style).
  let shadow: ShadowRoot;
  try {
    shadow = mount.attachShadow({ mode: 'open' });
  } catch {
    return;
  }
  const style = document.createElement('style');
  style.textContent =
    UI_STYLES +
    '\n' +
    // applyTheme() stamps data-dso-theme on this host, which is what the light
    // token block in ui/styles.css keys off. Dark remains the default, so the
    // view is correct even before the stored setting has been read.
    `:host { all: initial; display: block; }`;
  shadow.appendChild(style);

  const container = document.createElement('div');
  container.className = 'dso-options-root';
  shadow.appendChild(container);
  render(h(OptionsApp, {}), container);

  // Tab bar wiring
  const tabBar = document.querySelector('.tab-bar');
  const settingsView = document.getElementById('settingsView');
  const tabBtns = Array.from(document.querySelectorAll<HTMLButtonElement>('.tab-btn'));

  const switchTab = (view: string) => {
    tabBtns.forEach((b) => b.classList.toggle('tab-btn--active', b.dataset.view === view));
    if (view === 'settings') {
      if (settingsView) settingsView.hidden = false;
      mount.hidden = true;
    } else {
      if (settingsView) settingsView.hidden = true;
      mount.hidden = false;
    }
  };

  tabBtns.forEach((b) => b.addEventListener('click', () => switchTab(b.dataset.view || 'settings')));
}

// --- Init ---

document.addEventListener('DOMContentLoaded', renderApp);
