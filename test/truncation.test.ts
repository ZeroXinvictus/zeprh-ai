import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runLoop, type LoopEnv } from '../src/core/loop.js';

test('a tool call cut off by the output limit is not executed and is flagged to resume', async () => {
 const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zeprh-trunc-'));
 const file = path.join(dir, 'a.txt');
 const provider = {
  id: 'fake',
  async chat() {
   return {
    stop: 'length',
    usage: { input: 10, output: 10 },
    content: [{ type: 'tool_use', id: 'c1', name: 'write', input: {}, parseError: 'tool arguments were not valid JSON' }],
   };
  },
 };
 const events: string[] = [];
 const sink = {
  depth: 0,
  status() {},
  text() {},
  textEnd() {},
  tool(ev) {
   events.push(ev.summary ?? '');
  },
  usage() {},
  notice() {},
  async confirm() {
   return 'deny' as const;
  },
  async ask() {
   return '';
  },
  todos() {},
  child() {
   return sink;
  },
 };
 const state = {
  cwd: dir,
  resolve: (p: string) => path.resolve(dir, p),
  inside: (abs: string) => !path.relative(dir, abs).startsWith('..'),
  snapshot: () => {},
  readFiles: new Map<string, number>(),
 };
 const perms = {
  mode: 'auto',
  decide: () => ({ action: 'allow' as const }),
  remember() {},
 };
 const messages = [{ role: 'user' as const, content: [{ type: 'text' as const, text: 'write a file' }] }];
 const env = {
  provider,
  model: 'fake',
  maxTokens: 100,
  system: () => '',
  subSystem: () => '',
  tools: [],
  messages,
  state,
  perms,
  sink,
  signal: AbortSignal.timeout(5000),
  maxTurns: 3,
  allowSubagents: true,
 } as unknown as LoopEnv;
 const out = await runLoop(env);
 assert.ok(events.some((e) => e === 'truncated by output limit'), 'truncation should be flagged');
 const last = messages[messages.length - 1]!;
 const tr = last.content[0] as { type: string; isError?: boolean };
 assert.equal(tr.type, 'tool_result');
 assert.equal(tr.isError, true);
 assert.ok(!fs.existsSync(file), 'a cut-off write must not create a partial file');
 assert.equal(out.turns, 1);
 fs.rmSync(dir, { recursive: true, force: true });
});
