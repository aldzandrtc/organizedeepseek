# DeepSeek Chat Organizer

A Chrome extension that adds folders, search, and AI-assisted cleanup to
[chat.deepseek.com](https://chat.deepseek.com). It integrates into DeepSeek's own
left sidebar rather than adding a panel of its own.

> Unofficial and not affiliated with DeepSeek.

## What it does

- **Folders** in DeepSeek's sidebar, above the native chat list. Drag a chat onto
  a folder to file it, or right-click any chat row. Selecting a folder lists
  everything in it — read from stored data, so chats older than the ~100 rows
  DeepSeek keeps in the DOM are still reachable — with an **×** on each row and a
  **Remove all** to put them back under *All Chats*.
- **AI review** reads your chats and flags low-value ones — greetings, chats
  abandoned after a message or two, duplicates — and files them into a
  **`useless`** folder that hides them from *All Chats*.
- **One theme setting** for the organizer, the options page, the popup, and
  DeepSeek itself.

  (just pull this and vibe code it in if you want that feature)

**Reviewing never deletes.** Flagging and filing are fully reversible — the
conversation stays on DeepSeek, and selecting the `useless` folder shows what the
AI put there (with the score behind each verdict) so you can pull anything back
out. A chat you rescue drops its score, so a later erase can't act on a verdict
you've already overruled.

The one exception is deliberate: right-click the `useless` folder → **Erase by
confidence…** deletes the chats it holds from DeepSeek itself, filtered by the
score the review gave them (say, everything at 9 or above). The dialog lists
exactly what it will take and asks twice. Chats you filed by hand carry no
score and are never swept up. This is irreversible.

## Privacy

Read this before enabling AI review.

- AI review sends, to **the API endpoint you configure**: each chat's title,
  message count, and a **~700-character excerpt of its opening exchange**. Full
  transcripts are never sent.
- Nothing is sent anywhere until you add an API key and press *Run Review*.
  Without a key the extension falls back to offline heuristics that run entirely
  in your browser.
- Your API key is stored in `chrome.storage.local` and never leaves your machine
  except in requests to your configured endpoint.
- Folders, chat snapshots and excerpts are all stored locally. There is no
  backend and no telemetry.
- The extension reads DeepSeek's bearer token from page `localStorage` solely to
  call DeepSeek's own API as you (listing chats, fetching message content). It
  is never transmitted anywhere else.

If you export your data from the settings page, the resulting JSON contains real
chat titles and excerpts — `.gitignore` excludes it, but don't share it.

## Install without npm

1. Download `deepseek-chat-organizer.zip` from the
   [latest GitHub release](https://github.com/aldzandrtc/organizedeepseek/releases/latest).
2. Unzip it somewhere permanent.
3. Open `chrome://extensions`.
4. Enable **Developer mode**.
5. Choose **Load unpacked** and select the extracted folder.

Node.js and npm are not required when installing a release build.

## Build from source

```bash
npm install
npm run build
```

Then load it in Chrome:

1. Open `chrome://extensions`
2. Enable **Developer mode**
3. **Load unpacked** → select this directory

`dist/` is build output and is not committed — run the build first.

After changing any source file, re-run `npm run build` and hit **Reload** on the
extension card.

## Configuration

Open the extension's options page (right-click the icon → *Options*).

| Setting | Notes |
| --- | --- |
| API endpoint | An OpenAI-compatible `/chat/completions` endpoint. Defaults to DeepSeek's. Only `api.deepseek.com` and `api.openai.com` are reachable out of the box — any other host has to be added to `host_permissions` in `manifest.json` first. |
| Model | `deepseek-v4-pro` or `deepseek-v4-flash`. Older names like `deepseek-chat` are retired and rejected with a 400. |
| API key | Stored locally. Leave empty to use offline heuristics only. |
| Auto-file confidence | Flags at or above this score (0–10, default 8) are filed into `useless` automatically; lower ones wait for you to approve them. |
| Review prompt | Editable. `{{CHAT_LIST}}` is replaced with the chat list. |
| Theme | `Auto` (default) follows whatever theme DeepSeek is in and never touches the page. `Dark`/`Light` switch **DeepSeek itself** as well as the organizer, and keep it there — to drive the theme from DeepSeek's own settings again, set this back to `Auto`. Also applies to the options page and the popup. |

## Development

```bash
npm run build      # bundle + typecheck
npm run typecheck  # types only
npm run watch      # rebuild on change
```

Pushing a version tag such as `v1.0.0` runs
`.github/workflows/release.yml`. GitHub Actions builds the extension and
publishes an installable `deepseek-chat-organizer.zip` containing only the
runtime files. End users do not need Node.js or npm.

### Layout

| Path | Role |
| --- | --- |
| `src/content/` | ISOLATED-world content script: sidebar injection, DOM watching, native-list filtering |
| `src/content-main/` | MAIN-world script: patches `fetch`, paginates the chat list, fetches message excerpts |
| `src/background/` | Service worker: AI client, analyzer, offline heuristics |
| `src/ui/` | Preact components and the shared `--dso-*` design tokens |
| `src/options/`, `src/popup/` | Extension pages (both mirror the `--dso-*` palette) |
| `src/shared/` | Types, storage wrappers, schema, import/export |

Message bodies must be fetched from the MAIN world: DeepSeek's API needs the
bearer token from page `localStorage`, and an unauthenticated call returns `200`
with empty data rather than `401`.

## Caveats

- DeepSeek ships hashed CSS class names that change between deploys. Structural
  fallbacks live in `src/content/selector-config.ts`, and a selector health check
  runs on every page load — if a deploy breaks something, the console says which
  selector stopped matching.
- Light/Dark drives DeepSeek's page through *its* markup (`data-ds-dark-theme`
  on `<body>`, plus whichever `localStorage` key holds the preference). A DeepSeek
  redesign can break that; the organizer's own section will still repaint, and the
  console will say the page part didn't.
- **Erase by confidence** calls DeepSeek's undocumented delete endpoint. If they
  move it, the erase reports every chat as failed and deletes nothing — it never
  forgets a chat locally that the server didn't confirm.
- AI review needs an open DeepSeek tab to fetch message content. Without one it
  degrades to reviewing titles and dates alone.
