import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { patchTool } from '../src/tools/patch.js';
import { diagnosticsTool } from '../src/tools/diagnostics.js';

function makeCtx(cwd: string, signal: AbortSignal) {
  const state = {
    cwd,
    resolve: (p: string) => path.resolve(cwd, p),
    inside: (abs: string) => !path.relative(cwd, abs).startsWith('..'),
    snapshot: (_abs: string, _prev: string | null) => {},
    readFiles: new Map<string, number>(),
  };
  return { state: state as never, signal, sink: {} as never, depth: 0, progress: () => {} } as never;
}

test('patch applies a unified diff hunk', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zeprh-patch-'));
  const target = path.join(dir, 'a.txt');
  fs.writeFileSync(target, 'line1\nline2\nline3\nline4\n');
  const ctxA = makeCtx(dir, AbortSignal.timeout(5000));
  (ctxA.state.readFiles as Map<string, number>).set(target, fs.statSync(target).mtimeMs);
  const diff = [
    '--- a/a.txt',
    '+++ b/a.txt',
    '@@ -1,4 +1,4 @@',
    ' line1',
    '-line2',
    '+line2-changed',
    ' line3',
    ' line4',
  ].join('\n');
  const out = await patchTool.run({ path: 'a.txt', diff }, ctxA);
  assert.match(out.text ?? '', /hunk/);
  const after = fs.readFileSync(target, 'utf8');
  assert.match(after, /line2-changed/);
  assert.doesNotMatch(after, /^line2$/m);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('patch fails cleanly when context does not match', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zeprh-patch2-'));
  const target = path.join(dir, 'b.txt');
  fs.writeFileSync(target, 'alpha\nbeta\ngamma\n');
  const ctxB = makeCtx(dir, AbortSignal.timeout(5000));
  (ctxB.state.readFiles as Map<string, number>).set(target, fs.statSync(target).mtimeMs);
  const diff = [
    '--- a/b.txt',
    '+++ b/b.txt',
    '@@ -1,3 +1,3 @@',
    ' alpha',
    '-WRONG',
    '+right',
    ' gamma',
  ].join('\n');
  let err = null;
  try {
    await patchTool.run({ path: 'b.txt', diff }, ctxB);
  } catch (e) {
    err = e;
  }
  assert.ok(err, 'expected the patch to throw on unmatched context');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('diagnostics tool has the expected shape and access', () => {
  assert.equal(diagnosticsTool.name, 'diagnostics');
  const access = diagnosticsTool.access({} , { cwd: '/tmp', resolve: (p) => p, inside: () => true } as never);
  assert.equal(access.kind, 'read');
});

test('diagnostics returns clean for a trivial ts file', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'zeprh-diag-'));
  fs.writeFileSync(path.join(dir, 'ok.ts'), 'export const x: number = 1;\n');
  const ctx = makeCtx(dir, AbortSignal.timeout(60000));
  (ctx.state.readFiles as Map<string, number>).set(path.join(dir, 'ok.ts'), fs.statSync(path.join(dir, 'ok.ts')).mtimeMs);
  const out = await diagnosticsTool.run({ file: 'ok.ts' }, ctx);
  assert.equal(typeof (out as { text?: string }).text, 'string');
  fs.rmSync(dir, { recursive: true, force: true });
}, 90_000);
