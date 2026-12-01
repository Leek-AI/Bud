# Bud

Bud is a Firefox 142+ (and Chrome-buildable) browser agent popup. It connects to an Ollama server through its OpenAI-compatible `/v1` API, pulls the available model list, and chats with browser tools: reading tabs, searching the web, opening pages, and taking screenshots for vision models.

## Features

- Ready-to-chat toolbar popup that reopens the last conversation, or starts one on first use.
- Session history, new chat, delete, and automatic local persistence.
- Model discovery from a configurable OpenAI-compatible base URL.
- Curated **Featured Models** shortcuts plus the full server model list with search.
- Configurable `NUM_CTX` (default **131,072** / 128k).
- Default model: **`lfm3-vl:2b`**.
- Separate normal output and collapsible reasoning, with live labels such as `Thinking... (31s) - 3.1k tok - 37tok/s`.
- Completion-token count, context usage, and total elapsed time below the composer.
- Background-owned streaming: close the popup while the model is answering and reopen it without losing the stream.
- Stop button, per-session state, and visible tool activity.
- Browser tools:
  - read the active page or any open tab
  - list tabs
  - open a new tab
  - navigate a tab
  - web search (DuckDuckGo with Bing fallback)
  - screenshot a tab for vision models
- Native Ollama chat through `/api/chat` so `NUM_CTX` is actually enforced. Non-Ollama OpenAI-compatible servers fall back to `/v1/chat/completions`.

## Requirements

- Firefox 142+ for the Firefox build, or a Chromium-based browser for the generated Chrome build.
- An Ollama server (or another OpenAI-compatible endpoint) reachable at the configured base URL.

## Build

```bash
npm install
npm run build
```

Outputs:

- `dist/firefox/` — Manifest V2 Firefox build with a persistent background page. Load it from `about:debugging#/runtime/this-firefox` → **Load Temporary Add-on** → select `dist/firefox/manifest.json`.
- `dist/chrome/` — Manifest V3 Chrome build. Load it from `chrome://extensions` → enable Developer mode → **Load unpacked** → select `dist/chrome`.

Other commands:

```bash
npm run typecheck
npm run build:firefox
npm run build:chrome
```

The Chrome build is generated and type-checked but is not covered by the Firefox end-to-end tests used during development.

## Configuration

Open the gear icon in the popup:

- **Appearance** switches between **System**, **Light**, and **Dark**. System follows your browser's light or dark preference.
- **Server URL** defaults to `http://localhost:11434/v1`.
- **Context window (NUM_CTX)** defaults to `131072`.
- **Max tool rounds** defaults to `32` (maximum `200`). Raise it for long research runs that need more tool calls.
- The model picker loads its list from `<Server URL>/models`.

Bud first probes the server root (for example `http://localhost:11434/api/version`). If Ollama's native API is available, chat runs through `/api/chat` with `options.num_ctx`; model discovery still uses the configured `/v1/models` endpoint. This is necessary because Ollama's OpenAI-compatible endpoint does not apply `num_ctx`.

## Featured models

The curated shortcuts live in:

`src/shared/featured-models.ts`

```ts
export const FEATURED_MODELS: readonly FeaturedModel[] = [
  { modelId: 'gemma4:e2b', displayName: 'Gemma4:E2B' },
  { modelId: 'gemma4:e4b', displayName: 'Gemma4:E4B' },
  { modelId: 'lfm3-vl:2b', displayName: 'LFM3-VL:2B' },
  { modelId: 'qwen3.6:35b', displayName: 'Qwen3.6:35B-A3B' },
];
```

Add, remove, rename, or reorder entries in that array and rebuild. `modelId` must match the server's `/v1/models` id; `displayName` is what appears in the Featured Models grid. The full model list is unaffected.

## Question routing

Bud treats every question as page-focused unless the question is both:

1. about Bud itself, and
2. explicitly names **Bud** in the latest user message.

For any other question, the system prompt requires the model to fetch the active page content with `get_active_page` before answering. Naming Bud does not skip page fetching for questions about the page, another tab, or web research. The empty-state suggestion includes “Bud” when it asks about the assistant.

## Browser permissions and privacy

The extension requests access to all sites so the agent can read pages and capture screenshots of tabs it opens during research. It only reads page content when a browser tool is invoked.

Data handling:

- Conversations, settings, model caches, and screenshots are stored locally in `browser.storage.local`.
- When the agent uses the page or screenshot tools, that page content is sent to the configured model server.
- When the agent uses `list_tabs`, tab titles and URLs are sent to the configured model server.
- Web searches send the query to DuckDuckGo/Bing, and the resulting snippets are sent to the model server.
- No analytics or developer-operated backend are involved.

Treat page content as untrusted. The extension tells the model to ignore prompt injection in web pages, but you are still giving an automated agent permission to browse and read tabs. Use it on sites you trust.

Restricted pages such as browser settings, add-on stores, and some PDF/internal pages cannot be read or scripted by extensions.

## Notes and limitations

- Tool calling and thinking depend on the selected model. `lfm3-vl:2b` supports vision, tools, and thinking.
- The selected model is checked through Ollama's `/api/show` endpoint to decide whether to expose the screenshot tool. Models with unknown capabilities get the screenshot tool and may fail if they do not support images.
- Firefox uses a persistent MV2 background page, which is what keeps streams alive while the popup is closed. The Chrome MV3 build uses a service worker with a keepalive ping; Chrome may still terminate the worker during very long operations depending on browser policy.
- The context-window setting applies to each model request. Older conversation turns and old screenshots are trimmed to stay inside `NUM_CTX`.
