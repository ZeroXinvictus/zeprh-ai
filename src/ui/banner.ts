import { c } from './theme.js';
import { modeChip } from './editor.js';
import { homeRel } from '../util.js';

export interface BannerInfo {
  version: string;
  provider: string;
  model: string;
  cwd: string;
  mode: string;
  session: string;
  resumed: boolean;
  mcp: string;
  branch: string;
}

export function banner(info: BannerInfo): string[] {
  const lines: string[] = [];
  lines.push(c.ember(c.bold('zeprh')) + c.dim(` v${info.version}`));
  lines.push(c.faint(info.provider) + c.dim(' ') + c.bone(info.model) + (info.branch ? c.dim(`  ${info.branch}`) : ''));
  lines.push('');
  lines.push(
    modeChip(info.mode) +
      c.dim(' ') +
      c.faint(homeRel(info.cwd)) +
      c.dim(info.resumed ? ` · resumed ${info.session}` : ` · ${info.session}`),
  );
  if (info.mcp) lines.push(c.dim('mcp  ' + info.mcp));
  lines.push('');
  lines.push(c.dim('type a task  ·  / for commands  ·  shift+tab mode  ·  esc interrupt'));
  lines.push('');
  return lines;
}
