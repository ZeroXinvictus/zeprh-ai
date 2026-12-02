import fs from 'node:fs';
import { anySignal, plural } from '../util.js';
import { ToolError, clipMiddle, optNum, optStr, reqStr } from './util.js';
import type { Tool } from './types.js';

const APILX_DEFAULT = 'https://apixzz.my-website.eu.cc/api/v1';
export const APILX_BASE = process.env.ZEPRH_APILX_BASE || APILX_DEFAULT;

const SEARCH_ENDPOINTS: Record<string, string> = {
web: 'search/google-bing',
youtube: 'search/youtube',
spotify: 'search/spotify',
tiktok: 'search/tiktok',
pinterest: 'search/pinterest',
apple_music: 'search/apple-music',
capcut: 'search/capcut',
lyrics: 'search/lyrictiktok',
sticker: 'search/stickerpack',
};

const TOOLS: Record<string, string> = {
ocr: 'tools/ocr',
gethtml: 'tools/gethtml',
};

function host(): string {
return new URL(APILX_BASE).host;
}

interface ApiHit {
title?: string;
url?: string;
display_url?: string;
snippet?: string;
videoId?: string;
channel?: string;
views?: string;
published?: string;
length?: string;
thumbnail?: string;
image?: string;
link?: string;
domain?: string;
pinner_username?: string;
board_name?: string;
}

export interface SearchHit {
title: string;
url: string;
snippet: string;
}

export function parseSearchHits(payload: unknown, engine?: string): SearchHit[] {
const root = (payload ?? {}) as { data?: { results?: unknown } };
const raw = Array.isArray(root.data?.results) ? (root.data!.results as unknown[]) : [];
const hits: SearchHit[] = [];
for (const item of raw) {
const r = item as ApiHit;
if (engine === 'youtube') {
const url = r.url?.trim();
if (!url) continue;
const meta = [r.channel, r.views, r.published, r.length].filter(Boolean).join(' · ');
hits.push({ title: (r.title ?? '').trim(), url, snippet: meta || r.snippet?.trim() || '' });
if (hits.length >= 10) break;
continue;
}
if (engine === 'pinterest') {
const url = r.link?.trim() || r.image?.trim();
if (!url) continue;
const by = r.pinner_username ? `by ${r.pinner_username}` : '';
const board = r.board_name ? ` · ${r.board_name}` : '';
hits.push({ title: (r.title ?? '').trim() || '(image)', url, snippet: [r.domain, by, board].filter(Boolean).join(' · ') });
if (hits.length >= 10) break;
continue;
}
const url = r.url?.trim() || r.display_url?.trim();
if (!url || !/^https?:/.test(url)) continue;
hits.push({ title: (r.title ?? '').trim(), url, snippet: (r.snippet ?? '').trim() });
if (hits.length >= 10) break;
}
return hits;
}

export const searchTool: Tool = {
name: 'websearch',
label: 'search',
description:
 'Search the web or specific platforms. engine=web (default) uses Google/Bing via apixzz. ' +
 'Other engines: youtube, spotify, tiktok, pinterest, apple_music, capcut, lyrics, sticker. ' +
 'Follow up with browser or research to read pages.',
schema: {
type: 'object',
properties: {
query: { type: 'string', description: 'Search query' },
engine: {
type: 'string',
enum: ['web', 'youtube', 'spotify', 'tiktok', 'pinterest', 'apple_music', 'capcut', 'lyrics', 'sticker'],
description: 'Search engine/platform (default web)',
},
count: { type: 'integer', description: 'Maximum results (default 10, capped at 10)' },
},
required: ['query'],
},
access: () => ({ kind: 'net', subject: host() }),
describe: (input) => `${optStr(input, 'engine') ?? 'web'}: ${reqStr(input, 'query')}`.slice(0, 80),
parallel: () => true,
async run(input, ctx) {
const query = reqStr(input, 'query');
const engine = optStr(input, 'engine') ?? 'web';
const cap = Math.min(10, Math.max(1, Math.floor(optNum(input, 'count') ?? 10)));
const endpoint = SEARCH_ENDPOINTS[engine];
if (!endpoint) throw new ToolError(`unknown engine '${engine}'. Available: ${Object.keys(SEARCH_ENDPOINTS).join(', ')}`);
const url = `${APILX_BASE}/${endpoint}?query=${encodeURIComponent(query)}`;
const signal = anySignal([ctx.signal, AbortSignal.timeout(30_000)]);
const t0 = Date.now();
let res: Response;
try {
res = await fetch(url, { signal, headers: { accept: 'application/json' } });
} catch (e) {
if (ctx.signal.aborted) throw e;
throw new ToolError(`search request failed: ${(e as Error).message}`);
}
let body: unknown;
try {
body = await res.json();
} catch {
if (!res.ok) throw new ToolError(`search endpoint returned HTTP ${res.status}`);
throw new ToolError('search endpoint returned non-JSON data');
}
const payload = body as { data?: { status?: boolean; error?: string }; error?: { message?: string } };
if (payload.data?.status === false || !res.ok) {
throw new ToolError(`${engine} search failed: ${payload.data?.error ?? payload.error?.message ?? `HTTP ${res.status}`}`);
}
const hits = parseSearchHits(body, engine).slice(0, cap);
const elapsed = Date.now() - t0;
if (hits.length === 0) return { text: `no results for "${query}" on ${engine}`, summary: 'no results', meta: `${res.status} · ${elapsed}ms` };
const text = hits.map((h, i) => `${i + 1}. ${h.title || '(untitled)'}\n ${h.url}\n ${h.snippet}`).join('\n\n');
return { text, summary: `${plural(hits.length, 'result')} on ${engine}`, meta: `${res.status} · ${elapsed}ms` };
}
};

const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.tiff', '.tif', '.heic', '.pdf']);
const OCR_BASE = `${APILX_BASE}/tools/ocr`;

export const ocrTool: Tool = {
name: 'ocr',
label: 'ocr',
description:
 'Extract text from an image or screenshot using OCR via the apixzz endpoint. Provide a local file path. ' +
 'Returns the recognised text plus word and character counts.',
schema: {
type: 'object',
properties: {
path: { type: 'string', description: 'Path to the image file to read' },
timeout: { type: 'integer', description: 'Timeout in seconds (default 60, max 120)' },
},
required: ['path'],
},
access: () => ({ kind: 'net', subject: host() }),
describe: (input) => reqStr(input, 'path'),
parallel: () => false,
async run(input, ctx) {
const raw = reqStr(input, 'path');
const abs = ctx.state.resolve(raw);
let stat;
try {
stat = await fs.promises.stat(abs);
} catch {
throw new ToolError(`no such file: ${abs}`);
}
if (!stat.isFile()) throw new ToolError(`${abs} is not a file`);
if (stat.size === 0) throw new ToolError(`${abs} is empty`);
const ext = abs.slice(abs.lastIndexOf('.')).toLowerCase();
if (ext && !IMAGE_EXT.has(ext)) throw new ToolError(`unsupported file type ${ext}; pass an image such as .png, .jpg or .webp`);
const file = await fs.promises.readFile(abs);
const mime =
ext === '.png' ? 'image/png' :
ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' :
ext === '.gif' ? 'image/gif' :
ext === '.webp' ? 'image/webp' :
ext === '.bmp' ? 'image/bmp' :
ext === '.pdf' ? 'application/pdf' :
ext === '.heic' ? 'image/heic' :
ext === '.tiff' || ext === '.tif' ? 'image/tiff' :
'application/octet-stream';
const timeout = Math.min(120, Math.max(5, Math.floor(optNum(input, 'timeout') ?? 60))) * 1000;
const signal = anySignal([ctx.signal, AbortSignal.timeout(timeout)]);
const ocrT0 = Date.now();
const form = new FormData();
form.append('file', new Blob([file], { type: mime }), abs.slice(abs.lastIndexOf('/') + 1));
let res: Response;
try {
res = await fetch(OCR_BASE, { method: 'POST', body: form, signal });
} catch (e) {
if (ctx.signal.aborted) throw e;
throw new ToolError(`ocr request failed: ${(e as Error).message}`);
}
let body: unknown;
try {
body = await res.json();
} catch {
if (!res.ok) throw new ToolError(`ocr endpoint returned HTTP ${res.status}`);
throw new ToolError('ocr endpoint returned non-JSON data');
}
const payload = body as { status?: boolean; code?: number; data?: { status?: boolean; result?: string; total_words?: number; total_characters?: number; source?: string }; error?: { message?: string } };
if (payload.status === false || !res.ok) throw new ToolError(`ocr failed: ${payload.error?.message ?? `HTTP ${res.status}`}`);
const result = payload.data?.result ?? '';
const words = payload.data?.total_words ?? 0;
const chars = payload.data?.total_characters ?? 0;
if (!result.trim()) return { text: '(no readable text found in the image)', summary: 'empty', meta: `0 words · ${Date.now() - ocrT0}ms` };
return {
text: clipMiddle(result, 60_000),
summary: `${plural(words, 'word')} · ${chars} chars`,
meta: `${res.status} · ${Date.now() - ocrT0}ms · ${(file.length / 1024).toFixed(1)}KB`,
};
}
};
