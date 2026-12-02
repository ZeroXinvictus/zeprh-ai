import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ToolError, clipMiddle, optStr, reqStr } from './util.js';
import type { Tool } from './types.js';

type GitSub = 'status' | 'diff' | 'log' | 'commit' | 'branch' | 'checkout' | 'merge' | 'rebase' | 'tag' | 'show' | 'stash' | 'remote';

const ALLOWED: Record<GitSub, string[]> = {
 status: ['--short', '-s', '--porcelain'],
 diff: ['--staged', '--cached', '--stat', '--name-only', '--name-status', '-U', '-p', '--unified'],
 log: ['--oneline', '--no-pager', '-n', '--since', '--until', '--author', '--grep', '--pretty', '--format', '-1', '-2', '-3', '-5', '-10', '-20'],
 commit: ['-m', '-a', '--amend', '--no-edit', '--dry-run'],
 branch: ['-a', '-d', '-D', '-m', '-r', '--list', '-v', '-vv'],
 checkout: ['-b', '-B', '--', '-f', '-t'],
 merge: ['--no-ff', '--squash', '--ff-only', '--abort', '-m'],
 rebase: ['--continue', '--abort', '--skip', '--interactive', '-i', '-m'],
 tag: ['-a', '-d', '-l', '-f'],
 show: ['--stat', '--name-only', '--name-status', '-p', '-n'],
 stash: ['list', 'push', 'pop', 'drop', 'apply', 'create'],
 remote: ['-v', 'add', 'remove', 'rename'],
};

function runGit(args: string[], cwd: string, timeoutMs: number): { code: number; out: string } {
 try {
  const out = execFileSync('git', ['--no-pager', ...args], { cwd, timeout: timeoutMs, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 2 * 1024 * 1024 }).toString();
  return { code: 0, out };
 } catch (e) {
  const err = e as { code?: number; stdout?: string | Buffer; stderr?: string | Buffer };
  return { code: typeof err.code === 'number' ? err.code : 1, out: `${(err.stdout ?? '').toString()}${(err.stderr ?? '').toString()}`.trim() };
 }
}

export const gitTool: Tool = {
 name: 'git',
 label: 'git',
 description:
 'Run a git command. Supported subcommands: status, diff, log, commit, branch, checkout, merge, rebase, tag, show, stash, remote. ' +
 'Commit messages must be passed via the `message` parameter. Use `git status` to check working tree state before committing.',
 schema: {
  type: 'object',
  properties: {
   sub: { type: 'string', enum: Object.keys(ALLOWED) as GitSub[], description: 'Git subcommand' },
   args: { type: 'array', items: { type: 'string' }, description: 'Additional arguments (flags and values)' },
   message: { type: 'string', description: 'Commit message (for git commit only)' },
   timeout: { type: 'integer', description: 'Timeout in seconds (default 60, max 120)' },
  },
  required: ['sub'],
 },
 access: () => ({ kind: 'exec', subject: 'git', safe: false }),
 describe: (input, state) => `git ${reqStr(input, 'sub')}${Array.isArray(input.args) ? ' ' + (input.args as unknown[]).filter((a): a is string => typeof a === 'string').join(' ') : ''}`,
 parallel: () => false,
 async run(input, ctx) {
  const sub = reqStr(input, 'sub') as GitSub;
  if (!ALLOWED[sub]) throw new ToolError(`unsupported git subcommand '${sub}'. Allowed: ${Object.keys(ALLOWED).join(', ')}`);
  const args = Array.isArray(input.args) ? (input.args as unknown[]).filter((a): a is string => typeof a === 'string') : [];
  const t0 = Date.now();
  const timeoutMs = Math.min(120, Math.max(5, Math.floor(input.timeout as number ?? 60))) * 1000;
  const cwd = ctx.state.cwd;
  const allowedFlags = new Set(ALLOWED[sub]);
  const filtered = args.filter((a) => {
   if (allowedFlags.has(a)) return true;
   if (a.startsWith('-')) {
    const base = a.replace(/=.*/, '');
    return allowedFlags.has(base);
   }
   return true;
  });
  const fullArgs: string[] = [sub, ...filtered];
  if (sub === 'commit') {
   const msg = optStr(input, 'message');
   if (!msg) throw new ToolError('commit requires a message parameter');
   fullArgs.push('-m', msg);
  }
  const { code, out } = runGit(fullArgs, cwd, timeoutMs);
  const elapsed = Date.now() - t0;
  const meta = `exit ${code} · ${elapsed}ms`;
  if (code !== 0) {
   return { text: clipMiddle(out, 20_000), summary: `git ${sub} failed`, meta: meta, isError: true };
  }
  return { text: out || `(no output)`, summary: `git ${sub}`, meta: meta };
 },
};
