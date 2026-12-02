import fs from 'node:fs/promises';
import path from 'node:path';
import { ToolError, clipMiddle, optStr, optNum, optBool } from './util.js';
import type { Tool } from './types.js';

const SKIP = new Set(['node_modules', '.git', 'dist', 'build', '.next', '.nuxt', '.cache', '__pycache__', '.venv', 'venv', 'target', '.idea', '.vscode', 'coverage', '.zeprh']);
const MAX_FILE = 300_000;

interface Hit {
file: string;
line: number;
content: string;
score: number;
}


function tokenScore(term: string, line: string): number {
const lower = line.toLowerCase();
const t = term.toLowerCase();
let score = 0;
if (lower.includes(t)) score += 3;
const words = lower.split(/\W+/);
for (const w of words) {
if (w === t) score += 2;
else if (w.startsWith(t) || t.startsWith(w)) score += 1;
}
return score;
}

async function searchDir(dir: string, terms: string[], files: string[], depth: number, maxFiles: number): Promise<Hit[]> {
if (depth > 12 || files.length >= maxFiles) return [];
let names: string[];
try {
names = await fs.readdir(dir);
} catch {
return [];
}
const hits: Hit[] = [];
for (const name of names) {
if (files.length >= maxFiles) break;
if (SKIP.has(name) || name.startsWith('.')) continue;
const full = path.join(dir, name);
let stat;
try {
stat = await fs.stat(full);
} catch {
continue;
}
if (stat.isDirectory()) {
if (process.env.ZEPRH_CODESEARCH_DIR && full === process.env.ZEPRH_CODESEARCH_DIR) continue;
hits.push(...(await searchDir(full, terms, files, depth + 1, maxFiles)));
continue;
}
if (!stat.isFile() || stat.size > MAX_FILE || stat.size === 0) continue;
const ext = path.extname(name).toLowerCase();
const isCode = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.py', '.go', '.rs', '.java', '.kt', '.rb', '.php', '.cs', '.cpp', '.c', '.h', '.hpp', '.swift', '.sh', '.sql', '.html', '.css', '.vue', '.svelte', '.zig', '.nim', '.ex', '.scala', '.clj', '.r', '.lua', '.pl'].includes(ext);
if (!isCode) continue;
files.push(full);
let text: string;
try {
text = await fs.readFile(full, 'utf8');
} catch {
continue;
}
const rel = path.relative(dir, full);
const lines = text.split('\n');
for (let i = 0; i < lines.length; i++) {
const line = lines[i]!.trim();
if (!line || line.length < 3) continue;
let total = 0;
for (const t of terms) total += tokenScore(t, line);
if (total >= 2) hits.push({ file: rel, line: i + 1, content: line.slice(0, 200), score: total });
}
}
return hits;
}

export const codeSearchTool: Tool = {
name: 'code_search',
label: 'csearch',
description:
 'Semantic code search. Finds files and lines that match a concept, not just an exact string. ' +
 'Takes one or more terms and scores lines by how many terms appear. Use when grep is too narrow ' +
 'and you want "find all places that deal with auth middleware" style results. Respects .gitignore-like skip list.',
schema: {
type: 'object',
properties: {
terms: {
type: 'array',
items: { type: 'string' },
description: 'One to four search terms (e.g. ["auth", "middleware", "jwt"])',
},
path: { type: 'string', description: 'Subdirectory to search (default cwd)' },
limit: { type: 'integer', description: 'Max results (default 40, max 200)' },
minScore: { type: 'integer', description: 'Minimum relevance score (default 2)' },
},
required: ['terms'],
},
access: () => ({ kind: 'read', subject: 'code_search' }),
describe: (input) => `csearch ${(optStr(input, 'path') ?? '.')} → ${JSON.stringify((input.terms as unknown[]) ?? [])}`.slice(0, 80),
parallel: () => true,
async run(input, ctx) {
const rawTerms = input.terms;
if (!Array.isArray(rawTerms) || rawTerms.length === 0) throw new ToolError('terms must be a non-empty array of strings');
const terms = (rawTerms as unknown[]).filter((t): t is string => typeof t === 'string').slice(0, 4);
if (terms.length === 0) throw new ToolError('at least one string term is required');
const sub = optStr(input, 'path') ?? '.';
const target = path.resolve(ctx.state.cwd, sub);
const limit = Math.min(200, Math.max(1, Math.floor(optNum(input, 'limit') ?? 40)));
const minScore = Math.max(1, Math.floor(optNum(input, 'minScore') ?? 2));
const t0 = Date.now();
const files: string[] = [];
const rawHits = await searchDir(target, terms, files, 0, 5000);
const scored = rawHits.filter((h) => h.score >= minScore).sort((a, b) => b.score - a.score).slice(0, limit);
const elapsed = Date.now() - t0;
if (scored.length === 0) {
return { text: `no matches for ${terms.join(' ')} in ${limit} files`, summary: '0 matches', meta: `${elapsed}ms` };
}
const text = scored.map((h) => `${h.file}:${h.line} [${h.score}] ${h.content}`).join('\n');
return {
text: clipMiddle(text, 40_000),
summary: `${scored.length} hits across ${new Set(scored.map((h) => h.file)).size} files`,
meta: `${scored.length}/${files.length} · ${elapsed}ms`,
};
}
};
