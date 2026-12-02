import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { paths } from '../config.js';
import { stripAnsi } from '../util.js';
import type { Job, RunState } from './state.js';

export interface ShellResult {
  output: string;
  code: number | null;
  timedOut: boolean;
  aborted: boolean;
  cwd: string | null;
}

export interface ShellOptions {
  cwd: string;
  timeoutMs: number;
  signal: AbortSignal;
  onLine?: (line: string) => void;
}

let shellName: string | null = null;

function posixShell(): string {
  if (shellName) return shellName;
  shellName = fs.existsSync('/bin/bash') || fs.existsSync('/usr/bin/bash') || fs.existsSync('/usr/local/bin/bash') ? 'bash' : 'sh';
  return shellName;
}

function shellEnv(): NodeJS.ProcessEnv {
  return {
    ...process.env,
    TERM: 'dumb',
    PAGER: 'cat',
    GIT_PAGER: 'cat',
    GIT_TERMINAL_PROMPT: '0',
    NO_COLOR: '1',
    FORCE_COLOR: '0',
    CI: process.env.CI ?? '1',
  };
}

function killGroup(pid: number | undefined, signal: NodeJS.Signals): void {
  if (!pid) return;
  try {
    process.kill(process.platform === 'win32' ? pid : -pid, signal);
  } catch {
    return;
  }
}

const KEEP_HEAD = 150_000;
const KEEP_TAIL = 150_000;

export function runShell(command: string, opts: ShellOptions): Promise<ShellResult> {
  return new Promise((resolve) => {
    const win = process.platform === 'win32';
    const script = win ? command : `${command}\n__zeprh_rc=$?\npwd >&3 2>/dev/null\nexit $__zeprh_rc`;
    const child = win
      ? spawn('cmd.exe', ['/d', '/s', '/c', command], { cwd: opts.cwd, env: shellEnv(), stdio: ['ignore', 'pipe', 'pipe'] })
      : spawn(posixShell(), ['-c', script], {
          cwd: opts.cwd,
          env: shellEnv(),
          stdio: ['ignore', 'pipe', 'pipe', 'pipe'],
          detached: true,
        });

    let head = '';
    let tail = '';
    let dropped = 0;
    let partial = '';
    let cwd: string | null = null;
    let timedOut = false;
    let aborted = false;
    let settled = false;

    const take = (chunk: string): void => {
      if (head.length < KEEP_HEAD) {
        const room = KEEP_HEAD - head.length;
        head += chunk.slice(0, room);
        chunk = chunk.slice(room);
      }
      if (chunk) {
        tail += chunk;
        if (tail.length > KEEP_TAIL) {
          dropped += tail.length - KEEP_TAIL;
          tail = tail.slice(tail.length - KEEP_TAIL);
        }
      }
    };

    const feed = (chunk: string): void => {
      take(chunk);
      if (!opts.onLine) return;
      partial += chunk;
      const parts = partial.split('\n');
      partial = parts.pop() ?? '';
      for (const line of parts) {
        const clean = stripAnsi(line).trim();
        if (clean) opts.onLine(clean);
      }
    };

    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', feed);
    child.stderr?.on('data', feed);
    const extra = child.stdio[3];
    if (extra && 'setEncoding' in extra) {
      extra.setEncoding('utf8');
      extra.on('data', (d: string) => {
        cwd = (cwd ?? '') + d;
      });
    }

    const timer = setTimeout(() => {
      timedOut = true;
      killGroup(child.pid, 'SIGTERM');
      setTimeout(() => killGroup(child.pid, 'SIGKILL'), 2000).unref();
    }, opts.timeoutMs);

    const onAbort = (): void => {
      aborted = true;
      killGroup(child.pid, 'SIGTERM');
      setTimeout(() => killGroup(child.pid, 'SIGKILL'), 1500).unref();
    };
    if (opts.signal.aborted) onAbort();
    else opts.signal.addEventListener('abort', onAbort, { once: true });

    const finish = (code: number | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      opts.signal.removeEventListener('abort', onAbort);
      const middle = dropped > 0 ? `\n[... ${dropped} characters omitted ...]\n` : '';
      resolve({
        output: stripAnsi(head + middle + tail).replace(/\r\n/g, '\n').replace(/\n+$/, ''),
        code,
        timedOut,
        aborted,
        cwd: cwd ? String(cwd).trim() : null,
      });
    };

    child.on('error', (err) => {
      take(`failed to start shell: ${err.message}`);
      finish(127);
    });
    child.on('close', (code) => finish(code));
    child.on('exit', (code) => {
      setTimeout(() => {
        child.stdout?.destroy();
        child.stderr?.destroy();
        finish(code);
      }, 800).unref();
    });
  });
}

export function startJob(command: string, state: RunState): Job {
  fs.mkdirSync(paths.jobs(), { recursive: true });
  const id = state.newJobId();
  const log = path.join(paths.jobs(), `${process.pid}-${id}.log`);
  const fd = fs.openSync(log, 'w');
  const win = process.platform === 'win32';
  const child = win
    ? spawn('cmd.exe', ['/d', '/s', '/c', command], { cwd: state.cwd, env: shellEnv(), stdio: ['ignore', fd, fd], detached: true })
    : spawn(posixShell(), ['-c', command], { cwd: state.cwd, env: shellEnv(), stdio: ['ignore', fd, fd], detached: true });
  fs.closeSync(fd);
  const job: Job = { id, pid: child.pid ?? 0, command, log, startedAt: Date.now(), exited: false, code: null };
  child.on('exit', (code) => {
    job.exited = true;
    job.code = code;
  });
  child.on('error', () => {
    job.exited = true;
    job.code = 127;
  });
  child.unref();
  state.jobs.set(id, job);
  return job;
}

export function readJobLog(job: Job, maxChars: number): string {
  try {
    const data = fs.readFileSync(job.log, 'utf8');
    const clean = stripAnsi(data);
    return clean.length > maxChars ? clean.slice(clean.length - maxChars) : clean;
  } catch {
    return '';
  }
}

export function stopJob(job: Job): void {
  killGroup(job.pid, 'SIGTERM');
  setTimeout(() => killGroup(job.pid, 'SIGKILL'), 1500).unref();
}
