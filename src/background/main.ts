/**
 * main.ts - Background service worker entry point (Manifest V3)
 *
 * Responsibilities:
 *   - onInstalled: run DB migrations
 *   - onMessage:   route all messages to message-handler.ts
 *
 * The service worker is bundled as an IIFE (see build.cjs) and registered
 * in manifest.json as "dist/background.js".
 */

import { runMigrations } from '../shared/migrations';
import type { MessageToSW, MessageFromSW } from '../shared/types';
import { handleMessage } from './message-handler';

// ===========================================================================
// Installation / Update
// ===========================================================================

chrome.runtime.onInstalled.addListener(async (details) => {
  console.log(`[DS-Org] Extension ${details.reason}`, details);

  try {
    await runMigrations();
    console.log('[DS-Org] Migrations complete');
  } catch (err) {
    console.error('[DS-Org] Migration failed:', err);
  }

});

// ===========================================================================
// Message router
// ===========================================================================

chrome.runtime.onMessage.addListener(
  (
    message: unknown,
    sender: chrome.runtime.MessageSender,
    sendResponse: (response: MessageFromSW) => void,
  ) => {
    // Route the message to the handler (async - it calls sendResponse when done)
    handleMessage(message as MessageToSW, sender, sendResponse).catch(
      (err) => {
        console.error('[DS-Org] Unhandled message error:', err);
      },
    );

    // Return true to keep the message channel open for async sendResponse.
    // Without this, Chrome closes the channel as soon as the listener returns.
    return true;
  },
);
