import fs from 'node:fs/promises';
import path from 'node:path';
import type { RunState } from './state.js';
import { relPath } from '../util.js';
import { loadCommands } from './markdown-commands.js';

export interface Expanded {
 text: string;
 attached: string[];
}

function isCommand(name: string, cwd: string): boolean {
 const cmd = loadCommands(cwd).find((c) => c.name === name.toLowerCase());
 return !!cmd;
}

export async function expandMentions(text: string, state: RunState): Promise<Expanded> {
 const seen = new Set<string>();
 const blocks: string[] = [];
 const attached: string[] = [];
 const re = /(^|\s)@([\w./~+@-]+[\w/])/g;
 let m: RegExpExecArray | null;
 while ((m = re.exec(text))) {
  const raw = m[2]!;
  const name = path.basename(raw).toLowerCase();
  if (isCommand(name, state.cwd)) continue;
  const abs = state.resolve(raw);
  if (seen.has(abs)) continue;
  seen.add(abs);
  try {
   const stat = await fs.stat(abs);
   const rel = relPath(state.cwd, abs);
   if (stat.isDirectory()) {
    const names = (await fs.readdir(abs, { withFileTypes: true })).slice(0, 200).map((e) => e.name + (e.isDirectory() ? '/' : ''));
    blocks.push(`<directory path="${rel}">\n${names.join('\n')}\n</directory>`);
    attached.push(rel + '/');
   } else if (stat.size <= 200_000) {
    const buf = await fs.readFile(abs);
    if (buf.subarray(0, 4000).includes(0)) continue;
    state.readFiles.set(abs, stat.mtimeMs);
    blocks.push(`<file path="${rel}">\n${buf.toString('utf8')}\n</file>`);
    attached.push(rel);
   }
  } catch {
   continue;
  }
 }
 const cmdNames = loadCommands(state.cwd).map((c) => c.name);
 let result = text;
 for (const cn of cmdNames) {
  result = result.replace(new RegExp(`(^|\\s)@${cn}(\\s|$)`, 'g'), `$1/run command ${cn}$2`);
 }
 if (blocks.length === 0) return { text: result, attached };
 return { text: `${result}\n\n${blocks.join('\n\n')}`, attached };
}
