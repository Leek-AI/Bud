export const APP_NAME = 'Bud';

export const DEFAULT_BASE_URL = 'http://localhost:11434/v1';
export const LEGACY_DEFAULT_BASE_URL = 'http://192.168.31.13:11434/v1';
export const DEFAULT_MODEL = 'lfm3-vl:2b';
export const DEFAULT_NUM_CTX = 131072;
export const DEFAULT_THEME = 'system' as const;
export const DEFAULT_MAX_TOOL_ROUNDS = 32;
export const MAX_TOOL_ROUNDS = 200;

export const STORAGE_KEYS = {
  settings: 'bud.settings.v1',
  sessions: 'bud.sessions.v1',
  activeSession: 'bud.activeSession.v1',
  models: 'bud.models.v1',
  capabilities: 'bud.capabilities.v1',
  native: 'bud.native.v1',
} as const;

export const PAGE_EXTRACT_MAX_CHARS = 24000;
export const TOOL_RESULT_MAX_CHARS = 32000;
export const MAX_SEARCH_RESULTS = 8;
