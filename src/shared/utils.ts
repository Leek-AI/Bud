import {
  DEFAULT_BASE_URL,
  DEFAULT_MAX_TOOL_ROUNDS,
  DEFAULT_NUM_CTX,
  DEFAULT_THEME,
  MAX_TOOL_ROUNDS,
} from './constants';
import type { ChatMessage, Settings, ThemePreference, Usage } from './types';

export function uid(prefix = ''): string {
  const random = typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  return prefix ? `${prefix}_${random}` : random;
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function normalizeBaseUrl(raw: string): string {
  let value = String(raw ?? '').trim();
  if (!value) value = DEFAULT_BASE_URL;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) value = `http://${value}`;
  value = value.replace(/\/+$/, '');
  if (!/\/v1$/i.test(value)) value = `${value}/v1`;
  return value;
}

export function rootUrlFromBase(baseUrl: string): string {
  return normalizeBaseUrl(baseUrl).replace(/\/v1$/i, '');
}

export function normalizeThemePreference(value: unknown): ThemePreference {
  return value === 'light' || value === 'dark' ? value : DEFAULT_THEME;
}

export function normalizeSettings(input: Partial<Settings> | null | undefined): Settings {
  const raw = input ?? {};
  const parsedCtx = Number(raw.numCtx ?? DEFAULT_NUM_CTX);
  const parsedToolRounds = Number(raw.maxToolRounds ?? DEFAULT_MAX_TOOL_ROUNDS);
  return {
    baseUrl: normalizeBaseUrl(String(raw.baseUrl ?? DEFAULT_BASE_URL)),
    model: String(raw.model ?? '').trim() || 'lfm3-vl:2b',
    numCtx: Math.round(clamp(Number.isFinite(parsedCtx) ? parsedCtx : DEFAULT_NUM_CTX, 512, 1_048_576)),
    maxToolRounds: Math.round(clamp(
      Number.isFinite(parsedToolRounds) ? parsedToolRounds : DEFAULT_MAX_TOOL_ROUNDS,
      1,
      MAX_TOOL_ROUNDS,
    )),
    theme: normalizeThemePreference(raw.theme),
  };
}

export function estimateTokens(text: string | null | undefined): number {
  if (!text) return 0;
  return Math.max(1, Math.ceil(text.length / 3.5));
}

export function estimateMessageTokens(message: Pick<ChatMessage, 'content' | 'reasoning' | 'toolCalls' | 'images'>): number {
  let total = estimateTokens(message.content) + estimateTokens(message.reasoning);
  if (message.toolCalls?.length) {
    total += estimateTokens(JSON.stringify(message.toolCalls));
  }
  if (message.images?.length) {
    total += message.images.length * 900;
  }
  return total + 8;
}

export function usageFromCounts(promptTokens: number, completionTokens: number): Usage {
  return {
    promptTokens: Math.max(0, Math.round(promptTokens)),
    completionTokens: Math.max(0, Math.round(completionTokens)),
    totalTokens: Math.max(0, Math.round(promptTokens + completionTokens)),
  };
}

export function safeErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  try {
    return JSON.stringify(error);
  } catch {
    return 'Unknown error';
  }
}

export function truncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  const marker = '\n\n[Content truncated to fit the context window]';
  return `${text.slice(0, Math.max(0, maxChars - marker.length)).trimEnd()}${marker}`;
}

export function pluralize(count: number, singular: string, plural = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

export function isAbortError(error: unknown): boolean {
  return error instanceof DOMException
    ? error.name === 'AbortError'
    : error instanceof Error && /abort/i.test(`${error.name} ${error.message}`);
}

