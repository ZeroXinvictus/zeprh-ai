import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ToolError, clipMiddle, optNum, optStr, reqStr } from './util.js';
import type { Tool } from './types.js';

interface Diagnostic {
  file: string;
  line: number;
  column: number;
  severity: 'error' | 'warning' | 'info';
  code: string;
  message: string;
}

function which(cmd: string): boolean {
  try {
    execFileSync(process.platform === 'win32' ? 'where' : 'command', [process.platform === 'win32' ? cmd : '-v', cmd], { stdio: 'ignore', timeout: 1500 });
    return true;
  } catch {
    return false;
  }
}

function nodeModulesRoot(start: string): string | null {
  let dir = start;
  for (let i = 0; i < 6; i++) {
    if (fs.existsSync(path.join(dir, 'node_modules'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

function hasNodeModule(cwd: string, name: string): boolean {
  const root = nodeModulesRoot(cwd);
  return root ? fs.existsSync(path.join(root, 'node_modules', name)) : false;
}

function localTsc(cwd: string): string | null {
  const root = nodeModulesRoot(cwd);
  if (!root) return null;
  const bin = path.join(root, 'node_modules', '.bin', 'tsc');
  return fs.existsSync(bin) ? bin : null;
}

function hasFile(cwd: string, name: string): boolean {
  return fs.existsSync(path.join(cwd, name));
}

function run(cmd: string, args: string[], cwd: string, timeoutMs: number): { code: number; out: string } {
  try {
    const out = execFileSync(cmd, args, { cwd, timeout: timeoutMs, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 8 * 1024 * 1024 }).toString();
    return { code: 0, out };
  } catch (e) {
    const err = e as { code?: number | null; stdout?: NodeJS.ReadableStream | Buffer; stderr?: NodeJS.ReadableStream | Buffer; message?: string };
    const stdout = (err.stdout ?? '').toString();
    const stderr = (err.stderr ?? '').toString();
    return { code: typeof err.code === 'number' ? err.code : 1, out: stdout + '\n' + stderr };
  }
}

function rel(cwd: string, f: string): string {
  return path.relative(cwd, f) || f;
}

const TSC_RE = /([^:\n()]+?\.(?:ts|tsx|js|jsx|mjs|cjs))\((\d+)(?:,(\d+))?\):\s*(error|warning)?\s*(TS\d+|)\s*(.*)/;

function parseTsc(out: string, cwd: string): Diagnostic[] {
  const diags: Diagnostic[] = [];
  for (const line of out.split('\n')) {
    const m = TSC_RE.exec(line.trim());
    if (!m) continue;
    diags.push({
      file: rel(cwd, path.resolve(cwd, m[1]!)),
      line: Number(m[2]),
      column: Number(m[3] ?? 0),
      severity: m[4] === 'error' ? 'error' : 'warning',
      code: m[5] || 'TS',
      message: m[6]!.trim(),
    });
  }
  return diags;
}

const PYLINE_RE = /^([^:]+?):(\d+):(\d+):\s*(\w+):\s*(.*)$/;

function parsePy(out: string, cwd: string): Diagnostic[] {
  const diags: Diagnostic[] = [];
  for (const line of out.split('\n')) {
    const m = PYLINE_RE.exec(line.trim());
    if (!m) continue;
    const sev = /error/i.test(m[4]!) ? 'error' : /warn/i.test(m[4]!) ? 'warning' : 'info';
    diags.push({ file: rel(cwd, path.resolve(cwd, m[1]!)), line: Number(m[2]), column: Number(m[3]), severity: sev, code: m[4]!, message: m[5]!.trim() });
  }
  return diags;
}

const GOPATH_RE = /([^:\n()]+?\.(?:go|mod))\((\d+)(?:,(\d+))?\):\s*(.*)/;

function parseGo(out: string, cwd: string): Diagnostic[] {
  const diags: Diagnostic[] = [];
  for (const line of out.split('\n')) {
    const m = GOPATH_RE.exec(line.trim());
    if (!m || /no such file/.test(m[4] ?? '')) continue;
    diags.push({ file: rel(cwd, path.resolve(cwd, m[1]!)), line: Number(m[2]), column: Number(m[3] ?? 0), severity: 'error', code: 'go', message: m[4]!.trim() });
  }
  return diags;
}

const RUST_RE = /error\[([A-Z0-9]+)\]|error(:?\s*)?|warning(:?\s*)?|-->\s*([^:]+):(\d+):(\d+)\s*(.*)/;

function parseRust(out: string, cwd: string): Diagnostic[] {
  const diags: Diagnostic[] = [];
  const lines = out.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const m = /-->\s*([^:]+):(\d+):(\d+)/.exec(lines[i] ?? '');
    if (!m) continue;
    const head = lines.slice(Math.max(0, i - 3), i + 1).join(' ');
    const sev = /error/.test(head) ? 'error' : /warning/.test(head) ? 'warning' : 'info';
    diags.push({ file: rel(cwd, path.resolve(cwd, m[1]!)), line: Number(m[2]), column: Number(m[3]), severity: sev, code: sev === 'error' ? 'rustc' : 'warn', message: head.replace(/^-->\s*[^:]+:\d+:\d+\s*/, '').trim() });
  }
  return diags;
}

function detect(cwd: string): string | null {
  if (hasFile(cwd, 'Cargo.toml')) return 'cargo check';
  if (hasFile(cwd, 'go.mod')) return 'go vet';
  if (hasFile(cwd, 'pyproject.toml') || hasFile(cwd, 'setup.py') || hasFile(cwd, 'requirements.txt')) return 'python';
  if (hasFile(cwd, 'tsconfig.json') && (localTsc(cwd) || which('tsc'))) return 'typescript';
  if (localTsc(cwd)) return 'typescript';
  if (which('ruff') || hasNodeModule(cwd, 'ruff')) return 'python';
  return null;
}

export const diagnosticsTool: Tool = {
  name: 'diagnostics',
  label: 'check',
  description:
    'Run the project language checker (TypeScript, Python, Go, Rust, or a generic parser) and return syntax and type errors as a structured list of file, line, severity and message. ' +
    'Optionally target a single file. Use this to verify your changes compile and type-check before declaring a task done.',
  schema: {
    type: 'object',
    properties: {
      file: { type: 'string', description: 'Optional: a single file to check instead of the whole project' },
      timeout: { type: 'integer', description: 'Timeout in seconds (default 120, max 300)' },
    },
  },
  access: (input, state) => {
    const file = optStr(input, 'file');
    return { kind: 'read', subject: file ? state.resolve(file) : 'project' };
  },
  describe: (input, state) => {
    const file = optStr(input, 'file');
    return file ? rel(state.cwd, state.resolve(file)) : 'project';
  },
  parallel: () => false,
  async run(input, ctx) {
    const cwd = ctx.state.cwd;
    const file = optStr(input, 'file');
    const timeoutMs = Math.min(300, Math.max(5, Math.floor(optNum(input, 'timeout') ?? 120))) * 1000;
    const signal = ctx.signal;
    if (signal.aborted) throw new ToolError('interrupted');

    if (file) {
      const abs = ctx.state.resolve(file);
      let stat;
      try {
        stat = await fs.promises.stat(abs);
      } catch {
        throw new ToolError(`no such file: ${abs}`);
      }
      if (!stat.isFile()) throw new ToolError(`${abs} is not a file`);
      const relp = rel(cwd, abs);
      const ext = path.extname(abs).toLowerCase();

      if (ext === '.ts' || ext === '.tsx' || ext === '.js' || ext === '.jsx') {
        const tscBin = localTsc(cwd);
        if (tscBin) {
          const out = run('node', [tscBin, '--noEmit', '--pretty', 'false', relp], cwd, timeoutMs).out;
          const diags = parseTsc(out, cwd).filter((d) => d.file === relp);
          return finish(diags, 'tsc', relp);
        }
 const text = await fs.promises.readFile(abs, 'utf8');
 return finish(syntaxScan(text, relp), 'parser', relp);
      }
      if (ext === '.py') {
        const py = which('python3') ? 'python3' : which('python') ? 'python' : null;
        if (!py) throw new ToolError('python not found to check this file');
        const out = run(py, ['-m', 'py_compile', relp], cwd, timeoutMs).out;
        const diags: Diagnostic[] = parsePy(out, cwd).length ? parsePy(out, cwd) : out.trim() ? [{ file: relp, line: 0, column: 0, severity: 'error' as const, code: 'py', message: out.trim().split('\n').pop()! }] : [];
        return finish(diags, py, relp);
      }
      if (ext === '.go') {
        const out = run('gofmt', ['-l', relp], cwd, timeoutMs).out;
        return finish(out.trim() ? [{ file: relp, line: 0, column: 0, severity: 'warning', code: 'gofmt', message: 'needs gofmt' }] : [], 'gofmt', relp);
      }
      const text = await fs.promises.readFile(abs, 'utf8');
      return finish(syntaxScan(text, relp), 'parser', relp);
    }

    const lang = detect(cwd);
    if (lang === 'typescript') {
      const bin = localTsc(cwd);
      const tscBin = bin ? ['node', bin, '--noEmit', '--pretty', 'false'] : which('tsc') ? ['tsc', '--noEmit', '--pretty', 'false'] : null;
      if (tscBin) {
        const out = run(tscBin[0], tscBin.slice(1), cwd, timeoutMs).out;
        return finish(parseTsc(out, cwd), 'tsc', 'project');
      }
    }
    if (lang === 'cargo check') {
      const out = run('cargo', ['check', '--message-format', 'short'], cwd, timeoutMs).out;
      return finish(parseRust(out, cwd), 'cargo', 'project');
    }
    if (lang === 'go vet') {
      const out = run('go', ['vet', './...'], cwd, timeoutMs).out;
      return finish(parseGo(out, cwd), 'go vet', 'project');
    }
    if (lang === 'python') {
      const py = which('ruff') ? ['ruff', 'check', '.'] : which('python3') ? ['python3', '-m', 'py_compile', '.'] : which('python') ? ['python', '-m', 'py_compile', '.'] : null;
      if (py) {
        const out = run(py[0], py.slice(1), cwd, timeoutMs).out;
        return finish(parsePy(out, cwd), py[0], 'project');
      }
    }
    return finish([], 'none', 'no language checker detected; run the project test/build manually');
  },
};

function finish(diags: Diagnostic[], toolName: string, scope: string): { text: string; summary: string; meta: string; isError?: boolean } {
  if (diags.length === 0) {
    return {
      text: `no problems found (checked ${scope} with ${toolName})`,
      summary: `clean · ${toolName}`,
      meta: `0 problems · ${toolName}`,
    };
  }
  const errors = diags.filter((d) => d.severity === 'error').length;
  const warnings = diags.filter((d) => d.severity === 'warning').length;
  const shown = diags.slice(0, 60);
  const lines = shown.map((d) => {
    const loc = `${d.file}${d.line ? `:${d.line}${d.column ? `:${d.column}` : ''}` : ''}`;
    return `${d.severity === 'error' ? '×' : d.severity === 'warning' ? '~' : '·'} ${loc}  [${d.code}] ${d.message}`;
  });
  const more = diags.length > shown.length ? `\n… ${diags.length - shown.length} more` : '';
  const text = clipMiddle(`Found ${diags.length} problem(s) via ${toolName} in ${scope}:\n${lines.join('\n')}${more}`, 40_000);
  const summary = `${errors} error${errors === 1 ? '' : 's'}${warnings ? `, ${warnings} warning${warnings === 1 ? '' : 's'}` : ''}`;
  const meta = `${diags.length} problem(s) · ${toolName}`;
  return { text, summary, meta, isError: errors > 0 };
}

function syntaxScan(text: string, file: string): Diagnostic[] {
  const diags: Diagnostic[] = [];
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const opens = (line.match(/\{|\(|\[/g) || []).length;
    const closes = (line.match(/\}|\)|\]/g) || []).length;
    if (opens !== closes && diags.length < 8 && /\S/.test(line)) {
      diags.push({ file, line: i + 1, column: 0, severity: 'info', code: 'syntax', message: `possible unbalanced delimiter on this line` });
    }
  }
  return diags;
}
