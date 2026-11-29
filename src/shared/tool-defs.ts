import type { ModelInfo, ToolDefinition } from './types';

const TOOL_DEFINITIONS: Record<string, ToolDefinition> = {
  get_active_page: {
    type: 'function',
    function: {
      name: 'get_active_page',
      description: 'Read the page currently visible in the active browser tab. Returns the title, URL, readable page text, selected text, and useful links. Use this whenever the user asks about the current page or website.',
      parameters: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
    },
  },
  read_tab: {
    type: 'function',
    function: {
      name: 'read_tab',
      description: 'Read the readable text and links of an open browser tab by its numeric tab id. Use list_tabs first if you do not know the tab id. Restricted browser pages cannot be read.',
      parameters: {
        type: 'object',
        properties: {
          tabId: {
            type: 'integer',
            description: 'The numeric browser tab id to read.',
          },
        },
        required: ['tabId'],
        additionalProperties: false,
      },
    },
  },
  list_tabs: {
    type: 'function',
    function: {
      name: 'list_tabs',
      description: 'List the open browser tabs with their numeric ids, titles, URLs, and which tab is active. Useful before reading or navigating a tab.',
      parameters: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
    },
  },
  open_tab: {
    type: 'function',
    function: {
      name: 'open_tab',
      description: 'Open a web page in a new browser tab and wait briefly for it to load. Research pages should normally be opened in the background with active=false so the user can keep chatting.',
      parameters: {
        type: 'object',
        properties: {
          url: {
            type: 'string',
            description: 'The full http(s) URL to open.',
          },
          active: {
            type: 'boolean',
            description: 'Whether to bring the new tab to the foreground. Defaults to false.',
          },
        },
        required: ['url'],
        additionalProperties: false,
      },
    },
  },
  navigate_tab: {
    type: 'function',
    function: {
      name: 'navigate_tab',
      description: 'Navigate an existing browser tab to a full http(s) URL. Only use this when the user asks to change a tab. To research without disrupting the user, prefer open_tab.',
      parameters: {
        type: 'object',
        properties: {
          tabId: {
            type: 'integer',
            description: 'The numeric browser tab id to navigate.',
          },
          url: {
            type: 'string',
            description: 'The full http(s) URL to load.',
          },
        },
        required: ['tabId', 'url'],
        additionalProperties: false,
      },
    },
  },
  search_web: {
    type: 'function',
    function: {
      name: 'search_web',
      description: 'Search the web for current information. Returns result titles, URLs, and snippets. After searching, open useful result pages with open_tab and read them with read_tab before making detailed claims.',
      parameters: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: 'A focused web search query.',
          },
        },
        required: ['query'],
        additionalProperties: false,
      },
    },
  },
  take_screenshot: {
    type: 'function',
    function: {
      name: 'take_screenshot',
      description: 'Capture a picture of the visible area of a browser tab so you can inspect it. A screenshot can show visual details that page text cannot. The image is attached to the tool result.',
      parameters: {
        type: 'object',
        properties: {
          tabId: {
            type: 'integer',
            description: 'Optional numeric tab id. Defaults to the active tab. Capturing an inactive tab may bring it to the foreground.',
          },
        },
        additionalProperties: false,
      },
    },
  },
};

export const TOOL_ORDER = [
  'get_active_page',
  'read_tab',
  'list_tabs',
  'open_tab',
  'navigate_tab',
  'search_web',
  'take_screenshot',
] as const;

export function toolsForModel(info: ModelInfo | null | undefined): ToolDefinition[] {
  const capabilities = info?.capabilities;
  if (capabilities && !capabilities.includes('tools')) return [];
  const vision = !capabilities || capabilities.includes('vision');
  return TOOL_ORDER
    .filter((name) => name !== 'take_screenshot' || vision)
    .map((name) => TOOL_DEFINITIONS[name]);
}

export function toolActionLabel(name: string, args: Record<string, unknown>): string {
  switch (name) {
    case 'get_active_page':
      return 'Reading the current page';
    case 'read_tab':
      return `Reading tab #${String(args.tabId ?? '?')}`;
    case 'list_tabs':
      return 'Checking open tabs';
    case 'open_tab':
      return `Opening ${hostLabel(args.url)}`;
    case 'navigate_tab':
      return `Navigating to ${hostLabel(args.url)}`;
    case 'search_web':
      return `Searching for “${String(args.query ?? '')}”`;
    case 'take_screenshot':
      return 'Looking at the live tab';
    default:
      return name.replace(/_/g, ' ');
  }
}

function hostLabel(url: unknown): string {
  try {
    return new URL(String(url)).hostname.replace(/^www\./, '');
  } catch {
    return String(url ?? 'a page');
  }
}
