import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { ToolError, clipMiddle, optStr, optNum } from './util.js';
import type { Tool } from './types.js';
import { anySignal } from '../util.js';

interface BrowserResult {
ok: boolean;
status?: number;
title?: string;
text?: string;
html?: string;
url?: string;
error?: string;
}

async function browserGet(url: string, timeoutMs: number, signal: AbortSignal): Promise<BrowserResult> {
const combined = anySignal([signal, AbortSignal.timeout(timeoutMs)]);
try {
const res = await fetch(url, {
signal: combined,
redirect: 'follow',
headers: {
'User-Agent': 'Mozilla/5.0 (zeprh-browser/0.4; +https://github.com/ZeroXinvictus/zeprh-ai)',
Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
'Accept-Language': 'en-US,en;q=0.9',
},
});
if (!res.ok) return { ok: false, status: res.status, error: `HTTP ${res.status} ${res.statusText}` };
const raw = await res.text();
const title = raw.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.trim() ?? '';
const text = raw
.replace(/<script[\s\S]*?<\/script>/gi, ' ')
.replace(/<style[\s\S]*?<\/style>/gi, ' ')
.replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
.replace(/<!--[\s\S]*?-->/g, ' ')
.replace(/<(nav|footer|header|aside)[\s\S]*?<\/\1>/gi, ' ')
.replace(/<(form|button|input|select)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
.replace(/<[^>]+>/g, '\n')
.replace(/&nbsp;/g, ' ')
.replace(/&amp;/g, '&')
.replace(/&lt;/g, '<')
.replace(/&gt;/g, '>')
.replace(/&quot;/g, '"')
.replace(/&#39;/g, "'")
.replace(/\n\s*\n/g, '\n')
.replace(/[ \t]+/g, ' ')
.replace(/^ +| +$/gm, '')
.replace(/\n{3,}/g, '\n\n')
.trim();
return { ok: true, status: res.status, title, text: text.slice(0, 80_000), url: res.url };
} catch (e) {
if (signal.aborted) throw e;
return { ok: false, error: (e as Error).message };
}
}

export const browserTool: Tool = {
name: 'browser',
label: 'browser',
description:
 'Fetch a web page and extract its readable text content (strips scripts, styles, nav, boilerplate). ' +
 'Use for reading documentation, articles, or any page where webfetch returns too much raw HTML. ' +
 'Returns the page title, final URL (after redirects), and clean text. ' +
 'For API/JSON endpoints, use the http tool instead.',
schema: {
type: 'object',
properties: {
url: { type: 'string', description: 'Full URL to load' },
action: { type: 'string', enum: ['read', 'links', 'title'], description: 'read (default)=extract text, links=extract hrefs, title=just the <title>' },
selector: { type: 'string', description: 'Optional: CSS-like hint for the main content (e.g. "main", "article", "body"). Best-effort.' },
maxChars: { type: 'integer', description: 'Max characters to return (default 40000, max 100000)' },
timeout: { type: 'integer', description: 'Timeout in seconds (default 30, max 90)' },
},
required: ['url'],
},
access: (input) => ({ kind: 'net', subject: optStr(input, 'url') ?? '' }),
describe: (input) => `${optStr(input, 'action') ?? 'read'} ${optStr(input, 'url') ?? ''}`.trim(),
parallel: () => true,
async run(input, ctx) {
const url = optStr(input, 'url');
if (!url) throw new ToolError('url is required');
if (!/^https?:/i.test(url)) throw new ToolError('only http/https URLs are supported');
const host = new URL(url).hostname;
if (host === 'localhost' || host === '127.0.0.1' || host === '0.0.0.0' || host === '::1' || host === '[::1]') throw new ToolError('refusing to connect to localhost / private addresses');
const action = optStr(input, 'action') ?? 'read';
const timeoutMs = Math.min(90, Math.max(5, Math.floor(optNum(input, 'timeout') ?? 30))) * 1000;
const maxChars = Math.min(100_000, Math.max(1000, Math.floor(optNum(input, 'maxChars') ?? 40_000)));
const t0 = Date.now();
const res = await browserGet(url, timeoutMs, ctx.signal);
if (!res.ok) {
const elapsed = Date.now() - t0;
throw new ToolError(`browser: ${res.error ?? `HTTP ${res.status}`}${res.url ? ` (from ${res.url})` : ''}`);
}
const elapsed = Date.now() - t0;
if (action === 'title') {
const t = res.title ?? '';
return { text: t || '(no title)', summary: `title: ${t.slice(0, 60)}`, meta: `${res.status} · ${elapsed}ms` };
}
if (action === 'links') {
const links = (res.text ?? '').split('\n').filter((l) => l.includes('http')).slice(0, 200).join('\n');
return {
text: links || '(no links extracted)',
summary: `links from ${res.url}`,
meta: `${res.status} · ${elapsed}ms`,
};
}
const text = clipMiddle(res.text ?? '', maxChars);
return {
text,
summary: `read ${res.url?.slice(0, 60)}`,
meta: `${res.status} · ${elapsed}ms · ${(text.length / 1024).toFixed(1)}KB${res.title ? ` · ${res.title.slice(0, 40)}` : ''}`,
body: text.split('\n').slice(0, 40),
};
}
};
