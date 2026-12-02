import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { ToolError, clipMiddle, optStr, optNum, optBool } from './util.js';
import type { Tool } from './types.js';
import type { Plan } from '../core/state.js';

export const planTool: Tool = {
name: 'plan',
label: 'plan',
description:
 'Create or update a structured implementation plan. Use when starting a multi-step task. The plan persists across turns and is visible to the user. ' +
 'Each step has a title, status (pending/active/done/skipped), and optional detail. Keep one step active at a time. ' +
 'This is different from todo: plan is the high-level strategy, todo tracks granular sub-tasks within a step.',
schema: {
type: 'object',
properties: {
title: { type: 'string', description: 'Plan title (first call only, or to rename)' },
steps: {
type: 'array',
description: 'Complete list of steps',
items: {
type: 'object',
properties: {
id: { type: 'string', description: 'Short identifier (e.g. "setup", "impl", "test")' },
title: { type: 'string' },
status: { type: 'string', enum: ['pending', 'active', 'done', 'skipped'] },
detail: { type: 'string', description: 'What this step involves' },
},
required: ['id', 'title', 'status'],
},
},
},
required: ['steps'],
},
access: () => ({ kind: 'meta', subject: 'plan' }),
describe: (input) => {
const steps = Array.isArray(input.steps) ? input.steps : [];
const active = steps.find((s: { status?: string }) => s.status === 'active');
return active ? `plan: ${active.title ?? active.id}` : `plan: ${steps.length} steps`;
},
parallel: () => false,
async run(input, ctx) {
if (!Array.isArray(input.steps)) throw new ToolError("'steps' must be an array");
const steps = input.steps.map((s) => {
const item = s as { id?: unknown; title?: unknown; status?: unknown; detail?: unknown };
return {
id: String(item.id ?? ''),
title: String(item.title ?? ''),
status: (['pending', 'active', 'done', 'skipped'].includes(String(item.status)) ? item.status : 'pending') as string,
detail: item.detail ? String(item.detail) : undefined,
};
}).filter((s) => s.id !== '');
if (steps.length === 0) throw new ToolError('at least one step with an id is required');
if (steps.filter((s) => s.status === 'active').length > 1) throw new ToolError('only one step can be active at a time');
ctx.state.plan = { title: optStr(input, 'title'), steps } as Plan;
const title = optStr(input, 'title') ?? 'plan';
const done = steps.filter((s) => s.status === 'done').length;
ctx.sink.status(`plan ${title}: ${done}/${steps.length} done`);
return { text: `plan updated: ${steps.map((s) => `[${s.status}] ${s.title}`).join(', ')}`, summary: `${done}/${steps.length} steps done` };
}
};

export const diffTool: Tool = {
name: 'diff',
label: 'diff',
description:
 'Show a unified diff between two versions of a file. Use action=files to diff two paths on disk, action=git to diff against git (staged, last commit, or branch). ' +
 'Returns a standard unified diff that can be applied with the patch tool.',
schema: {
type: 'object',
properties: {
action: { type: 'string', enum: ['files', 'git'], description: 'files: diff two paths. git: diff against a git ref' },
a: { type: 'string', description: 'First file path (for action=files)' },
b: { type: 'string', description: 'Second file path (for action=files)' },
ref: { type: 'string', description: 'Git ref to diff against (e.g. HEAD~1, main, branch-name). For action=git' },
staged: { type: 'boolean', description: 'For git action: diff staged changes vs HEAD' },
context: { type: 'integer', description: 'Context lines around changes (default 3, max 20)' },
},
required: ['action'],
},
access: (input) => ({ kind: 'read', subject: optStr(input, 'a') ?? optStr(input, 'ref') ?? 'diff' }),
describe: (input) => {
const a = optStr(input, 'a');
const b = optStr(input, 'b');
if (a && b) return `diff ${a} vs ${b}`;
if (optStr(input, 'ref')) return `git diff ${optStr(input, 'ref')}`;
return 'git diff';
},
parallel: () => true,
async run(input, ctx) {
const action = optStr(input, 'action');
const ctxLines = Math.min(20, Math.max(0, Math.floor(optNum(input, 'context') ?? 3)));
if (action === 'files') {
const a = optStr(input, 'a');
const b = optStr(input, 'b');
if (!a || !b) throw new ToolError('files action requires a and b paths');
const pa = path.resolve(ctx.state.cwd, a);
const pb = path.resolve(ctx.state.cwd, b);
for (const [label, p] of [['a', pa], ['b', pb]]) {
if (!fs.existsSync(p)) throw new ToolError(`${label} file not found: ${p}`);
}
const cmd = `diff -U${ctxLines} "${pa}" "${pb}"`;
let out: string;
try {
out = execFileSync('sh', ['-c', cmd], { encoding: 'utf8', timeout: 10_000, maxBuffer: 2 * 1024 * 1024 });
} catch (e) {
const err = e as { stdout?: Buffer | string; stderr?: Buffer | string; code?: number };
out = `${(err.stdout ?? '').toString()}${(err.stderr ?? '').toString()}`.trim();
}
if (!out) return { text: '(no differences)', summary: 'identical' };
return { text: clipMiddle(out, 40_000), summary: `diff ${a} vs ${b}`, meta: `${out.split('\n').length} lines` };
}
if (action === 'git') {
const ref = optStr(input, 'ref');
const staged = optBool(input, 'staged');
const args: string[] = ['--no-pager', 'diff', `-U${ctxLines}`];
if (staged) args.push('--staged');
if (ref) args.push(ref);
let out: string;
try {
out = execFileSync('git', args, { cwd: ctx.state.cwd, encoding: 'utf8', timeout: 15_000, maxBuffer: 2 * 1024 * 1024 });
} catch (e) {
const err = e as { stdout?: Buffer | string; stderr?: Buffer | string };
out = `${(err.stdout ?? '').toString()}${(err.stderr ?? '').toString()}`.trim();
}
if (!out) return { text: '(no differences)', summary: 'identical' };
return { text: clipMiddle(out, 40_000), summary: `git diff ${staged ? '(staged)' : ''}${ref ? ` ${ref}` : ''}`, meta: `${out.split('\n').length} lines` };
}
throw new ToolError(`unknown action '${action}'. Use 'files' or 'git'.`);
}
};
