import { ToolError, clipMiddle, optStr, optNum, reqStr } from './util.js';
import type { Tool } from './types.js';
import { anySignal } from '../util.js';

const BING_ENDPOINT = 'https://www.bing.com/search';

interface Hit {
  title: string;
  url: string;
  snippet: string;
}

function decodeHtml(s: string): string {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ');
}

async function searchBing(query: string, count: number, signal: AbortSignal): Promise<Hit[]> {
  const url = `${BING_ENDPOINT}?q=${encodeURIComponent(query)}&count=${count}`;
  const combined = anySignal([signal, AbortSignal.timeout(20_000)]);
  const res = await fetch(url, {
    signal: combined,
    redirect: 'follow',
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'en-US,en;q=0.9',
    },
  });
  if (!res.ok) throw new ToolError(`search returned HTTP ${res.status}`);
  const html = await res.text();

  const hits: Hit[] = [];
  const blocks = html.split('class="b_algo"').slice(1);
  for (let i = 0; i < blocks.length && hits.length < count; i++) {
    const block = blocks[i]!;
    const h2m = block.match(/<h2[^>]*>([\s\S]*?)<\/h2>/);
    if (!h2m) continue;
    const title = h2m[1]!.replace(/<[^>]+>/g, '').trim();
    const am = block.match(/<a[^>]*href="([^"]+)"[^>]*>/i);
    let href = (am?.[1] ?? '').replace(/&amp;/g, '&');
    if (href.includes('bing.com/ck/a')) {
      const m = href.match(/u=a1([A-Za-z0-9+\/=]+)/);
      if (m) {
        const real = Buffer.from(m[1], 'base64').toString('utf8');
        if (real.startsWith('http')) href = real;
      }
    }
    href = decodeHtml(href);
    const pm = block.match(/<p[^>]*>([\s\S]*?)<\/p>/i);
    const snippet = decodeHtml(pm?.[1]?.replace(/<[^>]+>/g, '').trim() ?? '');
    if (!href || href.includes('bing.com')) continue;
    hits.push({ title, url: href, snippet });
  }
  return hits;
}

export const webSearchTool: Tool = {
  name: 'websearch',
  label: 'search',
  description:
    'Search the web and return the top results with title, URL and snippet. Use when you need to find a page, ' +
    'fact-check, or discover documentation. Follow up with webfetch to read a result. Powered by Bing.',
  schema: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'Search query' },
      count: { type: 'integer', description: 'Max results (default 8, max 20)' },
    },
    required: ['query'],
  },
  access: () => ({ kind: 'net', subject: 'websearch' }),
  describe: (input) => `search: ${reqStr(input, 'query')}`.slice(0, 80),
  parallel: () => true,
  async run(input, ctx) {
    const query = reqStr(input, 'query');
    const count = Math.min(20, Math.max(1, Math.floor(optNum(input, 'count') ?? 8)));
    const t0 = Date.now();
    let hits: Hit[];
    try {
      hits = await searchBing(query, count, ctx.signal);
    } catch (e) {
      if (ctx.signal.aborted) throw e;
      throw new ToolError(`search failed: ${(e as Error).message}`);
    }
    const elapsed = Date.now() - t0;
    if (hits.length === 0)
      return {
        text: `no results for "${query}" (the search engine may have blocked the request; try rephrasing)`,
        summary: 'no results',
        meta: `${elapsed}ms`,
      };
    const text = hits.map((h, i) => `${i + 1}. ${h.title || '(untitled)'}\n ${h.url}\n ${h.snippet}`).join('\n\n');
    return {
      text,
      summary: `${hits.length} results`,
      meta: `${elapsed}ms`,
    };
  },
};
