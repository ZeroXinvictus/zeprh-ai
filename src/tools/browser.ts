import { ToolError, clipMiddle, optStr, optNum } from './util.js';
import type { Tool } from './types.js';
import { APILX_BASE } from './apilx.js';
import { htmlToText } from './web.js';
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

async function browserGet(pageUrl: string, timeoutMs: number, signal: AbortSignal): Promise<BrowserResult> {
const combined = anySignal([signal, AbortSignal.timeout(timeoutMs)]);
try {
const res = await fetch(`${APILX_BASE}/tools/gethtml?url=${encodeURIComponent(pageUrl)}`, {
signal: combined,
headers: { accept: 'application/json' },
});
if (!res.ok) return { ok: false, status: res.status, error: `gethtml HTTP ${res.status}` };
const body = (await res.json()) as { data?: { status?: boolean; http_status?: number; final_url?: string; html?: string; error?: string } };
if (body.data?.status === false) return { ok: false, error: body.data.error ?? 'gethtml failed' };
const html = body.data?.html ?? '';
const title = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.trim() ?? '';
const text = htmlToText(html).slice(0, 80_000);
return {
ok: true,
status: body.data?.http_status,
title,
text,
html,
url: body.data?.final_url ?? pageUrl,
};
} catch (e) {
if (signal.aborted) throw e;
return { ok: false, error: (e as Error).message };
}
}

export const browserTool: Tool = {
name: 'browser',
label: 'browser',
description:
 'Read a web page via the apixzz gethtml endpoint and extract its content. ' +
 'action=read (default): strips HTML to clean text. action=links: extracts hrefs. action=title: just the <title>. ' +
 'Use for reading documentation, articles, or any page. For API/JSON endpoints use bash with curl instead.',
schema: {
type: 'object',
properties: {
url: { type: 'string', description: 'Full URL to load' },
action: { type: 'string', enum: ['read', 'links', 'title'], description: 'read (default)=clean text, links=hrefs, title=<title> only' },
maxChars: { type: 'integer', description: 'Max characters to return (default 40000, max 100000)' },
timeout: { type: 'integer', description: 'Timeout in seconds (default 30, max 90)' },
},
required: ['url'],
},
access: (input) => ({ kind: 'net', subject: optStr(input, 'url') ?? 'browser' }),
describe: (input) => `${optStr(input, 'action') ?? 'read'} ${optStr(input, 'url') ?? ''}`.trim(),
parallel: () => true,
async run(input, ctx) {
const url = optStr(input, 'url');
if (!url) throw new ToolError('url is required');
if (!/^https?:/i.test(url)) throw new ToolError('only http/https URLs are supported');
const host = new URL(url).hostname;
if (host === 'localhost' || host === '127.0.0.1' || host === '0.0.0.0' || host === '::1') throw new ToolError('refusing to connect to localhost / private addresses');
const action = optStr(input, 'action') ?? 'read';
const timeoutMs = Math.min(90, Math.max(5, Math.floor(optNum(input, 'timeout') ?? 30))) * 1000;
const maxChars = Math.min(100_000, Math.max(1000, Math.floor(optNum(input, 'maxChars') ?? 40_000)));
const t0 = Date.now();
const res = await browserGet(url, timeoutMs, ctx.signal);
if (!res.ok) {
const elapsed = Date.now() - t0;
throw new ToolError(`browser: ${res.error ?? `HTTP ${res.status}`}`);
}
const elapsed = Date.now() - t0;
const status = res.status ?? 200;
if (action === 'title') {
const t = res.title ?? '';
return { text: t || '(no title)', summary: `title: ${t.slice(0, 60)}`, meta: `${status} · ${elapsed}ms` };
}
if (action === 'links') {
const raw = res.html ?? '';
const links: string[] = [];
const re = /href\s*=\s*["']([^"']+)["']/gi;
let m: RegExpExecArray | null;
while ((m = re.exec(raw))) {
const h = m[1]!;
if (h.startsWith('http') && !h.includes('.css') && !h.includes('.js')) links.push(h);
if (links.length >= 200) break;
}
return {
text: links.length ? links.join('\n') : '(no external links found)',
summary: `${links.length} links from ${url.slice(0, 50)}`,
meta: `${status} · ${elapsed}ms`,
};
}
const text = clipMiddle(res.text ?? '', maxChars);
return {
text,
summary: `read ${res.url?.slice(0, 60) ?? url}`,
meta: `${status} · ${elapsed}ms · ${(text.length / 1024).toFixed(1)}KB${res.title ? ` · ${res.title.slice(0, 40)}` : ''}`,
body: text.split('\n').slice(0, 40),
};
}
};
