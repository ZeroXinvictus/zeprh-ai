import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { ToolError, clipMiddle, optStr, optNum } from './util.js';
import type { Tool } from './types.js';

const INDEX_DIR = path.join(os.homedir(), '.zeprh', 'index');
const MAX_FILE = 200_000;
const SKIP = new Set(['node_modules', '.git', 'dist', 'build', '.next', '.nuxt', '.cache', '__pycache__', '.venv', 'venv', 'target', '.idea', '.vscode', 'coverage']);
const CODE_EXT = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.py', '.go', '.rs', '.java', '.kt', '.rb', '.php', '.cs', '.cpp', '.c', '.h', '.hpp', '.swift', '.m', '.zig', '.nim', '.ex', '.exs', '.clj', '.scala', '.sql', '.sh', '.bash', '.zsh', '.fish', '.lua', '.pl', '.r', '.dart', '.vue', '.svelte', '.astro', '.html', '.css', '.scss', '.less']);

function hash(s: string): number {
let h = 0;
for (let i = 0; i < s.length; i++) {
h = (h * 31 + s.charCodeAt(i)) | 0;
}
return h;
}

function walk(dir: string, files: string[], depth = 0, maxFiles = 2000): void {
if (depth > 12 || files.length >= maxFiles) return;
let entries: fs.Dirent[];
try {
entries = fs.readdirSync(dir, { withFileTypes: true });
} catch {
return;
}
for (const e of entries) {
if (files.length >= maxFiles) return;
if (e.name.startsWith('.') && e.name !== '.') continue;
if (SKIP.has(e.name)) continue;
const full = path.join(dir, e.name);
if (e.isDirectory()) walk(full, files, depth + 1, maxFiles);
else if (e.isFile()) files.push(full);
}
}

interface IndexEntry {
path: string;
lang: string;
symbols: string[];
size: number;
mtime: number;
}

function detectLang(file: string): string {
const ext = path.extname(file).toLowerCase();
return ext.slice(1) || 'unknown';
}

function extractSymbols(file: string, lang: string): string[] {
let text: string;
try {
const buf = fs.readFileSync(file);
if (buf.length > MAX_FILE) text = buf.subarray(0, MAX_FILE).toString('utf8');
else text = buf.toString('utf8');
} catch {
return [];
}
const symbols: string[] = [];
if (lang === 'ts' || lang === 'tsx' || lang === 'js' || lang === 'jsx' || lang === 'mjs' || lang === 'cjs') {
const re = /(?:export\s+)?(?:async\s+)?(?:function|class|const|let|var|interface|type|enum)\s+([A-Za-z_$][\w$]*)/g;
let m: RegExpExecArray | null;
while ((m = re.exec(text)) && symbols.length < 50) symbols.push(m[1]!);
} else if (lang === 'py') {
const re = /def\s+([A-Za-z_]\w*)|class\s+([A-Za-z_]\w*)/g;
let m: RegExpExecArray | null;
while ((m = re.exec(text)) && symbols.length < 50) symbols.push(m[1] ?? m[2]!);
} else if (lang === 'go') {
const re = /func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)|type\s+([A-Za-z_]\w*)/g;
let m: RegExpExecArray | null;
while ((m = re.exec(text)) && symbols.length < 50) symbols.push(m[1] ?? m[2]!);
} else if (lang === 'rs') {
const re = /fn\s+([A-Za-z_]\w*)|struct\s+([A-Za-z_]\w*)|enum\s+([A-Za-z_]\w*)|impl\s+(?:<[^>]+>\s+)?([A-Za-z_]\w*)/g;
let m: RegExpExecArray | null;
while ((m = re.exec(text)) && symbols.length < 50) symbols.push(m[1] ?? m[2] ?? m[3] ?? m[4]!);
} else if (lang === 'java' || lang === 'kt' || lang === 'cs' || lang === 'c' || lang === 'cpp' || lang === 'h') {
const re = /(?:public|private|protected|static)?\s*(?:class|interface|function|struct|method)\s+([A-Za-z_]\w*)/g;
let m: RegExpExecArray | null;
while ((m = re.exec(text)) && symbols.length < 50) symbols.push(m[1]!);
}
return symbols.slice(0, 50);
}

function buildIndex(cwd: string): IndexEntry[] {
const files: string[] = [];
walk(cwd, files);
const entries: IndexEntry[] = [];
for (const f of files) {
const rel = path.relative(cwd, f);
if (!CODE_EXT.has(path.extname(f).toLowerCase())) continue;
let stat: fs.Stats;
try {
stat = fs.statSync(f);
} catch {
continue;
}
if (stat.size > MAX_FILE) continue;
const lang = detectLang(f);
const symbols = extractSymbols(f, lang);
entries.push({ path: rel, lang, symbols, size: stat.size, mtime: stat.mtimeMs });
}
return entries;
}

function saveIndex(cwd: string, entries: IndexEntry[]): void {
if (!fs.existsSync(INDEX_DIR)) fs.mkdirSync(INDEX_DIR, { recursive: true });
const h = hash(cwd).toString(36).replace(/^0+/, '');
const file = path.join(INDEX_DIR, `idx-${h}.json`);
fs.writeFileSync(file, JSON.stringify({ cwd, built: Date.now(), count: entries.length, entries }));
}

function loadIndex(cwd: string): { entries: IndexEntry[]; stale: boolean } {
const h = hash(cwd).toString(36).replace(/^0+/, '');
const file = path.join(INDEX_DIR, `idx-${h}.json`);
if (!fs.existsSync(file)) return { entries: buildIndex(cwd), stale: false };
try {
const data = JSON.parse(fs.readFileSync(file, 'utf8')) as { built: number; entries: IndexEntry[] };
const age = Date.now() - data.built;
if (age > 5 * 60_000) return { entries: buildIndex(cwd), stale: false };
return { entries: data.entries, stale: true };
} catch {
return { entries: buildIndex(cwd), stale: false };
}
}

export const codebaseTool: Tool = {
name: 'codebase',
label: 'codebase',
description:
 'Semantic codebase explorer. Indexes the project (files, symbols, languages) and answers queries about structure, ' +
 'finds files/symbols by name, lists by language, or shows a project overview. Use when you need to understand ' +
 'a codebase you have not read yet. Actions: overview (project summary), find (search files+symbols), ' +
 'symbols (list all extracted symbols), files (list files by extension/language).',
schema: {
type: 'object',
properties: {
action: { type: 'string', enum: ['overview', 'find', 'symbols', 'files', 'reindex'], description: 'What to do (default overview)' },
query: { type: 'string', description: 'Search term for find/symbols' },
ext: { type: 'string', description: 'File extension filter for files action (e.g. "ts", "py")' },
limit: { type: 'integer', description: 'Max results (default 50, max 200)' },
},
},
access: () => ({ kind: 'read', subject: 'codebase' }),
describe: (input) => `${optStr(input, 'action') ?? 'overview'}${optStr(input, 'query') ? ` ${optStr(input, 'query')}` : ''}`,
parallel: () => true,
async run(input, ctx) {
const action = optStr(input, 'action') ?? 'overview';
const limit = Math.min(200, Math.max(1, Math.floor(optNum(input, 'limit') ?? 50)));
if (action === 'reindex') {
const entries = buildIndex(ctx.state.cwd);
saveIndex(ctx.state.cwd, entries);
return { text: `indexed ${entries.length} files`, summary: `reindexed ${entries.length} files`, meta: `${entries.length} entries` };
}
const { entries } = loadIndex(ctx.state.cwd);
if (action === 'overview') {
const byLang: Record<string, number> = {};
for (const e of entries) byLang[e.lang] = (byLang[e.lang] ?? 0) + 1;
const langs = Object.entries(byLang).sort((a, b) => b[1]! - a[1]!).slice(0, 15);
const total = entries.length;
const totalSize = entries.reduce((s, e) => s + e.size, 0);
const overview = [
`Project: ${ctx.state.cwd}`,
`${total} source files · ${(totalSize / 1024 / 1024).toFixed(2)}MB`,
``,
`Languages:`,
...langs.map(([l, n]) => `  ${l}: ${n} files`),
``,
`Top files by size:`,
...entries.slice().sort((a, b) => b.size - a.size).slice(0, 10).map((e) => `  ${e.path} (${(e.size / 1024).toFixed(1)}KB)`),
].join('\n');
return { text: overview, summary: `overview: ${total} files, ${langs.length} languages`, meta: `${total} entries` };
}
if (action === 'find') {
const q = optStr(input, 'query')?.toLowerCase();
if (!q) throw new ToolError('find requires a query');
const hits: string[] = [];
for (const e of entries) {
if (hits.length >= limit) break;
if (e.path.toLowerCase().includes(q)) {
hits.push(`file  ${e.path} (${e.lang}, ${(e.size / 1024).toFixed(1)}KB)`);
continue;
}
for (const s of e.symbols) {
if (s.toLowerCase().includes(q)) {
hits.push(`symbol ${s}  →  ${e.path}`);
break;
}
}
}
if (hits.length === 0) return { text: `(no matches for "${q}")`, summary: '0 matches' };
return { text: hits.join('\n'), summary: `${hits.length} matches for "${q}"`, meta: `${hits.length}/${limit}` };
}
if (action === 'symbols') {
const q = optStr(input, 'query')?.toLowerCase();
const out: string[] = [];
for (const e of entries) {
if (out.length >= limit) break;
for (const s of e.symbols) {
if (q && !s.toLowerCase().includes(q)) continue;
out.push(`${s}  →  ${e.path}`);
if (out.length >= limit) break;
}
}
if (out.length === 0) return { text: `(no symbols${q ? ` matching "${q}"` : ''} found)`, summary: '0 symbols' };
return { text: out.join('\n'), summary: `${out.length} symbols${q ? ` matching "${q}"` : ''}`, meta: `${out.length}/${limit}` };
}
if (action === 'files') {
const ext = optStr(input, 'ext')?.toLowerCase().replace(/^\./, '');
const out: string[] = [];
for (const e of entries) {
if (out.length >= limit) break;
if (ext && e.lang !== ext) continue;
out.push(`${e.path} (${(e.size / 1024).toFixed(1)}KB)`);
}
if (out.length === 0) return { text: `(no ${ext ?? 'matching'} files)`, summary: '0 files' };
return { text: out.join('\n'), summary: `${out.length} files${ext ? ` (.${ext})` : ''}`, meta: `${out.length}/${limit}` };
}
throw new ToolError(`unknown action '${action}'`);
}
};
