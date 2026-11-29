import browser from 'webextension-polyfill';
import { MAX_SEARCH_RESULTS, PAGE_EXTRACT_MAX_CHARS, TOOL_RESULT_MAX_CHARS } from '../shared/constants';
import type { ToolCall, ToolCallResult } from '../shared/types';
import { clamp, safeErrorMessage, sleep, truncateText } from '../shared/utils';
import { searchWebDirect, type SearchResult } from './search';

interface ExtractedPage {
  title: string;
  url: string;
  description: string;
  selection: string;
  text: string;
  links: Array<{ text: string; url: string }>;
  truncated: boolean;
  contentType: string;
}

interface ExtractedSearchResult {
  title: string;
  url: string;
  snippet: string;
}

function extractReadablePage(maxChars: number): ExtractedPage {
  const clean = (value: string | null | undefined) => String(value ?? '').replace(/\s+/g, ' ').trim();
  const selection = clean(window.getSelection()?.toString() ?? '');
  const title = clean(document.title) || location.hostname;
  const url = location.href;
  const description = clean(
    document.querySelector('meta[name="description"]')?.getAttribute('content')
    ?? document.querySelector('meta[property="og:description"]')?.getAttribute('content')
    ?? '',
  );

  const preferred = document.querySelector('article, main, [role="main"]') as HTMLElement | null;
  const root = preferred ?? document.body;
  let text = clean((root?.innerText || root?.textContent || '').replace(/[ \t]+\n/g, '\n'));
  const truncated = text.length > maxChars;
  if (truncated) text = `${text.slice(0, maxChars)}\n\n[Page text truncated]`;

  const links: Array<{ text: string; url: string }> = [];
  const seen = new Set<string>();
  if (root) {
    const anchors = Array.from(root.querySelectorAll('a[href]')).slice(0, 250);
    for (const anchor of anchors) {
      const label = clean((anchor as HTMLElement).innerText || anchor.textContent || '');
      const href = (anchor as HTMLAnchorElement).href;
      if (!href || !/^https?:/i.test(href) || !label || label.length > 160 || seen.has(href)) continue;
      seen.add(href);
      links.push({ text: label, url: href });
      if (links.length >= 40) break;
    }
  }

  return {
    title,
    url,
    description,
    selection,
    text,
    links,
    truncated,
    contentType: document.contentType || 'text/html',
  };
}

function extractSearchResultsFromPage(): ExtractedSearchResult[] {
  const clean = (value: string | null | undefined) => String(value ?? '').replace(/\s+/g, ' ').trim();
  const anchors = Array.from(document.querySelectorAll(
    '#b_results .b_algo h2 a, .result__a, a.result-link, .result-title a',
  )) as HTMLAnchorElement[];
  const results: ExtractedSearchResult[] = [];
  const seen = new Set<string>();
  for (const anchor of anchors) {
    let url = anchor.href;
    try {
      const parsed = new URL(url);
      if (/(^|\.)duckduckgo\.com$/i.test(parsed.hostname) && parsed.pathname.startsWith('/l/')) {
        const target = parsed.searchParams.get('uddg');
        if (target) url = target;
      }
    } catch {
      continue;
    }
    if (!/^https?:/i.test(url) || seen.has(url)) continue;
    const title = clean(anchor.innerText || anchor.textContent);
    if (!title) continue;
    const container = anchor.closest('.b_algo, .result, tr, li');
    const snippet = clean(
      container?.querySelector('.b_caption p, .result__snippet, .result-snippet')?.textContent
      ?? container?.querySelector('p')?.textContent
      ?? '',
    ).slice(0, 500);
    seen.add(url);
    results.push({ title, url, snippet });
    if (results.length >= MAX_SEARCH_RESULTS) break;
  }
  return results;
}

function hasTabId(tab: browser.Tabs.Tab): tab is browser.Tabs.Tab & { id: number } {
  return typeof tab.id === 'number';
}

function tabTitle(tab: browser.Tabs.Tab): string {
  return String(tab.title || tab.url || 'Untitled tab').replace(/\s+/g, ' ').trim();
}

function ensureHttpUrl(raw: unknown): string {
  const value = String(raw ?? '').trim();
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error('The URL is not valid. Use a full http:// or https:// URL.');
  }
  if (!/^https?:$/i.test(parsed.protocol)) {
    throw new Error('Only http:// and https:// URLs can be opened.');
  }
  return parsed.href;
}

function checkAbort(signal: AbortSignal): void {
  if (signal.aborted) throw new DOMException('The operation was stopped.', 'AbortError');
}

async function getActiveTab(): Promise<browser.Tabs.Tab> {
  let tabs = await browser.tabs.query({ active: true, lastFocusedWindow: true });
  if (!tabs.length) tabs = await browser.tabs.query({ active: true });
  if (!tabs.length) throw new Error('No active browser tab was found.');
  return tabs[0];
}

async function getTab(tabId: number): Promise<browser.Tabs.Tab> {
  const tab = await browser.tabs.get(tabId);
  if (!tab) throw new Error(`Tab #${tabId} was not found.`);
  return tab;
}

async function waitForTabComplete(tabId: number, timeoutMs = 12000): Promise<boolean> {
  try {
    const existing = await browser.tabs.get(tabId);
    if (existing.status === 'complete') return true;
  } catch {
    return false;
  }

  return new Promise<boolean>((resolve) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (value: boolean) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      browser.tabs.onUpdated.removeListener(onUpdated);
      browser.tabs.onRemoved.removeListener(onRemoved);
      resolve(value);
    };
    const onUpdated = (updatedTabId: number, changeInfo: browser.Tabs.OnUpdatedChangeInfoType) => {
      if (updatedTabId === tabId && changeInfo.status === 'complete') finish(true);
    };
    const onRemoved = (removedTabId: number) => {
      if (removedTabId === tabId) finish(false);
    };
    browser.tabs.onUpdated.addListener(onUpdated);
    browser.tabs.onRemoved.addListener(onRemoved);
    timer = setTimeout(() => finish(false), timeoutMs);
  });
}

async function injectPageExtractor(tabId: number, maxChars: number): Promise<ExtractedPage> {
  const manifest = browser.runtime.getManifest();
  try {
    if (manifest.manifest_version >= 3) {
      const results = await browser.scripting.executeScript({
        target: { tabId },
        func: extractReadablePage,
        args: [maxChars],
      });
      const result = results?.[0]?.result as ExtractedPage | undefined;
      if (!result) throw new Error('The page did not return readable content.');
      return result;
    }
    const code = `(${extractReadablePage.toString()})(${JSON.stringify(maxChars)})`;
    const tabsApi = browser.tabs as typeof browser.tabs & {
      executeScript?: (tabId: number, details: { code: string; runAt?: string }) => Promise<unknown[]>;
    };
    if (!tabsApi.executeScript) throw new Error('Page scripting is unavailable in this browser.');
    const results = await tabsApi.executeScript(tabId, { code, runAt: 'document_idle' });
    const result = results?.[0] as ExtractedPage | undefined;
    if (!result) throw new Error('The page did not return readable content.');
    return result;
  } catch (error) {
    const message = safeErrorMessage(error);
    if (/cannot access|missing host permission|permission|restricted|cannot be scripted/i.test(message)) {
      throw new Error('This browser page cannot be read. Try a normal website tab instead of a browser settings/new-tab page.');
    }
    if (/No tab with id|Invalid tab ID/i.test(message)) {
      throw new Error('That tab was closed before it could be read.');
    }
    throw new Error(`Could not read this page: ${message}`);
  }
}

async function injectSearchExtractor(tabId: number): Promise<ExtractedSearchResult[]> {
  const manifest = browser.runtime.getManifest();
  try {
    if (manifest.manifest_version >= 3) {
      const results = await browser.scripting.executeScript({
        target: { tabId },
        func: extractSearchResultsFromPage,
      });
      return (results?.[0]?.result as ExtractedSearchResult[] | undefined) ?? [];
    }
    const code = `(${extractSearchResultsFromPage.toString()})()`;
    const tabsApi = browser.tabs as typeof browser.tabs & {
      executeScript?: (tabId: number, details: { code: string; runAt?: string }) => Promise<unknown[]>;
    };
    if (!tabsApi.executeScript) return [];
    const results = await tabsApi.executeScript(tabId, { code, runAt: 'document_idle' });
    return (results?.[0] as ExtractedSearchResult[] | undefined) ?? [];
  } catch {
    return [];
  }
}

function formatPage(page: ExtractedPage, tab: browser.Tabs.Tab): string {
  const lines = [
    `Active tab #${tab.id ?? '?'}: ${page.title}`,
    `URL: ${page.url}`,
    page.description ? `Description: ${page.description}` : '',
    page.selection ? `\nSelected text:\n${page.selection}` : '',
    `\nPage text:\n${page.text || '(No readable text found.)'}`,
  ];
  if (page.links.length) {
    lines.push('\nUseful links:');
    for (const link of page.links) lines.push(`- ${link.text}: ${link.url}`);
  }
  return truncateText(lines.filter(Boolean).join('\n'), TOOL_RESULT_MAX_CHARS);
}

async function readTab(tabId: number, maxChars: number): Promise<{ tab: browser.Tabs.Tab; page: ExtractedPage }> {
  const tab = await getTab(tabId);
  if (tab.status === 'loading') await waitForTabComplete(tabId, 12000);
  const refreshed = await getTab(tabId).catch(() => tab);
  const page = await injectPageExtractor(tabId, maxChars);
  return { tab: refreshed, page };
}

async function listOpenTabs(): Promise<string> {
  const tabs = await browser.tabs.query({});
  const rows = tabs
    .filter((tab) => typeof tab.id === 'number')
    .sort((a, b) => Number(b.active) - Number(a.active) || Number(b.lastAccessed ?? 0) - Number(a.lastAccessed ?? 0))
    .slice(0, 50)
    .map((tab) => `${tab.active ? '* ' : '  '}#${tab.id} ${tabTitle(tab)}\n    ${tab.url ?? ''}`);
  if (!rows.length) return 'No open tabs were found.';
  return `Open tabs (${rows.length}):\n${rows.join('\n')}`;
}

function formatSearchResults(query: string, results: SearchResult[]): string {
  const lines = [`Web results for “${query}”:`];
  results.slice(0, MAX_SEARCH_RESULTS).forEach((result, index) => {
    lines.push(`${index + 1}. ${result.title}`);
    lines.push(`   ${result.url}`);
    if (result.snippet) lines.push(`   ${result.snippet}`);
  });
  lines.push('\nOpen useful pages in the background with open_tab, then read them with read_tab.');
  return truncateText(lines.join('\n'), TOOL_RESULT_MAX_CHARS);
}

async function browserSearchFallback(query: string): Promise<SearchResult[]> {
  const searchUrl = `https://www.bing.com/search?q=${encodeURIComponent(query)}&setlang=en-US`;
  const tab = await browser.tabs.create({ url: searchUrl, active: false });
  if (!hasTabId(tab)) throw new Error('The search tab could not be opened.');
  try {
    await waitForTabComplete(tab.id, 15000);
    await sleep(350);
    return await injectSearchExtractor(tab.id);
  } finally {
    await browser.tabs.remove(tab.id).catch(() => undefined);
  }
}

async function searchWeb(query: string): Promise<string> {
  const normalized = String(query ?? '').trim();
  if (!normalized) throw new Error('A search query is required.');
  let results: SearchResult[] = [];
  try {
    results = await searchWebDirect(normalized);
  } catch {
    results = await browserSearchFallback(normalized);
  }
  if (!results.length) {
    throw new Error('The web search returned no usable results. Try a more specific query.');
  }
  return formatSearchResults(normalized, results);
}

async function captureTabScreenshot(tabIdArg: unknown, signal: AbortSignal): Promise<{
  tab: browser.Tabs.Tab;
  dataUrl: string;
}> {
  checkAbort(signal);
  const target = tabIdArg == null ? await getActiveTab() : await getTab(Number(tabIdArg));
  if (!hasTabId(target)) throw new Error('That tab cannot be captured.');
  if (target.status === 'loading') await waitForTabComplete(target.id, 10000);

  const tabsApi = browser.tabs as typeof browser.tabs & {
    captureTab?: (tabId: number, options?: { format?: string; quality?: number }) => Promise<string>;
  };
  let dataUrl: string;
  if (typeof tabsApi.captureTab === 'function') {
    dataUrl = await tabsApi.captureTab(target.id, { format: 'jpeg', quality: 72 });
  } else {
    if (!target.active) {
      await browser.tabs.update(target.id, { active: true });
      await sleep(450);
    }
    if (typeof target.windowId !== 'number') throw new Error('Could not determine the tab window.');
    dataUrl = await browser.tabs.captureVisibleTab(target.windowId, { format: 'jpeg', quality: 72 });
  }
  if (!dataUrl.startsWith('data:image/')) throw new Error('The browser did not return a screenshot image.');
  const refreshed = await getTab(target.id).catch(() => target);
  return { tab: refreshed, dataUrl };
}

export interface ToolExecutionContext {
  baseUrl: string;
  numCtx: number;
  signal: AbortSignal;
}

export async function executeBrowserTool(call: ToolCall, context: ToolExecutionContext): Promise<ToolCallResult> {
  const args = call.arguments ?? {};
  const maxChars = clamp(Math.floor(context.numCtx * 0.18), 6000, PAGE_EXTRACT_MAX_CHARS);
  try {
    checkAbort(context.signal);
    switch (call.name) {
      case 'get_active_page': {
        const tab = await getActiveTab();
        if (!hasTabId(tab)) throw new Error('The active tab does not have an id.');
        const { page } = await readTab(tab.id, maxChars);
        return { content: formatPage(page, tab) };
      }
      case 'read_tab': {
        const tabId = Number(args.tabId);
        if (!Number.isInteger(tabId)) throw new Error('A numeric tabId is required. Use list_tabs to find one.');
        const { tab, page } = await readTab(tabId, maxChars);
        return { content: formatPage(page, tab) };
      }
      case 'list_tabs':
        return { content: await listOpenTabs() };
      case 'open_tab': {
        const url = ensureHttpUrl(args.url);
        checkAbort(context.signal);
        const active = args.active === true;
        const tab = await browser.tabs.create({ url, active });
        if (hasTabId(tab)) {
          const loaded = await waitForTabComplete(tab.id, 15000);
          const refreshed = await getTab(tab.id).catch(() => tab);
          return {
            content: `Opened tab #${tab.id}${active ? '' : ' in the background'}${loaded ? '' : ' (still loading)'}: ${tabTitle(refreshed)}\nURL: ${refreshed.url ?? url}`,
            meta: { tabId: tab.id },
          };
        }
        return { content: `Opened ${url}.` };
      }
      case 'navigate_tab': {
        const tabId = Number(args.tabId);
        if (!Number.isInteger(tabId)) throw new Error('A numeric tabId is required. Use list_tabs to find one.');
        const url = ensureHttpUrl(args.url);
        checkAbort(context.signal);
        await browser.tabs.update(tabId, { url });
        const loaded = await waitForTabComplete(tabId, 15000);
        const tab = await getTab(tabId);
        return {
          content: `Tab #${tabId} ${loaded ? 'loaded' : 'is still loading'}: ${tabTitle(tab)}\nURL: ${tab.url ?? url}`,
          meta: { tabId },
        };
      }
      case 'search_web':
        return { content: await searchWeb(String(args.query ?? '')) };
      case 'take_screenshot': {
        const { tab, dataUrl } = await captureTabScreenshot(args.tabId, context.signal);
        return {
          content: `Captured the visible area of tab #${tab.id ?? '?'}: ${tabTitle(tab)}\nURL: ${tab.url ?? ''}\nThe screenshot is attached as an image.`,
          images: [{ dataUrl, alt: `Screenshot of ${tabTitle(tab)}` }],
          meta: { tabId: tab.id, url: tab.url },
        };
      }
      default:
        throw new Error(`Unknown tool: ${call.name}`);
    }
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    return {
      content: `Tool error: ${safeErrorMessage(error)}`,
      isError: true,
    };
  }
}

export { getActiveTab };
