// export-import.ts - Serialize/deserialize extension data to/from JSON file

import { getAllData, setDataBatch } from './storage';
import { STORAGE_KEYS } from './constants';

/**
 * The account-scoped data keys. `uselessMeta:` belongs here with the rest:
 * it holds why each filed chat was filed, and an export that dropped it would
 * restore a useless folder no erase-by-confidence could act on.
 */
const ACCOUNT_KEY_PREFIXES = [
  'folders:',
  'chatFolders:',
  'chatSnapshots:',
  'uselessMeta:',
];

function isOrganizerKey(key: string): boolean {
  return ACCOUNT_KEY_PREFIXES.some((prefix) => key.startsWith(prefix));
}

export async function exportData(): Promise<string> {
  const all = await getAllData();

  // Only export organizer data, not internal keys
  const exportable: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(all)) {
    if (isOrganizerKey(key) || key === STORAGE_KEYS.settings) {
      exportable[key] = value;
    }
  }

  exportable['_exportVersion'] = 1;
  exportable['_exportedAt'] = new Date().toISOString();

  return JSON.stringify(exportable, null, 2);
}

export function downloadJSON(data: string, filename: string): void {
  const blob = new Blob([data], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export async function importData(
  jsonString: string,
  mode: 'merge' | 'replace'
): Promise<{ success: boolean; error?: string }> {
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(jsonString);
  } catch {
    return { success: false, error: 'Invalid JSON' };
  }

  if (!data['_exportVersion']) {
    return { success: false, error: 'Not a valid export file' };
  }

  // Strip metadata
  delete data['_exportVersion'];
  delete data['_exportedAt'];

  if (mode === 'replace') {
    // Clear existing organizer data before importing
    const all = await getAllData();
    const toRemove = Object.keys(all).filter(isOrganizerKey);
    if (toRemove.length > 0) {
      await chrome.storage.local.remove(toRemove);
    }
  }

  // Merge: existing keys with same name will be overwritten by import
  await setDataBatch(data);
  return { success: true };
}

export function pickJSONFile(): Promise<string> {
  return new Promise((resolve, reject) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json';

    input.onchange = () => {
      const file = input.files?.[0];
      if (!file) {
        reject(new Error('No file selected'));
        return;
      }

      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as string);
      reader.onerror = () => reject(new Error('Failed to read file'));
      reader.readAsText(file);
    };

    input.click();
  });
}
