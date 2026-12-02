import { c, color, gradient, mix, palette, pad, zoom } from './theme.js';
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
}

const ART = [' ▄▄▄▄▄▄ ', ' ▟████████▙ ', ' ██▀▀▀▀▀▀██ ', ' ██ FF ██ ', ' ▀▀▀▀▀▀▀▀▀▀ '];

export function banner(info: BannerInfo): string[] {
  const rows = ART.map((row, i) => {
    const tone = color(mix(palette.clay, palette.ember, i / 4));
    if (row.includes('FF')) {
      const [a, b] = row.split('FF');
      return tone(pad(a!)) + c.bold(color(palette.glow)(pad('▟▙'))) + tone(pad(b!));
    }
    return tone(pad(row));
  });
  const text = [
    '',
    gradient('z e p r h', palette.glow, palette.ember) + c.ash(` v${info.version}`),
    c.ash('agent for the terminal'),
    `${c.bone(info.model)} ${c.faint('on')} ${c.bone(info.provider)}`,
    c.ash(homeRel(info.cwd)),
  ];
  const lines = rows.map((r, i) => ` ${r} ${text[i] ?? ''}`);
  if (zoom > 0) lines.push('');
  const meta = [`mode ${info.mode}`, info.resumed ? `resumed ${info.session}` : `session ${info.session}`];
  if (info.mcp) meta.push(info.mcp);
  lines.push('');
  lines.push(' ' + c.faint(meta.join(' · ')));
  lines.push(' ' + c.faint('type a task · / for commands · shift+tab changes mode · esc interrupts'));
  return lines;
}
