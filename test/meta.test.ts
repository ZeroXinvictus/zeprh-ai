import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchTool } from '../src/tools/web.js';
import { bashTool } from '../src/tools/bash.js';
import type { Tool, ToolContext } from '../src/tools/types.js';

function ctx(): ToolContext {
const state = { resolve: (p: string) => p, cwd: '/tmp' } as never;
return { state, signal: AbortSignal.timeout(40_000), sink: {} as never, depth: 0, progress: () => {} };
}

test('fetch tool reports status and latency in meta', async () => {
const out = await fetchTool.run({ url: 'https://registry.npmjs.org/-/ping' }, ctx());
assert.match(out.meta ?? '', /^200/);
assert.match(out.meta ?? '', /ms/);
}, 30_000);

test('bash tool reports duration in meta', async () => {
const out = await bashTool.run({ command: 'echo hi' }, ctx());
assert.match(out.meta ?? '', /ms/);
}, 30_000);
