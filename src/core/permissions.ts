import path from 'node:path';
import type { Mode } from '../types.js';
import type { Access, Tool } from '../tools/types.js';
import { commandPrefixes, isSafeCommand, splitCommand } from '../tools/shellsafe.js';
import { wildcard } from '../util.js';

export interface Decision {
  action: 'allow' | 'ask' | 'deny';
  reason?: string;
}

export const MODES: Mode[] = ['ask', 'edit', 'plan', 'auto'];

function kindOf(tool: Tool, access: Access): string {
  if (tool.name.startsWith('mcp__')) return 'mcp';
  return access.kind === 'exec' ? 'bash' : access.kind;
}

function split(rule: string): [string, string] | null {
  const idx = rule.indexOf(':');
  return idx < 0 ? null : [rule.slice(0, idx), rule.slice(idx + 1)];
}

export class Permissions {
  private granted: string[] = [];

  constructor(
    public mode: Mode,
    private allow: string[],
    private deny: string[],
    public interactive: boolean,
  ) {}

  cycle(): Mode {
    this.mode = MODES[(MODES.indexOf(this.mode) + 1) % MODES.length]!;
    return this.mode;
  }

  private matches(rules: string[], tool: Tool, access: Access, requireAll: boolean): boolean {
    const kind = kindOf(tool, access);
    const subject = kind === 'mcp' ? tool.name : access.subject;
    const relevant = rules.map(split).filter((r): r is [string, string] => r !== null && r[0] === kind);
    if (relevant.length === 0) return false;
    if (kind !== 'bash') return relevant.some(([, pattern]) => wildcard(pattern, subject));
    const segments = splitCommand(subject);
    const test = (segment: string) => relevant.some(([, pattern]) => wildcard(pattern, segment));
    if (!requireAll) return wildcard(relevant[0]![1], subject) || segments.some(test);
    return segments.length > 0 && segments.every((s) => test(s) || isSafeCommand(s));
  }

  decide(tool: Tool, access: Access): Decision {
    if (this.matches(this.deny, tool, access, false)) return { action: 'deny', reason: 'blocked by a deny rule in the user configuration' };
    if (access.kind === 'read' || access.kind === 'meta') return { action: 'allow' };
    if (this.mode === 'plan') {
      const mutating = access.kind === 'edit' || access.kind === 'mcp' || (access.kind === 'exec' && !access.safe);
      if (mutating) return { action: 'deny', reason: 'plan mode is read-only. Investigate with read-only tools and present a plan instead of making changes' };
    }
    if (this.mode === 'auto') return { action: 'allow' };
    if (this.matches([...this.allow, ...this.granted], tool, access, true)) return { action: 'allow' };
    if (access.kind === 'edit' && this.mode === 'edit' && !access.outside) return { action: 'allow' };
    if (access.kind === 'exec' && access.safe) return { action: 'allow' };
    if (!this.interactive) return { action: 'deny', reason: 'this action needs the user to approve it, and no one is available. Run zeprh with --yolo or add an allow rule to the config' };
    return { action: 'ask' };
  }

  remember(tool: Tool, access: Access, cwd: string): void {
    const kind = kindOf(tool, access);
    if (kind === 'bash') for (const prefix of commandPrefixes(access.subject)) this.granted.push(`bash:${prefix}*`);
    else if (kind === 'edit') this.granted.push(`edit:${access.outside ? path.dirname(access.subject) : cwd}/*`);
    else if (kind === 'mcp') this.granted.push(`mcp:${tool.name}`);
    else this.granted.push(`${kind}:${access.subject}`);
  }
}
