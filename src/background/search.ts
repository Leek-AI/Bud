import { MAX_SEARCH_RESULTS } from '../shared/constants';

export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
}

function decodeEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      try { return String.fromCodePoint(parseInt(hex, 16)); } catch { return ''; }
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      try { return String.fromCodePoint(parseInt(dec, 10)); } catch { return ''; }
    })
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&mdash;/gi, '—')
    .replace(/&ndash;/gi, '–')
    .replace(/&hellip;/gi, '…');
}

function htmlToText(html: string): string {
  return decodeEntities(html.replace(/<[^>]*>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanUrl(raw: string, base: string): string | null {
  try {
    let value = decodeEntities(raw).trim();
    if (!value) return null;
    if (value.startsWith('//')) value = `https:${value}`;
    let parsed = new URL(value, base);
    if (/(^|\.)duckduckgo\.com$/i.test(parsed.hostname) && parsed.pathname.startsWith('/l/')) {
      const target = parsed.searchParams.get('uddg');
      if (target) parsed = new URL(target);
    }
    if (/(^|\.)bing\.com$/i.test(parsed.hostname) && /\/ck\/a/.test(parsed.pathname)) {
      const encoded = parsed.searchParams.get('u');
      if (encoded?.startsWith('a1')) {
        const decoded = decodeBase64Url(encoded.slice(2));
        if (decoded) parsed = new URL(decoded);
      }
    }
    if (!/^https?:$/i.test(parsed.protocol)) return null;
    return parsed.href;
  } catch {
    return null;
  }
}

function decodeBase64Url(value: string): string | null {
  try {
    if (typeof atob !== 'function') return null;
    const padded = value.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(value.length / 4) * 4, '=');
    const decoded = atob(padded);
    return /^https?:\/\//i.test(decoded) ? decoded : null;
  } catch {
    return null;
  }
}

function dedupeResults(results: SearchResult[]): SearchResult[] {
  const seen = new Set<string>();
  const output: SearchResult[] = [];
  for (const result of results) {
    if (!result.url || seen.has(result.url)) continue;
    seen.add(result.url);
    output.push(result);
    if (output.length >= MAX_SEARCH_RESULTS) break;
  }
  return output;
}

export function parseDuckDuckGoHtml(html: string): SearchResult[] {
  const results: SearchResult[] = [];
  const blocks = html.split(/class=["'][^"']*\bresult\b[^"']*["']/i).slice(1);
  for (const block of blocks) {
    const link = block.match(/<a[^>]*class=["'][^"']*result__a[^"']*["'][^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/i)
      ?? block.match(/<a[^>]*href=["']([^"']+)["'][^>]*class=["'][^"']*result__a[^"']*["'][^>]*>([\s\S]*?)<\/a>/i);
    if (!link) continue;
    const url = cleanUrl(link[1], 'https://duckduckgo.com');
    const title = htmlToText(link[2]);
    if (!url || !title) continue;
    const snippetMatch = block.match(/<a[^>]*class=["'][^"']*result__snippet[^"']*["'][^>]*>([\s\S]*?)<\/a>/i)
      ?? block.match(/<div[^>]*class=["'][^"']*result__snippet[^"']*["'][^>]*>([\s\S]*?)<\/div>/i);
    results.push({ title, url, snippet: snippetMatch ? htmlToText(snippetMatch[1]) : '' });
  }
  return dedupeResults(results);
}

export function parseDuckDuckGoLite(html: string): SearchResult[] {
  const results: SearchResult[] = [];
  const linkRegex = /<a[^>]*class=["'][^"']*result-link[^"']*["'][^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let match: RegExpExecArray | null;
  while ((match = linkRegex.exec(html)) !== null) {
    const url = cleanUrl(match[1], 'https://lite.duckduckgo.com');
    const title = htmlToText(match[2]);
    if (!url || !title) continue;
    const after = html.slice(match.index + match[0].length, match.index + match[0].length + 5000);
    const snippetMatch = after.match(/class=["'][^"']*result-snippet[^"']*["'][^>]*>([\s\S]*?)<\/td>/i);
    results.push({ title, url, snippet: snippetMatch ? htmlToText(snippetMatch[1]) : '' });
  }
  // Some Lite responses use normal result headings but no result-link class.
  if (!results.length) {
    const fallbackRegex = /<a[^>]*href=["']([^"']+)["'][^>]*class=["'][^"']*result-link[^"']*["'][^>]*>([\s\S]*?)<\/a>/gi;
    while ((match = fallbackRegex.exec(html)) !== null) {
      const url = cleanUrl(match[1], 'https://lite.duckduckgo.com');
      const title = htmlToText(match[2]);
      if (url && title) results.push({ title, url, snippet: '' });
    }
  }
  return dedupeResults(results);
}

export function parseBingHtml(html: string): SearchResult[] {
  const results: SearchResult[] = [];
  const blocks = html.split(/<li[^>]*class=["'][^"']*\bb_algo\b[^"']*["']/i).slice(1);
  for (const block of blocks) {
    const link = block.match(/<h2[^>]*>[\s\S]{0,2000}?<a[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/i);
    if (!link) continue;
    const url = cleanUrl(link[1], 'https://www.bing.com');
    const title = htmlToText(link[2]);
    if (!url || !title) continue;
    const snippetMatch = block.match(/<p[^>]*>([\s\S]*?)<\/p>/i)
      ?? block.match(/<div[^>]*class=["'][^"']*\bb_caption\b[^"']*["'][^>]*>([\s\S]*?)<\/div>/i);
    results.push({ title, url, snippet: snippetMatch ? htmlToText(snippetMatch[1]).slice(0, 500) : '' });
  }
  return dedupeResults(results);
}

async function fetchHtml(url: string): Promise<string> {
  const response = await fetch(url, {
    headers: {
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'en-US,en;q=0.8',
    },
    credentials: 'omit',
    signal: AbortSignal.timeout(14000),
  });
  if (!response.ok) throw new Error(`Search request failed with HTTP ${response.status}.`);
  return response.text();
}

export async function searchDuckDuckGo(query: string): Promise<SearchResult[]> {
  const encoded = encodeURIComponent(query);
  const attempts: Array<{ url: string; parse: (html: string) => SearchResult[] }> = [
    { url: `https://html.duckduckgo.com/html/?q=${encoded}`, parse: parseDuckDuckGoHtml },
    { url: `https://lite.duckduckgo.com/lite/?q=${encoded}`, parse: parseDuckDuckGoLite },
  ];
  for (const attempt of attempts) {
    try {
      const html = await fetchHtml(attempt.url);
      const results = attempt.parse(html);
      if (results.length) return results;
    } catch {
      // Try the next endpoint.
    }
  }
  throw new Error('DuckDuckGo did not return usable results.');
}

export async function searchBing(query: string): Promise<SearchResult[]> {
  const html = await fetchHtml(`https://www.bing.com/search?q=${encodeURIComponent(query)}&setlang=en-US`);
  const results = parseBingHtml(html);
  if (!results.length) throw new Error('Bing did not return usable results.');
  return results;
}

export async function searchWebDirect(query: string): Promise<SearchResult[]> {
  try {
    return await searchDuckDuckGo(query);
  } catch {
    return await searchBing(query);
  }
}
