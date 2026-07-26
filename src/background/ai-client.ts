/**
 * ai-client.ts - Background service worker AI API client
 *
 * Makes POST requests to chat/completions endpoints with retry logic.
 * Retry strategy:
 *   - 429 Too Many Requests → Retry-After header (or 5s fallback)
 *   - 5xx Server Error      → exponential backoff + jitter
 *   - Network errors        → exponential backoff + jitter
 * Max 3 retries (4 total attempts including the initial call).
 */

import { sleep } from '../shared/utils';

export async function callAI(
  endpoint: string,
  key: string,
  model: string,
  messages: { role: string; content: string }[],
): Promise<string> {
  const baseUrl = endpoint.replace(/\/+$/, '');
  const url = `${baseUrl}/chat/completions`;

  const MAX_RETRIES = 3;
  let lastError: Error | null = null;

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    try {
      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${key}`,
        },
        body: JSON.stringify({
          model,
          messages,
          temperature: 0.1, // low temp for deterministic output
          // A chunk can ask for up to 40 verdicts. On the default ~4k budget
          // the array gets cut mid-JSON and parseAIResponse returns [], which
          // looks like "nothing to flag" instead of a failure.
          max_tokens: 8000,
        }),
      });

      if (response.ok) {
        const data = await response.json();
        const content: string | undefined =
          data?.choices?.[0]?.message?.content;

        if (content === undefined || content === null) {
          throw new Error('AI response missing choices[0].message.content');
        }

        return content;
      }

      // --- 429 Too Many Requests ---
      if (response.status === 429) {
        const retryAfter = response.headers.get('Retry-After');
        let delayMs = 5_000; // default
        if (retryAfter) {
          const parsed = parseInt(retryAfter, 10);
          if (!isNaN(parsed)) {
            delayMs = parsed * 1000;
          } else {
            // Retry-After could be an HTTP-date; fall back to default
            const dateMs = Date.parse(retryAfter);
            if (!isNaN(dateMs)) {
              delayMs = Math.max(dateMs - Date.now(), 1_000);
            }
          }
        }
        // Cap at 60s to avoid excessive waits
        delayMs = Math.min(delayMs, 60_000);

        if (attempt < MAX_RETRIES) {
          console.warn(
            `[DS-Org] AI API 429 (attempt ${attempt + 1}/${MAX_RETRIES}), retrying after ${delayMs}ms`,
          );
          await sleep(delayMs);
          continue;
        }
        throw new Error(`Rate limited after ${MAX_RETRIES} retries`);
      }

      // --- 5xx Server Error ---
      if (response.status >= 500 && response.status < 600) {
        if (attempt < MAX_RETRIES) {
          const delayMs = backoffMs(attempt);
          console.warn(
            `[DS-Org] AI API ${response.status} (attempt ${attempt + 1}/${MAX_RETRIES}), retrying after ${delayMs}ms`,
          );
          await sleep(delayMs);
          continue;
        }
        const body = await safeReadBody(response);
        throw new Error(`Server error ${response.status}: ${body}`);
      }

      // --- 4xx Client Error (except 429 handled above) ---
      {
        const body = await safeReadBody(response);
        throw new Error(`API error ${response.status}: ${body}`);
      }
    } catch (err) {
      // Re-throw non-retryable HTTP errors immediately
      if (err instanceof Error && /^API error [45]\d\d/.test(err.message)) {
        throw err;
      }
      if (err instanceof Error && /^Rate limited/.test(err.message)) {
        throw err;
      }
      if (err instanceof Error && /^Server error/.test(err.message)) {
        throw err;
      }
      if (err instanceof Error && /^AI response missing/.test(err.message)) {
        throw err;
      }

      // Network errors and other transient failures
      lastError = err instanceof Error ? err : new Error(String(err));
      if (attempt < MAX_RETRIES) {
        const delayMs = backoffMs(attempt);
        console.warn(
          `[DS-Org] AI API call failed (attempt ${attempt + 1}/${MAX_RETRIES}): ${lastError.message}, retrying after ${delayMs}ms`,
        );
        await sleep(delayMs);
        continue;
      }
    }
  }

  throw lastError ?? new Error('AI API call failed after max retries');
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Exponential backoff with jitter.
 * Base: 2^attempt * 1000ms, capped at 30s, plus random jitter up to 1000ms.
 */
function backoffMs(attempt: number): number {
  const base = Math.min(Math.pow(2, attempt) * 1000, 30_000);
  const jitter = Math.random() * 1000;
  return Math.round(base + jitter);
}

/** Safely read the body text of a response, returning a fallback on error. */
async function safeReadBody(response: Response): Promise<string> {
  try {
    const text = await response.text();
    return text.slice(0, 500); // truncate long error bodies
  } catch {
    return '(unable to read body)';
  }
}
