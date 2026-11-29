import type {
  ChatResult,
  ImageAttachment,
  ModelInfo,
  ToolCall,
  ToolDefinition,
  Usage,
} from '../shared/types';
import {
  normalizeBaseUrl,
  rootUrlFromBase,
  safeErrorMessage,
  uid,
  usageFromCounts,
} from '../shared/utils';

export interface ApiChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  images?: ImageAttachment[];
  toolCalls?: ToolCall[];
  toolCallId?: string;
  toolName?: string;
}

export interface StreamHandlers {
  onContentDelta: (text: string) => void;
  onReasoningDelta: (text: string) => void;
}

export interface StreamOptions {
  baseUrl: string;
  model: string;
  numCtx: number;
  messages: ApiChatMessage[];
  tools: ToolDefinition[];
  think: boolean;
  signal: AbortSignal;
  handlers: StreamHandlers;
}

export class ApiError extends Error {
  status: number;

  constructor(message: string, status = 0) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

function timeoutSignal(ms: number): AbortSignal {
  if (typeof AbortSignal !== 'undefined' && 'timeout' in AbortSignal) {
    return AbortSignal.timeout(ms);
  }
  const controller = new AbortController();
  setTimeout(() => controller.abort(), ms);
  return controller.signal;
}

export async function extractApiError(response: Response): Promise<ApiError> {
  let detail = '';
  try {
    detail = await response.text();
  } catch {
    // Ignore body read failures.
  }
  try {
    const parsed = JSON.parse(detail);
    detail = parsed.error?.message ?? parsed.error ?? parsed.message ?? detail;
  } catch {
    // Body is plain text.
  }
  detail = String(detail).replace(/\s+/g, ' ').trim();
  if (detail.length > 700) detail = `${detail.slice(0, 700)}…`;
  const suffix = detail ? ` ${detail}` : '';
  return new ApiError(`Server returned HTTP ${response.status}.${suffix}`, response.status);
}

export async function fetchOpenAIModels(baseUrl: string, signal?: AbortSignal): Promise<ModelInfo[]> {
  const response = await fetch(`${normalizeBaseUrl(baseUrl)}/models`, {
    headers: { Accept: 'application/json' },
    signal: signal ?? timeoutSignal(15000),
  });
  if (!response.ok) throw await extractApiError(response);
  const payload = await response.json() as {
    data?: Array<{ id?: string; owned_by?: string; created?: number }>;
    models?: Array<{ id?: string; name?: string }>;
  };
  const raw = Array.isArray(payload.data) ? payload.data : Array.isArray(payload.models) ? payload.models : [];
  return raw
    .map((item) => ({
      id: String(('id' in item ? item.id : undefined) ?? ('name' in item ? item.name : '') ?? '').trim(),
    }))
    .filter((item) => Boolean(item.id))
    .map((item) => ({ id: item.id }));
}

export async function fetchOllamaTags(rootUrl: string, signal?: AbortSignal): Promise<ModelInfo[]> {
  const response = await fetch(`${rootUrl}/api/tags`, {
    headers: { Accept: 'application/json' },
    signal: signal ?? timeoutSignal(15000),
  });
  if (!response.ok) throw await extractApiError(response);
  const payload = await response.json() as {
    models?: Array<{
      name?: string;
      model?: string;
      details?: { parameter_size?: string; quantization_level?: string; family?: string };
    }>;
  };
  return (payload.models ?? [])
    .map((item) => ({
      id: String(item.name ?? item.model ?? '').trim(),
      parameterSize: item.details?.parameter_size,
      quantization: item.details?.quantization_level,
      family: item.details?.family,
    }))
    .filter((item) => Boolean(item.id));
}

export async function detectOllamaNative(rootUrl: string): Promise<boolean> {
  try {
    const response = await fetch(`${rootUrl}/api/version`, {
      headers: { Accept: 'application/json' },
      signal: timeoutSignal(3500),
    });
    if (!response.ok) return false;
    const payload = await response.json() as { version?: string };
    return typeof payload.version === 'string';
  } catch {
    return false;
  }
}

export async function fetchOllamaModelInfo(rootUrl: string, model: string): Promise<ModelInfo | null> {
  try {
    const response = await fetch(`${rootUrl}/api/show`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ model }),
      signal: timeoutSignal(12000),
    });
    if (!response.ok) return null;
    const payload = await response.json() as {
      capabilities?: string[];
      model_info?: Record<string, unknown>;
      details?: { parameter_size?: string; quantization_level?: string; family?: string };
    };
    const contextEntry = Object.entries(payload.model_info ?? {})
      .find(([key]) => /\.context_length$/i.test(key));
    const contextLength = contextEntry ? Number(contextEntry[1]) : undefined;
    return {
      id: model,
      capabilities: Array.isArray(payload.capabilities) ? payload.capabilities : undefined,
      contextLength: Number.isFinite(contextLength) ? contextLength : undefined,
      parameterSize: payload.details?.parameter_size,
      quantization: payload.details?.quantization_level,
      family: payload.details?.family,
    };
  } catch {
    return null;
  }
}

function dataUrlToBase64(dataUrl: string): string {
  const comma = dataUrl.indexOf(',');
  return comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
}

function parseToolArguments(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  if (typeof value === 'string' && value.trim()) {
    try {
      const parsed = JSON.parse(value);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? parsed as Record<string, unknown>
        : { __raw: value };
    } catch {
      return { __raw: value };
    }
  }
  return {};
}

function normalizeToolCall(raw: any, fallbackId: string): ToolCall {
  const fn = raw?.function ?? raw ?? {};
  return {
    id: String(raw?.id ?? fn.id ?? fallbackId),
    name: String(fn.name ?? raw?.name ?? '').trim(),
    arguments: parseToolArguments(fn.arguments ?? raw?.arguments),
  };
}

function mergeNativeToolCalls(current: ToolCall[], rawCalls: any[]): ToolCall[] {
  const next = [...current];
  rawCalls.forEach((raw, index) => {
    const call = normalizeToolCall(raw, `call_${uid().slice(0, 10)}_${index}`);
    if (!call.name) return;
    const existing = next.find((item) => item.id === call.id);
    if (existing) {
      if (call.name) existing.name = call.name;
      if (Object.keys(call.arguments).length) existing.arguments = call.arguments;
    } else {
      next.push(call);
    }
  });
  return next;
}

function nativeMessages(messages: ApiChatMessage[]): unknown[] {
  return messages.map((message) => {
    if (message.role === 'tool') {
      return {
        role: 'tool',
        content: message.content,
        tool_name: message.toolName ?? '',
        ...(message.images?.length ? { images: message.images.map((image) => dataUrlToBase64(image.dataUrl)) } : {}),
      };
    }
    if (message.role === 'assistant') {
      return {
        role: 'assistant',
        content: message.content,
        ...(message.toolCalls?.length
          ? {
              tool_calls: message.toolCalls.map((call) => ({
                id: call.id,
                function: { name: call.name, arguments: call.arguments },
              })),
            }
          : {}),
      };
    }
    return {
      role: message.role,
      content: message.content,
      ...(message.images?.length ? { images: message.images.map((image) => dataUrlToBase64(image.dataUrl)) } : {}),
    };
  });
}

function openAIContent(content: string, images?: ImageAttachment[]): unknown {
  if (!images?.length) return content;
  return [
    { type: 'text', text: content || 'Look at the attached image.' },
    ...images.map((image) => ({
      type: 'image_url',
      image_url: { url: image.dataUrl },
    })),
  ];
}

function openAIMessages(messages: ApiChatMessage[]): unknown[] {
  const out: unknown[] = [];
  for (const message of messages) {
    if (message.role === 'tool') {
      out.push({
        role: 'tool',
        tool_call_id: message.toolCallId ?? '',
        content: message.content,
      });
      if (message.images?.length) {
        out.push({
          role: 'user',
          content: openAIContent(
            `A screenshot captured by the ${message.toolName || 'take_screenshot'} tool is attached. Inspect it as needed for the task.`,
            message.images,
          ),
        });
      }
      continue;
    }
    if (message.role === 'assistant') {
      out.push({
        role: 'assistant',
        content: message.content || null,
        ...(message.toolCalls?.length
          ? {
              tool_calls: message.toolCalls.map((call) => ({
                id: call.id,
                type: 'function',
                function: { name: call.name, arguments: JSON.stringify(call.arguments ?? {}) },
              })),
            }
          : {}),
      });
      continue;
    }
    out.push({
      role: message.role,
      content: openAIContent(message.content, message.images),
    });
  }
  return out;
}

function normalizeUsage(usage: any): Usage | undefined {
  if (!usage || typeof usage !== 'object') return undefined;
  const prompt = Number(usage.prompt_tokens ?? usage.promptTokens ?? usage.prompt_eval_count ?? 0);
  const completion = Number(usage.completion_tokens ?? usage.completionTokens ?? usage.eval_count ?? 0);
  const total = Number(usage.total_tokens ?? usage.totalTokens ?? (prompt + completion));
  if (![prompt, completion, total].every(Number.isFinite)) return undefined;
  return usageFromCounts(prompt, completion) ?? { promptTokens: prompt, completionTokens: completion, totalTokens: total };
}

function contentText(value: any): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    return value.map((part) => {
      if (typeof part === 'string') return part;
      return String(part?.text ?? part?.content ?? '');
    }).join('');
  }
  return '';
}

export async function streamNativeChat(options: StreamOptions): Promise<ChatResult> {
  const root = rootUrlFromBase(options.baseUrl);
  const body: Record<string, unknown> = {
    model: options.model,
    messages: nativeMessages(options.messages),
    stream: true,
    options: { num_ctx: options.numCtx },
  };
  if (options.tools.length) body.tools = options.tools;
  if (options.think) body.think = true;

  const response = await fetch(`${root}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/x-ndjson, application/json' },
    body: JSON.stringify(body),
    signal: options.signal,
  });
  if (!response.ok) throw await extractApiError(response);
  if (!response.body) throw new ApiError('The server returned an empty response stream.');

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let content = '';
  let reasoning = '';
  let usage: Usage | undefined;
  let doneReason: string | undefined;
  let toolCalls: ToolCall[] = [];

  const handleLine = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let payload: any;
    try {
      payload = JSON.parse(trimmed);
    } catch {
      return;
    }
    if (payload.error) throw new ApiError(String(payload.error));
    const message = payload.message;
    if (message) {
      if (typeof message.thinking === 'string' && message.thinking) {
        reasoning += message.thinking;
        options.handlers.onReasoningDelta(message.thinking);
      }
      if (typeof message.content === 'string' && message.content) {
        content += message.content;
        options.handlers.onContentDelta(message.content);
      }
      if (Array.isArray(message.tool_calls) && message.tool_calls.length) {
        toolCalls = mergeNativeToolCalls(toolCalls, message.tool_calls);
      }
    }
    if (payload.done) {
      doneReason = payload.done_reason;
      if (payload.prompt_eval_count != null || payload.eval_count != null) {
        usage = normalizeUsage({
          prompt_eval_count: payload.prompt_eval_count,
          eval_count: payload.eval_count,
        });
      }
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) handleLine(line);
  }
  buffer += decoder.decode();
  if (buffer.trim()) handleLine(buffer);

  if (!usage) {
    const completion = Math.max(1, Math.ceil((content.length + reasoning.length) / 3.5));
    usage = usageFromCounts(0, completion);
    usage.totalTokens = usage.completionTokens;
  }

  return {
    content,
    reasoning,
    toolCalls,
    usage,
    doneReason,
  };
}

function parseOpenAIToolDeltas(
  accumulator: Map<number, { id: string; name: string; arguments: string }>,
  deltaToolCalls: any[],
): void {
  for (const raw of deltaToolCalls) {
    const index = Number(raw?.index ?? accumulator.size);
    const existing = accumulator.get(index) ?? { id: '', name: '', arguments: '' };
    if (raw?.id) existing.id = String(raw.id);
    if (raw?.function?.name) existing.name += String(raw.function.name);
    if (typeof raw?.function?.arguments === 'string') existing.arguments += raw.function.arguments;
    else if (raw?.function?.arguments && typeof raw.function.arguments === 'object') {
      existing.arguments = JSON.stringify(raw.function.arguments);
    }
    accumulator.set(index, existing);
  }
}

function finalizeOpenAIToolCalls(accumulator: Map<number, { id: string; name: string; arguments: string }>): ToolCall[] {
  return [...accumulator.entries()]
    .sort(([a], [b]) => a - b)
    .map(([index, item]) => ({
      id: item.id || `call_${uid().slice(0, 10)}_${index}`,
      name: item.name.trim(),
      arguments: parseToolArguments(item.arguments),
    }))
    .filter((call) => Boolean(call.name));
}

function processOpenAIChunk(payload: any, state: {
  content: string;
  reasoning: string;
  usage?: Usage;
  doneReason?: string;
  toolCalls: Map<number, { id: string; name: string; arguments: string }>;
}, handlers: StreamHandlers): void {
  if (payload?.error) {
    throw new ApiError(String(payload.error.message ?? payload.error));
  }
  if (payload?.usage) state.usage = normalizeUsage(payload.usage) ?? state.usage;
  const choices = Array.isArray(payload?.choices) ? payload.choices : [];
  for (const choice of choices) {
    const delta = choice?.delta ?? choice?.message ?? {};
    const reasoning = delta.reasoning_content ?? delta.reasoning ?? delta.thinking;
    if (typeof reasoning === 'string' && reasoning) {
      state.reasoning += reasoning;
      handlers.onReasoningDelta(reasoning);
    }
    const text = contentText(delta.content);
    if (text) {
      state.content += text;
      handlers.onContentDelta(text);
    }
    if (Array.isArray(delta.tool_calls)) {
      parseOpenAIToolDeltas(state.toolCalls, delta.tool_calls);
    }
    if (choice?.finish_reason) state.doneReason = String(choice.finish_reason);
  }
}

export async function streamOpenAIChat(options: StreamOptions): Promise<ChatResult> {
  const base = normalizeBaseUrl(options.baseUrl);
  const body: Record<string, unknown> = {
    model: options.model,
    messages: openAIMessages(options.messages),
    stream: true,
    stream_options: { include_usage: true },
  };
  if (options.tools.length) {
    body.tools = options.tools;
    body.tool_choice = 'auto';
  }

  const response = await fetch(`${base}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream, application/json' },
    body: JSON.stringify(body),
    signal: options.signal,
  });
  if (!response.ok) throw await extractApiError(response);
  if (!response.body) throw new ApiError('The server returned an empty response stream.');

  const contentType = response.headers.get('content-type') ?? '';
  const state = {
    content: '',
    reasoning: '',
    usage: undefined as Usage | undefined,
    doneReason: undefined as string | undefined,
    toolCalls: new Map<number, { id: string; name: string; arguments: string }>(),
  };

  if (contentType.includes('application/json') && !contentType.includes('event-stream')) {
    const payload = await response.json();
    if (payload?.choices?.[0]?.message) {
      const message = payload.choices[0].message;
      processOpenAIChunk({
        choices: [{
          message: {
            ...message,
            tool_calls: message.tool_calls?.map((call: any, index: number) => ({ ...call, index })),
          },
          finish_reason: payload.choices[0].finish_reason,
        }],
        usage: payload.usage,
      }, state, options.handlers);
    }
  } else {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let sawDone = false;
    const handleLine = (line: string) => {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith(':')) return;
      let data = trimmed;
      if (data.startsWith('data:')) data = data.slice(5).trim();
      if (data === '[DONE]') {
        sawDone = true;
        return;
      }
      if (!data || (!data.startsWith('{') && !data.startsWith('['))) return;
      try {
        processOpenAIChunk(JSON.parse(data), state, options.handlers);
      } catch (error) {
        if (error instanceof ApiError) throw error;
      }
    };

    while (!sawDone) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';
      for (const line of lines) handleLine(line);
    }
    buffer += decoder.decode();
    if (buffer.trim() && !sawDone) handleLine(buffer);
  }

  const toolCalls = finalizeOpenAIToolCalls(state.toolCalls);
  if (!state.usage) {
    const completion = Math.max(1, Math.ceil((state.content.length + state.reasoning.length) / 3.5));
    state.usage = usageFromCounts(0, completion);
    state.usage.totalTokens = state.usage.completionTokens;
  }

  return {
    content: state.content,
    reasoning: state.reasoning,
    toolCalls,
    usage: state.usage,
    doneReason: state.doneReason,
  };
}

export function isNativeUnavailable(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false;
  return error.status === 404 || error.status === 405;
}

export function friendlyNetworkError(error: unknown, baseUrl: string): string {
  const message = safeErrorMessage(error);
  if (/failed to fetch|networkerror|network error|load failed/i.test(message)) {
    return `Could not reach ${normalizeBaseUrl(baseUrl)}. Check the server URL and that the server allows requests from the extension.`;
  }
  return message;
}
