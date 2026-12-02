import { ToolError, clipMiddle, optStr, optNum } from './util.js';
import type { Tool } from './types.js';
import { APILX_BASE, parseSearchHits, type SearchHit } from './apilx.js';
import { anySignal } from '../util.js';

async function deepSearch(query: string, signal: AbortSignal, maxResults: number): Promise<SearchHit[]> {
const url = `${APILX_BASE}/search/google-bing?query=${encodeURIComponent(query)}`;
const combined = anySignal([signal, AbortSignal.timeout(20_000)]);
try {
const res = await fetch(url, { signal: combined, headers: { accept: 'application/json' } });
if (!res.ok) return [];
const body = await res.json();
return parseSearchHits(body).slice(0, maxResults);
} catch {
return [];
}
}

async function extractText(url: string, signal: AbortSignal, timeoutMs: number): Promise<string> {
const combined = anySignal([signal, AbortSignal.timeout(timeoutMs)]);
try {
const res = await fetch(url, { signal: combined, redirect: 'follow', headers: { 'user-agent': 'zeprh-research/0.4' } });
if (!res.ok) return `(HTTP ${res.status} ${res.statusText})`;
const raw = await res.text();
const stripped = raw
.replace(/<script[\s\S]*?<\/script>/gi, ' ')
.replace(/<style[\s\S]*?<\/style>/gi, ' ')
.replace(/<nav[\s\S]*?<\/nav>/gi, ' ')
.replace(/<footer[\s\S]*?<\/footer>/gi, ' ')
.replace(/<header[\s\S]*?<\/header>/gi, ' ')
.replace(/<[^>]+>/g, ' ')
.replace(/&nbsp;/g, ' ')
.replace(/&amp;/g, '&')
.replace(/&lt;/g, '<')
.replace(/&gt;/g, '>')
.replace(/&quot;/g, '"')
.replace(/\s+/g, ' ');
return stripped.trim();
} catch (e) {
return `(fetch failed: ${(e as Error).message})`;
}
}

export const researchTool: Tool = {
name: 'research',
label: 'research',
description:
 'Deep web research. Searches the web, fetches the top pages, extracts readable text, and returns a structured report ' +
 'with the key findings from each source plus a consolidated answer. Use for questions that need current facts, ' +
 'comparison across sources, or synthesis from multiple URLs. Takes 10-60 seconds depending on depth.',
schema: {
type: 'object',
properties: {
query: { type: 'string', description: 'What to research' },
depth: { type: 'string', enum: ['shallow', 'medium', 'deep'], description: 'shallow=3 pages, medium=5, deep=8 (default medium)' },
focus: { type: 'string', description: 'Optional: narrow the synthesis to a specific aspect' },
urls: {
type: 'array',
items: { type: 'string' },
description: 'Optional: specific URLs to fetch and read instead of (or in addition to) search',
},
timeout: { type: 'integer', description: 'Total budget in seconds (default 60, max 120)' },
},
required: ['query'],
},
access: (input) => ({ kind: 'net', subject: 'research' }),
describe: (input) => `research: ${(optStr(input, 'query') ?? '').slice(0, 60)}`,
parallel: () => false,
async run(input, ctx) {
const query = optStr(input, 'query');
if (!query) throw new ToolError('query is required');
const depth = optStr(input, 'depth') ?? 'medium';
const focus = optStr(input, 'focus');
const budget = Math.min(120, Math.max(15, Math.floor(optNum(input, 'timeout') ?? 60)));
const explicitUrls: string[] = Array.isArray(input.urls)
? (input.urls as unknown[]).filter((u): u is string => typeof u === 'string' && u.startsWith('http'))
: [];
const t0 = Date.now();
const pageBudget = Math.max(3000, Math.floor(((budget * 1000 - 5000) / 8) * 1000));

let hits: SearchHit[] = [];
if (explicitUrls.length === 0) {
ctx.progress(`searching "${query.slice(0, 50)}"`);
const maxResults = depth === 'shallow' ? 3 : depth === 'deep' ? 8 : 5;
hits = await deepSearch(query, ctx.signal, maxResults);
} else {
hits = explicitUrls.map((u) => ({ title: u, url: u, snippet: '' }));
}

if (hits.length === 0 && explicitUrls.length === 0) {
return {
text: `No web results found for "${query}". The search endpoint may be down, or try a different query.`,
summary: 'no results',
isError: true,
meta: `${Date.now() - t0}ms`,
};
}

const maxPages = Math.min(hits.length, depth === 'shallow' ? 3 : depth === 'deep' ? 8 : 5);
const pages: Array<{ url: string; title: string; text: string }> = [];
for (let i = 0; i < maxPages; i++) {
if (ctx.signal.aborted) break;
if (Date.now() - t0 > budget * 1000 - 3000) break;
const hit = hits[i]!;
ctx.progress(`reading ${hit.url.slice(0, 50)}`);
const text = await extractText(hit.url, ctx.signal, Math.min(pageBudget, 15_000));
pages.push({ url: hit.url, title: hit.title, text: text.slice(0, 12_000) });
}

const sourceBlocks = pages
.map((p, i) => `## Source [${i + 1}]: ${p.title}\nURL: ${p.url}\n\n${p.text.slice(0, 6000)}`)
.join('\n\n');

const elapsed = Date.now() - t0;
const report = [
`RESEARCH: ${query}`,
focus ? `FOCUS: ${focus}` : '',
``,
`SYNTHESIS`,
`The agent should read the sources below and produce a concise answer.`,
`Cite sources by number [1], [2], etc. Note conflicts between sources.`,
`If a sub-question cannot be answered, say so explicitly.`,
``,
sourceBlocks,
].filter(Boolean).join('\n');

return {
text: clipMiddle(report, 60_000),
summary: `${pages.length} sources · ${elapsed}ms`,
meta: `${pages.length} pages · ${elapsed}ms`,
};
}
};
