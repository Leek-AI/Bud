export type MessageRole = 'user' | 'assistant' | 'tool';

export type MessageStatus = 'streaming' | 'done' | 'stopped' | 'error';

export interface Usage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface ImageAttachment {
  dataUrl: string;
  alt?: string;
}

export interface MessageMeta {
  status?: MessageStatus;
  error?: string;
  model?: string;
  thinkingStartedAt?: number;
  thinkingEndedAt?: number;
  thinkingMs?: number;
  thinkingTokens?: number;
  thinkingTps?: number;
  contentStartedAt?: number;
  contentTokens?: number;
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  elapsedMs?: number;
  tps?: number;
  usage?: Usage;
}

export interface ChatMessage {
  id: string;
  role: MessageRole;
  content: string;
  reasoning?: string;
  createdAt: number;
  toolCalls?: ToolCall[];
  toolCallId?: string;
  toolName?: string;
  images?: ImageAttachment[];
  meta?: MessageMeta;
}

export interface TurnStats {
  startedAt: number;
  endedAt?: number;
  elapsedMs: number;
  promptTokens: number;
  completionTokens: number;
  contextTokens: number;
  status: MessageStatus;
  model: string;
  error?: string;
}

export interface Session {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messages: ChatMessage[];
  lastTurn?: TurnStats;
}

export interface SessionSummary {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  preview: string;
  messageCount: number;
}

export interface ModelInfo {
  id: string;
  capabilities?: string[];
  contextLength?: number;
  parameterSize?: string;
  quantization?: string;
  family?: string;
}

export type ThemePreference = 'system' | 'light' | 'dark';

export interface Settings {
  baseUrl: string;
  model: string;
  numCtx: number;
  maxToolRounds: number;
  theme: ThemePreference;
}

export interface RunningState {
  sessionId: string;
  startedAt: number;
  status: MessageStatus;
  model: string;
}

export interface AppSnapshot {
  version: string;
  settings: Settings;
  native: boolean | null;
  models: ModelInfo[];
  modelsLoading: boolean;
  modelsError: string | null;
  selectedModel: ModelInfo | null;
  sessions: SessionSummary[];
  session: Session | null;
  activeSessionId: string | null;
  running: RunningState | null;
}

export interface AssistantDeltaEvent {
  type: 'assistantDelta';
  sessionId: string;
  messageId: string;
  field: 'content' | 'reasoning';
  text: string;
  meta: Partial<MessageMeta>;
  turn: TurnStats;
}

export interface SnapshotEvent {
  type: 'snapshot';
  snapshot: AppSnapshot;
}

export interface NoticeEvent {
  type: 'notice';
  level: 'info' | 'error';
  message: string;
}

export type EngineEvent = SnapshotEvent | AssistantDeltaEvent | NoticeEvent;

export type PopupCommand =
  | { type: 'sync' }
  | { type: 'send'; sessionId: string; text: string }
  | { type: 'stop' }
  | { type: 'newSession' }
  | { type: 'selectSession'; sessionId: string }
  | { type: 'deleteSession'; sessionId: string }
  | { type: 'setSettings'; patch: Partial<Settings> }
  | { type: 'refreshModels' };

export interface ToolDefinition {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface ChatResult {
  content: string;
  reasoning: string;
  toolCalls: ToolCall[];
  usage?: Usage;
  doneReason?: string;
}

export interface ToolCallResult {
  content: string;
  images?: ImageAttachment[];
  isError?: boolean;
  meta?: Record<string, unknown>;
}
