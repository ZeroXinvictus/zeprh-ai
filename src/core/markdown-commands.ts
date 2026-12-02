import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import { ToolError } from '../tools/util.js';
import type { RunState } from './state.js';

export interface CommandDef {
 name: string;
 description: string;
 model?: string;
 subtask?: boolean;
 body: string;
 source: string;
}

const FRONTMATTER = /^---\s*([\s\S]*?)\s*---\s*/;
const SHELL_BLOCK_RE = /!\`([\s\S]*?)\`/g;
const MAX_BODY = 20_000;
const MAX_SHELL_OUTPUT = 8_000;

function runBlock(block: string, cwd: string): string {
 try {
  const out = execFileSync('bash', ['-c', block], { cwd, encoding: 'utf8', timeout: 25_000, maxBuffer: 1024 * 1024 });
  return out.slice(0, MAX_SHELL_OUTPUT);
 } catch (e) {
  const err = e as { message?: string; stderr?: NodeJS.ArrayBufferView | null };
  return `[shell exited ${String(err.message ?? '?').replace(/\n.*/, '').slice(0, 120)}]\n${((err.stderr as Buffer | null) ?? Buffer.from('')).toString().slice(0, 2000)}`;
 }
}

function parseFrontmatter(text: string): { meta: Record<string, unknown>; body: string } {
 const m = FRONTMATTER.exec(text);
 if (!m) return { meta: {}, body: text.trim() };
 const raw = m[1]!;
 const lines = raw.split('\n');
 const map: Record<string, unknown> = {};
 for (const line of lines) {
  const kv = /^\s*(description|model|subtask|agent|temperature|max_tokens|mode|prompt_template)\s*:\s*(.+)$/i.exec(line);
  if (!kv) continue;
  const key = kv[1]!.toLowerCase();
  let val = kv[2]!.trim().replace(/^[`'"]|[`'"]$/g, '');
  if (val === 'true' || val === 'false') map[key] = val === 'true';
  else if (!Number.isNaN(Number(val)) && val !== '') map[key] = Number(val);
  else map[key] = val;
 }
 return { meta: map, body: text.slice(m[0].length).trim() };
}

function executeShellBlocks(body: string, cwd: string): string {
 const parts: Array<{ text: string; isBlock?: boolean }> = [];
 let lastIndex = 0;
 let hm: RegExpExecArray | null;
 const re = new RegExp(SHELL_BLOCK_RE.source, 'g');
 while ((hm = re.exec(body))) {
  parts.push({ text: body.slice(lastIndex, hm.index) });
  parts.push({ text: `\`\`\`shell\n${runBlock(hm[1]!, cwd)}\n\`\`\``, isBlock: true });
  lastIndex = hm.index + hm[0].length;
 }
 parts.push({ text: body.slice(lastIndex) });
 return parts.map((p) => p.text).join('');
}

export function loadCommands(cwd: string): CommandDef[] {
 const seen = new Map<string, CommandDef>();
 const dirs = [path.join(cwd, '.zeprh', 'commands'), path.join(os.homedir(), '.zeprh', 'commands')];
 for (const dir of dirs) {
  try {
   const entries = fs.readdirSync(dir, { withFileTypes: true });
   for (const ent of entries) {
    if (!ent.isFile() || !ent.name.endsWith('.md')) continue;
    const file = path.join(dir, ent.name);
    let text: string;
    try {
     text = fs.readFileSync(file, 'utf8');
    } catch {
     continue;
    }
    if (text.length > MAX_BODY) text = text.slice(0, MAX_BODY);
    const { meta, body } = parseFrontmatter(text);
    const name = ent.name.replace(/\.md$/, '').toLowerCase();
    const def: CommandDef = {
     name,
     description: String(meta.description ?? name),
     model: typeof meta.model === 'string' ? meta.model : undefined,
     subtask: meta.subtask === true || meta.subtask === 'true' || meta.subtask === 1,
     body,
     source: file,
    };
    seen.set(name, def);
   }
  } catch {
  }
 }
 return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
}

interface RenderedCommand {
 prompt: string;
 model?: string;
 subtask: boolean;
}

export async function renderCommand(name: string, args: string, state: RunState): Promise<RenderedCommand> {
 const cmd = loadCommands(state.cwd).find((c) => c.name === name.toLowerCase());
 if (!cmd) {
  const names = loadCommands(state.cwd).map((c) => c.name);
  throw new ToolError(`unknown command '${name}'${names.length ? `. available: ${names.join(', ')}` : ''}`);
 }
 let body = cmd.body;
 if (args.trim()) {
  let i = 0;
  while ((i = body.indexOf('{{args}}', i)) !== -1) {
   body = body.slice(0, i) + args + body.slice(i + '{{args}}'.length);
   i += args.length;
  }
 }
 body = executeShellBlocks(body, state.cwd);
 const header = `---\n# zeprh command: ${cmd.name}\n# from ${state.resolve(cmd.source)}\n---\n`;
 return { prompt: header + body, model: cmd.model, subtask: !!cmd.subtask };
}

export function commandIndexText(): string {
 const cmds = loadCommands(process.cwd());
 if (cmds.length === 0) return '';
 const lines = cmds.map((c) => `- ${c.name}: ${c.description}`);
 const intro = 'Each command can contain !`shell` blocks that get executed and injected as context.';
 return ['# Commands', 'Custom agents defined as markdown files in .zeprh/commands/ and ~/.zeprh/commands/. Invoke via `/command <name>` or `@<name>`.', intro, '', lines.join('\n')].join('\n');
}
