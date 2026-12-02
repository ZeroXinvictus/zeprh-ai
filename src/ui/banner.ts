import { c, palette } from './theme.js';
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
 const head = c.bold('zeprh') + c.ash(` v${info.version}`) + `  ` + c.faint(`${info.model} · ${info.provider}` + (info.branch ? ` · ${info.branch}` : ''));
 lines.push(head);
 const meta = [`mode ${info.mode}`, info.resumed ? `resumed ${info.session}` : `session ${info.session}`];
 if (info.mcp) meta.push(info.mcp);
 lines.push(c.faint(`${homeRel(info.cwd)}  ·  ${meta.join(' · ')}`));
 lines.push(c.faint('type a task · / commands · shift+tab mode · esc interrupt'));
 lines.push('');
 return lines;
}
