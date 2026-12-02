import fs from 'node:fs/promises';
import path from 'node:path';
import { ToolError, clipMiddle, optStr, optNum, reqStr } from './util.js';
import type { Tool } from './types.js';

function parseNb(json: string): { cells: Array<{ cell_type: string; source: string; outputs: unknown }> } {
const nb = JSON.parse(json) as { cells?: Array<{ cell_type?: string; source?: unknown; outputs?: unknown }> };
return { cells: (nb.cells ?? []).map((c) => ({
cell_type: c.cell_type ?? 'code',
source: Array.isArray(c.source) ? c.source.join('') : String(c.source ?? ''),
outputs: c.outputs,
})) };
}

function toNb(cells: Array<{ cell_type: string; source: string; outputs?: unknown }>): string {
return JSON.stringify({
nbformat: 4,
nbformat_minor: 5,
metadata: {},
cells: cells.map((c) => ({
cell_type: c.cell_type,
metadata: {},
source: c.source,
outputs: c.outputs ?? [],
execution_count: null,
})),
}, null, 1);
}

export const notebookTool: Tool = {
name: 'notebook',
label: 'notebook',
description:
 'Read and edit Jupyter notebooks (.ipynb). action=read: list cells. action=edit: replace a cell by index. ' +
 'action=append: add a new cell. action=delete: remove a cell. action=run: (not supported — use bash for jupyter). ' +
 'Cell source is a plain string; newlines are \\n. Use for ML/data notebooks.',
schema: {
type: 'object',
properties: {
path: { type: 'string', description: 'Path to the .ipynb file' },
action: { type: 'string', enum: ['read', 'edit', 'append', 'delete'], description: 'What to do' },
index: { type: 'integer', description: 'Cell index (0-based) for edit/delete' },
source: { type: 'string', description: 'Cell content (for edit/append)' },
cell_type: { type: 'string', enum: ['code', 'markdown'], description: 'Type for new cells (default code)' },
},
required: ['path', 'action'],
},
access: (input) => ({ kind: 'edit', subject: optStr(input, 'path') ?? 'notebook' }),
describe: (input) => `${optStr(input, 'action')} ${optStr(input, 'path') ?? ''}`.trim().slice(0, 80),
parallel: () => false,
async run(input, ctx) {
const raw = reqStr(input, 'path');
const abs = ctx.state.resolve(raw);
let content: string;
try {
content = await fs.readFile(abs, 'utf8');
} catch {
throw new ToolError(`no such notebook: ${abs}`);
}
const nb = parseNb(content);
const action = optStr(input, 'action')!;
if (action === 'read') {
const lines = nb.cells.map((c, i) => `[${i}] ${c.cell_type}: ${c.source.slice(0, 120).replace(/\n/g, '\\n')}`);
return { text: lines.join('\n') || '(empty notebook)', summary: `${nb.cells.length} cells`, meta: `${nb.cells.length} cells` };
}
if (action === 'edit') {
const idx = Math.floor(optNum(input, 'index') ?? -1);
if (idx < 0 || idx >= nb.cells.length) throw new ToolError(`cell index ${idx} out of range (0-${nb.cells.length - 1})`);
const src = optStr(input, 'source');
if (!src) throw new ToolError('edit requires source');
nb.cells[idx]!.source = src;
fs.writeFile(abs, toNb(nb.cells));
return { text: `updated cell ${idx}`, summary: `cell ${idx} edited`, meta: `${nb.cells.length} cells` };
}
if (action === 'append') {
const src = optStr(input, 'source') ?? '';
const type = optStr(input, 'cell_type') === 'markdown' ? 'markdown' : 'code';
nb.cells.push({ cell_type: type, source: src, outputs: type === 'code' ? [] : undefined });
fs.writeFile(abs, toNb(nb.cells));
return { text: `appended ${type} cell at index ${nb.cells.length - 1}`, summary: 'cell appended', meta: `${nb.cells.length} cells` };
}
if (action === 'delete') {
const idx = Math.floor(optNum(input, 'index') ?? -1);
if (idx < 0 || idx >= nb.cells.length) throw new ToolError(`cell index ${idx} out of range (0-${nb.cells.length - 1})`);
nb.cells.splice(idx, 1);
fs.writeFile(abs, toNb(nb.cells));
return { text: `deleted cell ${idx}`, summary: 'cell deleted', meta: `${nb.cells.length} cells` };
}
throw new ToolError(`unknown action '${action}'`);
}
};
