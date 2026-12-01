import browser from 'webextension-polyfill';
import type {
  AppSnapshot,
  AssistantDeltaEvent,
  ChatMessage,
  EngineEvent,
  ModelInfo,
  PopupCommand,
  Session,
  ThemePreference,
  ToolCall,
} from '../shared/types';
import { FEATURED_MODELS, modelDisplayName } from '../shared/featured-models';
import { DEFAULT_MAX_TOOL_ROUNDS, MAX_TOOL_ROUNDS, STORAGE_KEYS } from '../shared/constants';
import { toolActionLabel } from '../shared/tool-defs';
import { normalizeThemePreference } from '../shared/utils';
import { escapeHtml, renderMarkdown } from './markdown';
import './styles.css';

type PanelKind = 'models' | 'history' | 'settings';

interface ThinkingState {
  manual: boolean;
  open: boolean;
}

interface MessageView {
  root: HTMLElement;
  userBubble?: HTMLElement;
  thinking?: HTMLDetailsElement;
  thinkingBody?: HTMLElement;
  thinkingLabel?: HTMLElement;
  thinkingExpectedOpen?: boolean;
  content?: HTMLElement;
  toolList?: HTMLElement;
  error?: HTMLElement;
  note?: HTMLElement;
  waiting?: HTMLElement;
  lastContent?: string;
  lastToolSignature?: string;
}

const state: {
  snapshot: AppSnapshot | null;
  connected: boolean;
  openPanel: PanelKind | null;
  modelQuery: string;
  deleteConfirmId: string | null;
  toastTimer: ReturnType<typeof setTimeout> | null;
  reconnectTimer: ReturnType<typeof setTimeout> | null;
  reconnectDelay: number;
  deleteConfirmTimer: ReturnType<typeof setTimeout> | null;
} = {
  snapshot: null,
  connected: false,
  openPanel: null,
  modelQuery: '',
  deleteConfirmId: null,
  toastTimer: null,
  reconnectTimer: null,
  reconnectDelay: 500,
  deleteConfirmTimer: null,
};

const messageViews = new Map<string, MessageView>();
const thinkingStates = new Map<string, ThinkingState>();
const openToolCards = new Set<string>();

let port: browser.Runtime.Port | null = null;
let streamRenderTimer: number | null = null;
let statusTimer: number | null = null;
let lastUserScrollIntentAt = 0;

function byId<T extends HTMLElement = HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing element #${id}`);
  return node as T;
}

const chatScroll = byId<HTMLElement>('chatScroll');
const messagesEl = byId<HTMLElement>('messages');
const emptyState = byId<HTMLElement>('emptyState');
const suggestionsEl = byId<HTMLElement>('suggestions');
const modelButton = byId<HTMLButtonElement>('modelButton');
const modelName = byId<HTMLElement>('modelName');
const modelDot = byId<HTMLElement>('modelDot');
const historyButton = byId<HTMLButtonElement>('historyButton');
const newChatButton = byId<HTMLButtonElement>('newChatButton');
const settingsButton = byId<HTMLButtonElement>('settingsButton');
const serverBanner = byId<HTMLElement>('serverBanner');
const serverBannerText = byId<HTMLElement>('serverBannerText');
const serverBannerButton = byId<HTMLButtonElement>('serverBannerButton');
const otherRunBanner = byId<HTMLElement>('otherRunBanner');
const otherRunText = byId<HTMLElement>('otherRunText');
const otherRunStop = byId<HTMLButtonElement>('otherRunStop');
const messageInput = byId<HTMLTextAreaElement>('messageInput');
const sendButton = byId<HTMLButtonElement>('sendButton');
const contextStat = byId<HTMLElement>('contextStat');
const tokenStat = byId<HTMLElement>('tokenStat');
const timeStat = byId<HTMLElement>('timeStat');
const statusDot = byId<HTMLElement>('statusDot');
const overlay = byId<HTMLElement>('overlay');
const sheet = byId<HTMLElement>('sheet');
const toast = byId<HTMLElement>('toast');

const ICONS = {
  close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>',
  check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12 4 4L19 6"/></svg>',
  refresh: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20 11a8.1 8.1 0 0 0-15.5-2M4 4v5h5"/><path d="M4 13a8.1 8.1 0 0 0 15.5 2M20 20v-5h-5"/></svg>',
  search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>',
  trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v5M14 11v5"/></svg>',
  chevron: '<svg class="thinking-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 6 6 6-6 6"/></svg>',
  page: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6M8 13h8M8 17h6"/></svg>',
  tabs: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="6" width="18" height="14" rx="2"/><path d="M3 10h18"/></svg>',
  globe: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/></svg>',
  compass: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="m16 8-2.4 5.6L8 16l2.4-5.6L16 8Z"/></svg>',
  camera: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M14.5 4h-5L8 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-4l-1.5-3Z"/><circle cx="12" cy="13" r="4"/></svg>',
  tools: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.6 2.6-2.4-2.4 2-2.2Z"/></svg>',
  sun: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.42 1.42M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.42-1.42M17.66 6.34l1.41-1.41"/></svg>',
  moon: '<svg viewBox="0 0 24 24"><path d="M21 12.8A8.5 8.5 0 1 1 11.2 3a6.5 6.5 0 0 0 9.8 9.8Z"/></svg>',
  monitor: '<svg viewBox="0 0 24 24"><rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/></svg>',
};

const systemThemeQuery = window.matchMedia('(prefers-color-scheme: light)');
let themePreference: ThemePreference = 'system';

function resolveTheme(theme: ThemePreference): 'light' | 'dark' {
  if (theme === 'system') return systemThemeQuery.matches ? 'light' : 'dark';
  return theme;
}

function applyTheme(theme: ThemePreference): void {
  themePreference = theme;
  const resolved = resolveTheme(theme);
  document.documentElement.dataset.theme = resolved;
  document.documentElement.style.setProperty('color-scheme', resolved);
}

applyTheme('system');
systemThemeQuery.addEventListener('change', () => {
  if (themePreference === 'system') applyTheme('system');
});

async function preloadStoredTheme(): Promise<void> {
  try {
    const stored = await browser.storage.local.get(STORAGE_KEYS.settings) as Record<string, unknown>;
    if (state.snapshot) return;
    const settings = stored[STORAGE_KEYS.settings] as { theme?: unknown } | undefined;
    applyTheme(normalizeThemePreference(settings?.theme));
  } catch {
    // Keep the system theme if the saved setting cannot be read.
  }
}

function compact(value: number): string {
  const number = Math.max(0, Math.round(value || 0));
  if (number < 1000) return String(number);
  if (number < 10000) return `${(number / 1000).toFixed(1).replace(/\.0$/, '')}k`;
  if (number < 100000) return `${(number / 1000).toFixed(1).replace(/\.0$/, '')}k`;
  if (number < 1000000) return `${Math.round(number / 1000)}k`;
  return `${(number / 1000000).toFixed(1).replace(/\.0$/, '')}m`;
}

function formatDuration(ms: number): string {
  const safe = Math.max(0, ms || 0);
  if (safe < 10000) return `${(safe / 1000).toFixed(1)}s`;
  if (safe < 60000) return `${Math.round(safe / 1000)}s`;
  const minutes = Math.floor(safe / 60000);
  const seconds = Math.round((safe % 60000) / 1000);
  return `${minutes}m ${seconds}s`;
}

function formatThinkingDuration(ms: number): string {
  const safe = Math.max(0, ms || 0);
  if (safe < 1000) return `${(safe / 1000).toFixed(1)}s`;
  if (safe < 10000) return `${(safe / 1000).toFixed(1)}s`;
  if (safe < 60000) return `${Math.round(safe / 1000)}s`;
  const minutes = Math.floor(safe / 60000);
  const seconds = Math.round((safe % 60000) / 1000);
  return `${minutes}m ${seconds}s`;
}

function relativeTime(timestamp: number): string {
  const delta = Date.now() - timestamp;
  if (delta < 45_000) return 'just now';
  if (delta < 3_600_000) return `${Math.max(1, Math.round(delta / 60_000))}m ago`;
  if (delta < 86_400_000) return `${Math.round(delta / 3_600_000)}h ago`;
  if (delta < 604_800_000) return `${Math.round(delta / 86_400_000)}d ago`;
  try {
    return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(timestamp);
  } catch {
    return new Date(timestamp).toLocaleDateString();
  }
}

function currentSession(): Session | null {
  return state.snapshot?.session ?? null;
}


function hasBrowserTools(model: ModelInfo | null | undefined): boolean {
  const caps = model?.capabilities;
  return !caps || caps.includes('tools');
}

function hasVision(model: ModelInfo | null | undefined): boolean {
  const caps = model?.capabilities;
  return !caps || caps.includes('vision');
}

function isRunningHere(): boolean {
  const snapshot = state.snapshot;
  return Boolean(snapshot?.running && snapshot.running.sessionId === snapshot.session?.id);
}

function isRunningElsewhere(): boolean {
  const snapshot = state.snapshot;
  return Boolean(snapshot?.running && snapshot.running.sessionId !== snapshot.session?.id);
}

function isNearBottom(): boolean {
  return chatScroll.scrollHeight - chatScroll.scrollTop - chatScroll.clientHeight < 110;
}

function scrollToBottom(): void {
  chatScroll.scrollTo({ top: chatScroll.scrollHeight, behavior: 'auto' });
}

function markUserScrollIntent(): void {
  lastUserScrollIntentAt = Date.now();
}

// The popup can be measured before its final layout/fonts settle. Scroll a few
// times across the next frames, but stop if the user starts scrolling first.
function scrollLatestAfterLayout(): void {
  const intentAtStart = lastUserScrollIntentAt;
  const apply = () => {
    if (lastUserScrollIntentAt === intentAtStart) scrollToBottom();
  };
  apply();
  requestAnimationFrame(() => {
    apply();
    requestAnimationFrame(apply);
  });
  setTimeout(apply, 60);
  setTimeout(apply, 200);
}

function showToast(message: string, isError = false): void {
  if (state.toastTimer) clearTimeout(state.toastTimer);
  toast.textContent = message;
  toast.classList.toggle('error', isError);
  toast.hidden = false;
  state.toastTimer = setTimeout(() => {
    toast.hidden = true;
    state.toastTimer = null;
  }, isError ? 5200 : 3000);
}

function command(payload: PopupCommand, quiet = false): boolean {
  if (!port || !state.connected) {
    if (!quiet) showToast('Reconnecting to Bud…');
    return false;
  }
  try {
    port.postMessage(payload);
    return true;
  } catch {
    if (!quiet) showToast('The background connection was lost. Reconnecting…', true);
    scheduleReconnect();
    return false;
  }
}

function connectPort(): void {
  if (port) return;
  if (state.reconnectTimer) {
    clearTimeout(state.reconnectTimer);
    state.reconnectTimer = null;
  }
  try {
    const next = browser.runtime.connect({ name: 'bud' });
    port = next;
    state.connected = true;
    state.reconnectDelay = 500;
    next.onMessage.addListener((message) => handleEngineEvent(message as EngineEvent));
    next.onDisconnect.addListener(() => {
      port = null;
      state.connected = false;
      renderConnectionState();
      renderComposerState();
      scheduleReconnect();
    });
    renderConnectionState();
    renderComposerState();
    command({ type: 'sync' }, true);
  } catch {
    state.connected = false;
    renderConnectionState();
    renderComposerState();
    scheduleReconnect();
  }
}

function scheduleReconnect(): void {
  if (state.reconnectTimer) return;
  const delay = state.reconnectDelay;
  state.reconnectDelay = Math.min(5000, Math.round(state.reconnectDelay * 1.7));
  state.reconnectTimer = setTimeout(() => {
    state.reconnectTimer = null;
    connectPort();
  }, delay);
}

function handleEngineEvent(event: EngineEvent): void {
  if (event.type === 'snapshot') {
    applySnapshot(event.snapshot);
    return;
  }
  if (event.type === 'notice') {
    showToast(event.message, event.level === 'error');
    return;
  }
  applyDelta(event);
}

function applySnapshot(snapshot: AppSnapshot): void {
  const previous = state.snapshot;
  const previousSessionId = previous?.session?.id ?? null;
  const previousCount = previous?.session?.messages.length ?? 0;
  const nextSessionId = snapshot.session?.id ?? null;
  const sessionChanged = previousSessionId !== nextSessionId;
  const newMessages = snapshot.session?.messages.slice(previousCount) ?? [];
  const hasNewUserMessage = newMessages.some((message) => message.role === 'user');
  state.snapshot = snapshot;
  applyTheme(snapshot.settings.theme);
  if (sessionChanged) {
    messageViews.clear();
    if (streamRenderTimer) {
      clearTimeout(streamRenderTimer);
      streamRenderTimer = null;
    }
  }

  renderHeader();
  renderConnectionState();
  renderOtherRunBanner();
  renderComposerState();
  renderChat(sessionChanged || hasNewUserMessage);
  updateStatusBar();
  updateThinkingHeaders();
  if (state.openPanel && (state.openPanel !== 'settings' || !previous)) {
    renderSheet();
  }
}

function applyDelta(event: AssistantDeltaEvent): void {
  const snapshot = state.snapshot;
  if (!snapshot?.session || snapshot.session.id !== event.sessionId) return;
  const message = snapshot.session.messages.find((item) => item.id === event.messageId);
  if (!message) {
    command({ type: 'sync' }, true);
    return;
  }
  if (event.field === 'content') message.content += event.text;
  else message.reasoning = `${message.reasoning ?? ''}${event.text}`;
  if (!message.meta) message.meta = {};
  Object.assign(message.meta, event.meta);
  snapshot.session.lastTurn = event.turn;
  if (snapshot.running) snapshot.running.status = event.turn.status;
  scheduleStreamRender();
}

function scheduleStreamRender(): void {
  if (streamRenderTimer) return;
  streamRenderTimer = window.setTimeout(() => {
    streamRenderTimer = null;
    renderLiveStream();
    updateStatusBar();
  }, 55);
}

function renderLiveStream(): void {
  const session = currentSession();
  if (!session) return;
  const near = isNearBottom();
  const toolResults = collectToolResults(session);
  const turnActive = Boolean(state.snapshot?.running?.status === 'streaming');
  for (const message of session.messages) {
    if (message.role !== 'assistant') continue;
    const view = messageViews.get(message.id);
    if (!view) continue;
    updateMessageView(view, message, toolResults, turnActive);
  }
  if (near) scrollToBottom();
}

function collectToolResults(session: Session): Map<string, ChatMessage> {
  const results = new Map<string, ChatMessage>();
  for (const message of session.messages) {
    if (message.role === 'tool' && message.toolCallId) results.set(message.toolCallId, message);
  }
  return results;
}

function renderHeader(): void {
  const snapshot = state.snapshot;
  if (!snapshot) {
    modelName.textContent = 'Connecting…';
    modelDot.className = 'model-status-dot loading';
    return;
  }
  const selected = snapshot.selectedModel;
  const selectedId = selected?.id || snapshot.settings.model;
  modelName.textContent = modelDisplayName(selectedId);
  const offline = !state.connected || (Boolean(snapshot.modelsError) && !snapshot.models.length);
  modelDot.className = `model-status-dot${offline ? ' offline' : snapshot.modelsLoading ? ' loading' : ''}`;
  const caps = selected?.capabilities?.length ? selected.capabilities.join(' · ') : 'capabilities unknown';
  modelButton.title = `${selected?.id ?? snapshot.settings.model} · ${caps} · NUM_CTX ${snapshot.settings.numCtx.toLocaleString()}`;
}

function renderConnectionState(): void {
  const snapshot = state.snapshot;
  let message = '';
  let title = '';
  if (!state.connected) {
    message = 'Reconnecting to Bud…';
  } else if (snapshot?.modelsError) {
    message = snapshot.models.length
      ? 'Model server unreachable. Using saved models.'
      : 'Can’t reach the model server.';
    title = snapshot.modelsError;
  }
  serverBanner.hidden = !message;
  serverBannerText.textContent = message;
  serverBanner.title = title;
}

function renderOtherRunBanner(): void {
  const snapshot = state.snapshot;
  const running = snapshot?.running;
  if (!running || running.sessionId === snapshot.session?.id) {
    otherRunBanner.hidden = true;
    return;
  }
  const summary = snapshot.sessions.find((session) => session.id === running.sessionId);
  otherRunText.textContent = `Responding in ${summary?.title || 'another chat'}…`;
  otherRunBanner.hidden = false;
}

function renderComposerState(): void {
  const snapshot = state.snapshot;
  const runningHere = isRunningHere();
  const runningElsewhere = isRunningElsewhere();
  const disabled = !state.connected || !snapshot?.session || runningHere || runningElsewhere;
  messageInput.disabled = disabled;
  if (!state.connected) messageInput.placeholder = 'Reconnecting…';
  else if (runningHere) messageInput.placeholder = 'Responding…';
  else if (runningElsewhere) messageInput.placeholder = 'Another chat is responding…';
  else if (snapshot?.selectedModel && !hasBrowserTools(snapshot.selectedModel)) {
    messageInput.placeholder = 'Ask something…';
  } else {
    messageInput.placeholder = 'Ask anything…';
  }

  sendButton.classList.toggle('stop', runningHere);
  sendButton.disabled = runningHere
    ? false
    : runningElsewhere || !state.connected || !snapshot?.session;
  sendButton.title = runningHere ? 'Stop response' : 'Send message';
  sendButton.setAttribute('aria-label', runningHere ? 'Stop response' : 'Send message');
  autoResizeInput();
}

function renderChat(forceStick = false): void {
  const session = currentSession();
  const messages = session?.messages ?? [];
  const near = isNearBottom();
  const visible = messages.filter((message) => message.role !== 'tool');
  const visibleIds = new Set(visible.map((message) => message.id));

  for (const [id, view] of messageViews) {
    if (!visibleIds.has(id)) {
      view.root.remove();
      messageViews.delete(id);
    }
  }

  emptyState.hidden = messages.length > 0;
  messagesEl.hidden = messages.length === 0;
  renderSuggestions();

  if (!messages.length) {
    messagesEl.replaceChildren();
    return;
  }

  const toolResults = collectToolResults(session as Session);
  const turnActive = Boolean(state.snapshot?.running?.status === 'streaming');
  const fragment = document.createDocumentFragment();
  for (const message of visible) {
    let view = messageViews.get(message.id);
    if (!view) {
      view = createMessageView(message);
      messageViews.set(message.id, view);
    }
    updateMessageView(view, message, toolResults, turnActive);
    fragment.appendChild(view.root);
  }
  messagesEl.replaceChildren(fragment);

  if (forceStick) {
    scrollLatestAfterLayout();
  } else if (near) {
    requestAnimationFrame(() => scrollToBottom());
  }
}

function renderSuggestions(): void {
  const model = state.snapshot?.selectedModel ?? null;
  const tools = hasBrowserTools(model);
  const vision = hasVision(model);
  const suggestions: Array<{ label: string; prompt: string }> = [];
  if (tools) {
    suggestions.push(
      { label: 'Summarize this page', prompt: 'Summarize this page. Use the current tab and give me the main takeaways.' },
      { label: 'Research a topic', prompt: 'Find the latest useful developments in artificial intelligence and summarize the key stories with source links.' },
    );
    if (vision) suggestions.push({ label: 'What’s on my screen?', prompt: 'Take a screenshot of my current tab and describe what you see.' });
  }
  suggestions.push({ label: 'What can you do, Bud?', prompt: 'What can you do, Bud?' });

  const disabled = !state.connected || Boolean(state.snapshot?.running);
  suggestionsEl.innerHTML = suggestions.map((suggestion) => `
    <button class="suggestion" type="button" data-suggestion="${escapeHtml(suggestion.prompt)}" ${disabled ? 'disabled' : ''}>
      ${escapeHtml(suggestion.label)}
    </button>
  `).join('');
}

function createMessageView(message: ChatMessage): MessageView {
  const root = document.createElement('div');
  root.dataset.messageId = message.id;
  if (message.role === 'user') {
    root.className = 'message user';
    root.innerHTML = '<div class="user-bubble"></div>';
    return { root, userBubble: root.firstElementChild as HTMLElement };
  }

  root.className = 'message assistant';
  root.innerHTML = `
    <details class="thinking" hidden>
      <summary>
        <span class="thinking-dot"></span>
        <span class="thinking-label">Thinking</span>
        ${ICONS.chevron}
      </summary>
      <div class="thinking-body"></div>
    </details>
    <div class="waiting">
      <span class="waiting-dots"><i></i><i></i><i></i></span>
      <span>Thinking</span>
    </div>
    <div class="assistant-content"></div>
    <div class="tool-list"></div>
    <div class="assistant-error" hidden></div>
    <div class="assistant-note" hidden></div>
  `;

  const view: MessageView = {
    root,
    thinking: root.querySelector<HTMLDetailsElement>('.thinking') ?? undefined,
    thinkingBody: root.querySelector<HTMLElement>('.thinking-body') ?? undefined,
    thinkingLabel: root.querySelector<HTMLElement>('.thinking-label') ?? undefined,
    content: root.querySelector<HTMLElement>('.assistant-content') ?? undefined,
    toolList: root.querySelector<HTMLElement>('.tool-list') ?? undefined,
    error: root.querySelector<HTMLElement>('.assistant-error') ?? undefined,
    note: root.querySelector<HTMLElement>('.assistant-note') ?? undefined,
    waiting: root.querySelector<HTMLElement>('.waiting') ?? undefined,
  };

  view.thinking?.addEventListener('toggle', () => {
    if (!view.thinking || view.thinking.hidden) return;
    if (view.thinking.open !== view.thinkingExpectedOpen) {
      thinkingStates.set(message.id, { manual: true, open: view.thinking.open });
    }
    view.thinkingExpectedOpen = view.thinking.open;
  });

  return view;
}

function updateMessageView(
  view: MessageView,
  message: ChatMessage,
  toolResults: Map<string, ChatMessage>,
  turnActive: boolean,
): void {
  if (message.role === 'user' && view.userBubble) {
    view.userBubble.textContent = message.content;
    return;
  }
  if (!view.content || !view.thinking || !view.thinkingBody || !view.thinkingLabel) return;

  const meta = message.meta ?? {};
  const streaming = meta.status === 'streaming';
  view.root.classList.toggle('streaming', streaming);

  const hasThinking = Boolean(message.reasoning || meta.thinkingStartedAt);
  view.thinking.hidden = !hasThinking;
  if (hasThinking) {
    const thinkingActive = streaming && !meta.thinkingEndedAt;
    view.thinking.classList.toggle('active', thinkingActive);
    view.thinkingLabel.textContent = thinkingLabel(message, thinkingActive);
    if (view.thinkingBody.textContent !== (message.reasoning ?? '')) {
      const nearBottom = view.thinkingBody.scrollHeight - view.thinkingBody.scrollTop - view.thinkingBody.clientHeight < 30;
      view.thinkingBody.textContent = message.reasoning ?? '';
      if (nearBottom && thinkingActive) view.thinkingBody.scrollTop = view.thinkingBody.scrollHeight;
    }

    const stored = thinkingStates.get(message.id);
    const desired = stored?.manual ? stored.open : thinkingActive;
    if (view.thinking.open !== desired) {
      view.thinkingExpectedOpen = desired;
      view.thinking.open = desired;
    } else {
      view.thinkingExpectedOpen = desired;
    }
  }

  if (view.waiting) {
    view.waiting.hidden = !(streaming && !message.content && !message.reasoning && !message.toolCalls?.length);
  }

  const content = message.content ?? '';
  if (view.lastContent !== content) {
    view.content.innerHTML = renderMarkdown(content);
    view.lastContent = content;
    for (const link of Array.from(view.content.querySelectorAll('a'))) {
      link.setAttribute('target', '_blank');
      link.setAttribute('rel', 'noopener noreferrer');
    }
  }

  const signature = toolSignature(message, toolResults, turnActive);
  if (view.toolList && view.lastToolSignature !== signature) {
    view.toolList.innerHTML = renderToolCards(message, toolResults, turnActive);
    view.lastToolSignature = signature;
    bindToolCardToggles(view.toolList);
  }

  const error = meta.error ?? (meta.status === 'error' ? 'The model request failed.' : '');
  if (view.error) {
    view.error.hidden = !error;
    view.error.textContent = error;
  }
  if (view.note) {
    const stopped = meta.status === 'stopped' && Boolean(message.content || message.reasoning || message.toolCalls?.length);
    view.note.hidden = !stopped;
    view.note.textContent = stopped ? 'Stopped' : '';
  }
}

function thinkingLabel(message: ChatMessage, active: boolean): string {
  const meta = message.meta ?? {};
  const startedAt = meta.thinkingStartedAt;
  if (!startedAt) return active ? 'Thinking...' : 'Thinking';
  const endedAt = meta.thinkingEndedAt ?? (active ? Date.now() : startedAt + (meta.thinkingMs ?? 0));
  const duration = Math.max(0, endedAt - startedAt);
  const tokens = meta.thinkingTokens ?? 0;
  const tps = meta.thinkingTps ?? (duration > 0 ? tokens / (duration / 1000) : 0);
  const tokenCount = tokens > 0 ? ` - ${compact(tokens)} tok` : '';
  const speed = tokens > 0 && duration > 0 ? ` - ${Math.max(1, Math.round(tps))}tok/s` : '';
  return `${active ? 'Thinking...' : 'Thinking'} (${formatThinkingDuration(duration)})${tokenCount}${speed}`;
}

function toolSignature(message: ChatMessage, toolResults: Map<string, ChatMessage>, turnActive: boolean): string {
  return JSON.stringify((message.toolCalls ?? []).map((call) => {
    const result = toolResults.get(call.id);
    return [
      call.id,
      call.name,
      JSON.stringify(call.arguments ?? {}),
      result?.meta?.status ?? 'pending',
      result?.content.length ?? 0,
      result?.images?.length ?? 0,
      message.meta?.status ?? '',
      turnActive,
    ];
  }));
}

function toolIcon(name: string): string {
  if (name === 'get_active_page' || name === 'read_tab') return ICONS.page;
  if (name === 'list_tabs') return ICONS.tabs;
  if (name === 'open_tab' || name === 'navigate_tab') return ICONS.globe;
  if (name === 'search_web') return ICONS.compass;
  if (name === 'take_screenshot') return ICONS.camera;
  return ICONS.tools;
}

function renderToolCards(message: ChatMessage, toolResults: Map<string, ChatMessage>, turnActive: boolean): string {
  if (!message.toolCalls?.length) return '';
  return message.toolCalls.map((call) => renderOneToolCard(message, call, toolResults, turnActive)).join('');
}

function renderOneToolCard(
  assistant: ChatMessage,
  call: ToolCall,
  toolResults: Map<string, ChatMessage>,
  turnActive: boolean,
): string {
  const result = toolResults.get(call.id);
  const pending = !result;
  const unavailable = pending && !turnActive;
  const isError = result?.meta?.status === 'error';
  const isStopped = result?.meta?.status === 'stopped' || (unavailable && assistant.meta?.status !== 'streaming');
  const status = isError ? 'error' : isStopped ? 'stopped' : pending ? 'running' : 'done';
  const label = toolActionLabel(call.name, call.arguments ?? {});
  const key = `${assistant.id}:${call.id}`;
  const open = openToolCards.has(key);
  const icon = toolIcon(call.name);

  if (status === 'running') {
    return `
      <div class="tool-card running">
        <span class="spinner"></span>
        <span class="tool-label">${escapeHtml(label)}</span>
      </div>
    `;
  }

  const images = result?.images?.length
    ? result.images.map((image) => `<img src="${escapeHtml(image.dataUrl)}" alt="${escapeHtml(image.alt ?? 'Screenshot')}" loading="lazy">`).join('')
    : '';
  const stateText = status === 'done' ? 'done' : status;
  return `
    <details class="tool-card ${status === 'error' ? 'error' : ''}" data-key="${escapeHtml(key)}" ${open ? 'open' : ''}>
      <summary>
        <span class="tool-icon">${icon}</span>
        <span class="tool-label" title="${escapeHtml(label)}">${escapeHtml(label)}</span>
        <span class="tool-state ${status === 'error' ? 'error' : ''}">${escapeHtml(stateText)}</span>
        <svg class="tool-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 6 6 6-6 6"/></svg>
      </summary>
      <div class="tool-body">${escapeHtml(result?.content ?? 'This action was not run.')}${images}</div>
    </details>
  `;
}

function bindToolCardToggles(container: HTMLElement): void {
  for (const details of Array.from(container.querySelectorAll<HTMLDetailsElement>('details.tool-card'))) {
    const key = details.dataset.key ?? '';
    details.addEventListener('toggle', () => {
      if (details.open) openToolCards.add(key);
      else openToolCards.delete(key);
    });
  }
}

function updateThinkingHeaders(): void {
  const session = currentSession();
  if (!session) return;
  for (const message of session.messages) {
    if (message.role !== 'assistant') continue;
    const view = messageViews.get(message.id);
    if (!view || !view.thinking || view.thinking.hidden || !view.thinkingLabel) continue;
    const active = message.meta?.status === 'streaming' && !message.meta?.thinkingEndedAt;
    view.thinking.classList.toggle('active', active);
    view.thinkingLabel.textContent = thinkingLabel(message, active);
  }
}

function updateStatusBar(): void {
  const snapshot = state.snapshot;
  const session = snapshot?.session;
  const turn = session?.lastTurn;
  const runningHere = Boolean(snapshot?.running && snapshot.running.sessionId === session?.id && snapshot.running.status === 'streaming');
  const elapsed = turn ? (runningHere ? Date.now() - turn.startedAt : turn.elapsedMs) : 0;
  const completion = turn?.completionTokens ?? 0;
  const context = turn?.contextTokens ?? 0;
  const numCtx = snapshot?.settings.numCtx ?? 131072;

  contextStat.textContent = `${compact(context)} / ${compact(numCtx)} ctx`;
  contextStat.title = `${Math.round(context).toLocaleString()} context tokens / ${numCtx.toLocaleString()} NUM_CTX`;
  tokenStat.textContent = `${compact(completion)} tok`;
  tokenStat.title = `${Math.round(completion).toLocaleString()} completion tokens this turn${runningHere ? ' (live estimate)' : ''}`;
  timeStat.textContent = formatDuration(elapsed);
  timeStat.title = `Elapsed ${formatDuration(elapsed)}${runningHere ? ' and counting' : ''}`;

  const errored = turn?.status === 'error' || (!state.connected);
  statusDot.className = `status-dot${runningHere ? ' busy' : errored ? ' error' : ''}`;
}

function autoResizeInput(): void {
  messageInput.style.height = 'auto';
  messageInput.style.height = `${Math.min(108, Math.max(30, messageInput.scrollHeight))}px`;
}

function sendCurrentMessage(): void {
  if (isRunningHere()) return;
  const session = currentSession();
  const text = messageInput.value.trim();
  if (!session || !text || !state.connected || state.snapshot?.running) return;
  if (command({ type: 'send', sessionId: session.id, text })) {
    messageInput.value = '';
    autoResizeInput();
    requestAnimationFrame(() => scrollToBottom());
  }
}

function chooseSuggestion(prompt: string): void {
  if (!state.connected || state.snapshot?.running) return;
  messageInput.value = prompt;
  sendCurrentMessage();
}

function openPanel(kind: PanelKind): void {
  state.openPanel = kind;
  state.deleteConfirmId = null;
  if (kind === 'models') state.modelQuery = '';
  overlay.hidden = false;
  renderSheet();
  if (kind === 'models') {
    requestAnimationFrame(() => {
      const search = sheet.querySelector<HTMLInputElement>('#modelSearch');
      search?.focus();
      search?.setSelectionRange(search.value.length, search.value.length);
    });
  }
}

function closePanel(): void {
  state.openPanel = null;
  state.deleteConfirmId = null;
  overlay.hidden = true;
  if (!messageInput.disabled) messageInput.focus();
}

function renderSheet(): void {
  const kind = state.openPanel;
  if (!kind) return;
  const active = document.activeElement as HTMLElement | null;
  const preserveSearch = active?.id === 'modelSearch';
  const selectionStart = preserveSearch && active instanceof HTMLInputElement ? active.selectionStart : null;
  const selectionEnd = preserveSearch && active instanceof HTMLInputElement ? active.selectionEnd : null;
  const scrollTop = sheet.querySelector<HTMLElement>('.sheet-body')?.scrollTop ?? 0;

  if (kind === 'models') renderModelSheet();
  else if (kind === 'history') renderHistorySheet();
  else renderSettingsSheet();

  if (preserveSearch) {
    const search = sheet.querySelector<HTMLInputElement>('#modelSearch');
    if (search) {
      search.focus();
      if (selectionStart != null && selectionEnd != null) search.setSelectionRange(selectionStart, selectionEnd);
    }
  }
  const body = sheet.querySelector<HTMLElement>('.sheet-body');
  if (body) body.scrollTop = scrollTop;
}

function sheetHeader(title: string, subtitle: string, extra = ''): string {
  return `
    <header class="sheet-header">
      <div>
        <h2 id="sheetTitle">${escapeHtml(title)}</h2>
        <p>${escapeHtml(subtitle)}</p>
      </div>
      ${extra}
      <button class="sheet-close" type="button" data-action="closeSheet" aria-label="Close">${ICONS.close}</button>
    </header>
  `;
}

function renderModelSheet(): void {
  const snapshot = state.snapshot;
  const count = snapshot?.models.length ?? 0;
  const refreshIcon = `<button class="icon-button" type="button" data-action="refreshModels" title="Refresh models" aria-label="Refresh models"><span class="refresh-icon ${snapshot?.modelsLoading ? 'spin' : ''}">${ICONS.refresh}</span></button>`;
  sheet.innerHTML = `
    ${sheetHeader('Models', snapshot?.native === false ? 'OpenAI-compatible server' : 'Pulled from /v1/models', refreshIcon)}
    <div class="sheet-body">
      <div class="search-field">
        ${ICONS.search}
        <input id="modelSearch" type="search" placeholder="Filter ${count || ''} models…" value="${escapeHtml(state.modelQuery)}" autocomplete="off" spellcheck="false">
      </div>
      <div id="modelResults">${renderModelResults()}</div>
    </div>
    <footer class="sheet-footer">
      <div class="info-row"><span>Selected</span><code title="${escapeHtml(snapshot?.selectedModel?.id ?? '')}">${escapeHtml(modelDisplayName(snapshot?.selectedModel?.id))}</code></div>
      <div class="info-row"><span>Mode</span><code>${escapeHtml(serverMode(snapshot))}</code></div>
      <div class="info-row"><span>Context requested</span><code>${(snapshot?.settings.numCtx ?? 131072).toLocaleString()} tokens</code></div>
    </footer>
  `;
}

function serverMode(snapshot: AppSnapshot | null): string {
  if (!snapshot) return 'connecting';
  if (snapshot.native === true) return 'Ollama native · NUM_CTX enforced';
  if (snapshot.native === false) return 'OpenAI-compatible';
  return 'detecting…';
}

function modelChips(model: ModelInfo | null | undefined): string {
  if (!model) return '';
  const caps = model.capabilities ?? [];
  const meta: string[] = [];
  if (caps.includes('vision')) meta.push('<span class="mini-chip vision">vision</span>');
  if (caps.includes('tools')) meta.push('<span class="mini-chip">tools</span>');
  if (caps.includes('thinking')) meta.push('<span class="mini-chip">thinking</span>');
  if (model.contextLength) meta.push(`<span>${compact(model.contextLength)} ctx</span>`);
  return meta.join('');
}

function renderFeaturedModels(): string {
  const snapshot = state.snapshot;
  if (!snapshot) return '';
  const query = state.modelQuery.trim().toLowerCase();
  const featured = FEATURED_MODELS.filter((item) => (
    !query || item.modelId.toLowerCase().includes(query) || item.displayName.toLowerCase().includes(query)
  ));
  if (!featured.length) return '';
  const installed = new Set(snapshot.models.map((model) => model.id));
  const indexReady = snapshot.models.length > 0;

  const cards = featured.map((item) => {
    const selected = item.modelId === snapshot.selectedModel?.id;
    const model = snapshot.models.find((candidate) => candidate.id === item.modelId)
      ?? (selected ? snapshot.selectedModel ?? undefined : undefined);
    const missing = indexReady && !installed.has(item.modelId);
    return `
      <button class="featured-model ${selected ? 'selected' : ''}" type="button" data-action="chooseModel" data-model="${escapeHtml(item.modelId)}" title="${escapeHtml(item.modelId)}">
        <span class="featured-top">
          <span class="featured-name">${escapeHtml(item.displayName)}</span>
          <span class="featured-pick">${selected ? ICONS.check : ''}</span>
        </span>
        <span class="featured-id">${escapeHtml(item.modelId)}</span>
        <span class="featured-meta">
          ${modelChips(model)}
          ${missing ? '<span class="mini-chip missing">not in list</span>' : ''}
        </span>
      </button>
    `;
  }).join('');

  return `
    <section class="model-section">
      <div class="section-heading"><span>Featured Models</span><small>curated shortcuts</small></div>
      <div class="featured-grid">${cards}</div>
    </section>
  `;
}

function renderAllModels(): string {
  const snapshot = state.snapshot;
  if (!snapshot) return '<div class="empty-list">Connecting…</div>';
  const query = state.modelQuery.trim().toLowerCase();
  const filtered = snapshot.models.filter((model) => !query || model.id.toLowerCase().includes(query));

  if (!filtered.length) {
    if (snapshot.modelsLoading) {
      return `<div class="empty-list"><span class="spinner empty-spinner"></span><strong>Loading models</strong>Pulling the list from ${escapeHtml(snapshot.settings.baseUrl)}</div>`;
    }
    if (snapshot.modelsError) {
      return `<div class="empty-list"><strong>No models available</strong>${escapeHtml(snapshot.modelsError)}<div class="panel-actions"><button class="button" type="button" data-action="refreshModels">${ICONS.refresh}Try again</button></div></div>`;
    }
    return `<div class="empty-list"><strong>No matches</strong>Try a different filter.</div>`;
  }

  return filtered.map((model) => {
    const selected = model.id === snapshot.selectedModel?.id;
    const meta = modelChips(model);
    return `
      <button class="model-item ${selected ? 'selected' : ''}" type="button" data-action="chooseModel" data-model="${escapeHtml(model.id)}">
        <span class="model-item-main">
          <span class="model-item-name" title="${escapeHtml(model.id)}">${escapeHtml(model.id)}</span>
          ${meta ? `<span class="model-item-meta">${meta}</span>` : ''}
        </span>
        <span class="selected-check">${selected ? ICONS.check : ''}</span>
      </button>
    `;
  }).join('');
}

function renderModelResults(): string {
  const snapshot = state.snapshot;
  if (!snapshot) return '<div class="empty-list">Connecting…</div>';
  const allCount = snapshot.models.filter((model) => (
    !state.modelQuery.trim() || model.id.toLowerCase().includes(state.modelQuery.trim().toLowerCase())
  )).length;
  return `
    ${renderFeaturedModels()}
    <section class="model-section">
      <div class="section-heading"><span>All models</span><small>${allCount} shown</small></div>
      <div class="model-list" id="modelList">${renderAllModels()}</div>
    </section>
  `;
}

function renderHistorySheet(): void {
  const snapshot = state.snapshot;
  const sessions = snapshot?.sessions ?? [];
  sheet.innerHTML = `
    ${sheetHeader('Chats', `${sessions.length} conversation${sessions.length === 1 ? '' : 's'} on this browser`)}
    <div class="sheet-body">
      <div class="sheet-toolbar">
        <button class="button primary" type="button" data-action="newSession">New chat</button>
      </div>
      <div class="session-list">
        ${sessions.map((session) => {
          const active = session.id === snapshot?.activeSessionId;
          const running = snapshot?.running?.sessionId === session.id;
          const confirm = state.deleteConfirmId === session.id;
          return `
            <div class="session-item ${active ? 'active' : ''}">
              <button class="session-main" type="button" data-action="selectSession" data-id="${escapeHtml(session.id)}">
                <span class="session-title">${escapeHtml(session.title || 'New chat')}${running ? ' · responding' : ''}</span>
                <span class="session-preview">${escapeHtml(session.preview || 'No messages yet')}</span>
                <span class="session-time">${escapeHtml(relativeTime(session.updatedAt))} · ${session.messageCount} messages</span>
              </button>
              <button class="session-delete ${confirm ? 'confirm' : ''}" type="button" data-action="deleteSession" data-id="${escapeHtml(session.id)}" title="${confirm ? 'Click again to delete' : 'Delete chat'}" aria-label="Delete chat" ${running ? 'disabled' : ''}>
                ${confirm ? ICONS.check : ICONS.trash}
              </button>
            </div>
          `;
        }).join('')}
      </div>
    </div>
  `;
}

function renderThemeOptions(current: ThemePreference): string {
  const options: Array<{ value: ThemePreference; label: string; icon: string }> = [
    { value: 'system', label: 'System', icon: ICONS.monitor },
    { value: 'light', label: 'Light', icon: ICONS.sun },
    { value: 'dark', label: 'Dark', icon: ICONS.moon },
  ];
  return options.map((option) => `
    <label class="theme-option">
      <input type="radio" name="theme" value="${option.value}" ${option.value === current ? 'checked' : ''}>
      <span class="theme-option-body">${option.icon}<span>${option.label}</span></span>
    </label>
  `).join('');
}

function renderSettingsSheet(): void {
  const snapshot = state.snapshot;
  const settings = snapshot?.settings;
  const model = snapshot?.selectedModel;
  const theme = settings?.theme ?? 'system';
  const toolRounds = settings?.maxToolRounds ?? DEFAULT_MAX_TOOL_ROUNDS;
  const presets = [8192, 16384, 32768, 65536, 131072];
  const toolRoundPresets = [16, 32, 64, 128];
  const caps = model?.capabilities ?? [];
  const contextHint = model?.contextLength
    ? `Model reports ${model.contextLength.toLocaleString()} native context tokens.`
    : 'Context length is reported by the server when available.';
  const modelMeta = [
    ...caps.map((cap) => `<span class="mini-chip ${cap === 'vision' ? 'vision' : ''}">${escapeHtml(cap)}</span>`),
    ...(model?.contextLength ? [`<span class="mini-chip">${escapeHtml(compact(model.contextLength))} ctx</span>`] : []),
  ].join('');

  sheet.innerHTML = `
    ${sheetHeader('Settings', 'Appearance, connection, and limits')}
    <form class="sheet-body" id="settingsForm">
      <div class="field">
        <label>Appearance <small>theme</small></label>
        <div class="theme-options" role="radiogroup" aria-label="Appearance theme">
          ${renderThemeOptions(theme)}
        </div>
        <p class="field-hint">System follows your browser’s light or dark preference.</p>
      </div>
      <div class="field">
        <label for="baseUrlInput">Server URL <small>OpenAI-compatible base</small></label>
        <input id="baseUrlInput" name="baseUrl" type="url" value="${escapeHtml(settings?.baseUrl ?? '')}" spellcheck="false" autocomplete="off" required>
        <p class="field-hint">${escapeHtml(serverMode(snapshot))}</p>
      </div>
      <div class="field">
        <label for="numCtxInput">Context window (NUM_CTX) <small>tokens</small></label>
        <input id="numCtxInput" name="numCtx" type="number" min="512" max="1048576" step="1" value="${settings?.numCtx ?? 131072}" required>
        <div class="preset-row">
          ${presets.map((value) => `<button class="preset" type="button" data-action="setCtx" data-value="${value}">${compact(value)}</button>`).join('')}
        </div>
        <p class="field-hint">${escapeHtml(contextHint)} Applied through Ollama’s native API. Default is 131,072.</p>
      </div>
      <div class="field">
        <label for="maxToolRoundsInput">Max tool rounds <small>per response</small></label>
        <input id="maxToolRoundsInput" name="maxToolRounds" type="number" min="1" max="${MAX_TOOL_ROUNDS}" step="1" value="${toolRounds}" required>
        <div class="preset-row">
          ${toolRoundPresets.map((value) => `<button class="preset" type="button" data-action="setToolRounds" data-value="${value}">${value}</button>`).join('')}
        </div>
        <p class="field-hint">How many tool-call rounds the agent can run in one response. Raise this for long research tasks. Default is ${DEFAULT_MAX_TOOL_ROUNDS}.</p>
      </div>
      <div class="info-card">
        <div class="info-card-title"><span class="status-dot ${snapshot?.modelsError ? 'error' : ''}"></span>${escapeHtml(model?.id ?? settings?.model ?? 'No model selected')}</div>
        <div class="cap-chips">${modelMeta || '<span class="mini-chip">capabilities unknown</span>'}</div>
        <div class="info-row"><span>Server mode</span><code>${escapeHtml(serverMode(snapshot))}</code></div>
        <div class="info-row"><span>Models found</span><code>${snapshot?.models.length ?? 0}</code></div>
        ${snapshot?.modelsError ? `<p class="inline-error">${escapeHtml(snapshot.modelsError)}</p>` : ''}
      </div>
      <div class="settings-actions">
        <button class="button primary" type="submit">Save settings</button>
      </div>
      <p class="settings-note">Chats, settings, and screenshots are stored locally in this browser. Page content and screenshots are sent only to the model server above when needed.</p>
    </form>
  `;
}

function handleSheetClick(event: Event): void {
  const target = (event.target as HTMLElement).closest<HTMLElement>('[data-action]');
  if (!target) return;
  const action = target.dataset.action;
  switch (action) {
    case 'closeSheet':
      closePanel();
      break;
    case 'chooseModel': {
      const model = target.dataset.model;
      if (!model) return;
      command({ type: 'setSettings', patch: { model } });
      closePanel();
      break;
    }
    case 'chooseSession':
    case 'selectSession': {
      const id = target.dataset.id;
      if (!id) return;
      command({ type: 'selectSession', sessionId: id });
      closePanel();
      break;
    }
    case 'newSession':
      command({ type: 'newSession' });
      closePanel();
      break;
    case 'deleteSession': {
      const id = target.dataset.id;
      if (!id) return;
      if (state.deleteConfirmId === id) {
        command({ type: 'deleteSession', sessionId: id });
        state.deleteConfirmId = null;
        if (state.deleteConfirmTimer) clearTimeout(state.deleteConfirmTimer);
        renderSheet();
      } else {
        state.deleteConfirmId = id;
        if (state.deleteConfirmTimer) clearTimeout(state.deleteConfirmTimer);
        state.deleteConfirmTimer = setTimeout(() => {
          if (state.deleteConfirmId === id) {
            state.deleteConfirmId = null;
            if (state.openPanel === 'history') renderSheet();
          }
        }, 3200);
        renderSheet();
      }
      break;
    }
    case 'refreshModels':
      command({ type: 'refreshModels' });
      showToast('Refreshing models…');
      break;
    case 'setCtx': {
      const input = sheet.querySelector<HTMLInputElement>('#numCtxInput');
      if (input && target.dataset.value) input.value = target.dataset.value;
      break;
    }
    case 'setToolRounds': {
      const input = sheet.querySelector<HTMLInputElement>('#maxToolRoundsInput');
      if (input && target.dataset.value) input.value = target.dataset.value;
      break;
    }
    default:
      break;
  }
}

function handleSheetSubmit(event: Event): void {
  const form = event.target as HTMLFormElement;
  if (form.id !== 'settingsForm') return;
  event.preventDefault();
  const formData = new FormData(form);
  const baseUrl = String(formData.get('baseUrl') ?? '').trim();
  const numCtx = Number(formData.get('numCtx'));
  const maxToolRounds = Number(formData.get('maxToolRounds'));
  const theme = normalizeThemePreference(formData.get('theme'));
  if (!baseUrl) {
    showToast('Enter a server URL.', true);
    return;
  }
  if (!Number.isFinite(numCtx) || numCtx < 512 || numCtx > 1_048_576) {
    showToast('NUM_CTX must be between 512 and 1,048,576.', true);
    return;
  }
  if (!Number.isFinite(maxToolRounds) || maxToolRounds < 1 || maxToolRounds > MAX_TOOL_ROUNDS) {
    showToast(`Max tool rounds must be between 1 and ${MAX_TOOL_ROUNDS}.`, true);
    return;
  }
  command({
    type: 'setSettings',
    patch: {
      baseUrl,
      numCtx: Math.round(numCtx),
      maxToolRounds: Math.round(maxToolRounds),
      theme,
    },
  });
  closePanel();
  showToast('Settings saved.');
}

function handleSuggestionClick(event: Event): void {
  const target = (event.target as HTMLElement).closest<HTMLElement>('[data-suggestion]');
  if (!target?.dataset.suggestion) return;
  chooseSuggestion(target.dataset.suggestion);
}

function bindStaticEvents(): void {
  modelButton.addEventListener('click', () => {
    if (state.openPanel === 'models') closePanel();
    else openPanel('models');
  });
  historyButton.addEventListener('click', () => {
    if (state.openPanel === 'history') closePanel();
    else openPanel('history');
  });
  settingsButton.addEventListener('click', () => {
    if (state.openPanel === 'settings') closePanel();
    else openPanel('settings');
  });
  serverBannerButton.addEventListener('click', () => openPanel('settings'));
  newChatButton.addEventListener('click', () => {
    command({ type: 'newSession' });
    closePanel();
    messageInput.focus();
  });
  otherRunStop.addEventListener('click', () => command({ type: 'stop' }));
  messageInput.addEventListener('input', autoResizeInput);
  messageInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      if (!isRunningHere()) sendCurrentMessage();
    }
  });
  sendButton.addEventListener('click', () => {
    if (isRunningHere()) {
      command({ type: 'stop' });
      return;
    }
    sendCurrentMessage();
  });
  suggestionsEl.addEventListener('click', handleSuggestionClick);
  chatScroll.addEventListener('wheel', markUserScrollIntent, { passive: true });
  chatScroll.addEventListener('touchmove', markUserScrollIntent, { passive: true });
  chatScroll.addEventListener('keydown', (event) => {
    if (['ArrowUp', 'PageUp', 'Home'].includes(event.key)) markUserScrollIntent();
  });
  overlay.addEventListener('click', (event) => {
    if ((event.target as HTMLElement).dataset.action === 'closeOverlay') closePanel();
  });
  sheet.addEventListener('click', handleSheetClick);
  sheet.addEventListener('submit', handleSheetSubmit);
  sheet.addEventListener('input', (event) => {
    const target = event.target as HTMLInputElement;
    if (target.id !== 'modelSearch') return;
    state.modelQuery = target.value;
    const results = sheet.querySelector<HTMLElement>('#modelResults');
    if (results) results.innerHTML = renderModelResults();
  });
  sheet.addEventListener('change', (event) => {
    const target = event.target as HTMLInputElement;
    if (target.name !== 'theme') return;
    const theme = normalizeThemePreference(target.value);
    applyTheme(theme);
    command({ type: 'setSettings', patch: { theme } });
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && state.openPanel) closePanel();
  });
}

function boot(): void {
  bindStaticEvents();
  renderHeader();
  renderConnectionState();
  renderComposerState();
  updateStatusBar();
  void preloadStoredTheme();
  connectPort();
  statusTimer = window.setInterval(() => {
    updateStatusBar();
    updateThinkingHeaders();
  }, 500);
  window.addEventListener('unload', () => {
    if (statusTimer) clearInterval(statusTimer);
    port?.disconnect();
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', boot, { once: true });
} else {
  boot();
}

