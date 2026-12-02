export type RGB = [number, number, number];

export const zoom: number = (() => {
const v = process.env.ZEPRH_ZOOM ? Number(process.env.ZEPRH_ZOOM) : 0;
if (!Number.isFinite(v) || v < 0) return 0;
return Math.min(3, Math.floor(v));
})();

export function pad(text: string): string {
if (zoom === 0 || text === '') return text;
const glyphs = [...text].filter((c) => c !== ' ');
const out: string[] = [];
for (let i = 0; i < [...text].length; i++) {
const ch = text[i]!;
if (ch === ' ') out.push(' ');
else out.push(' '.repeat(zoom - 1) + ch);
}
return out.join('');
}

function detectLevel(): 0 | 1 | 2 | 3 {
  const env = process.env;
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== '') return 0;
  const force = env.FORCE_COLOR;
  if (force === '0' || force === 'false') return 0;
  if (force === '1') return 1;
  if (force === '2') return 2;
  if (force === '3') return 3;
  if (!process.stdout.isTTY) return 0;
  if (env.TERM === 'dumb') return 0;
  if (env.COLORTERM === 'truecolor' || env.COLORTERM === '24bit' || env.WT_SESSION) return 3;
  if (env.TERM_PROGRAM === 'iTerm.app' || env.TERM_PROGRAM === 'vscode' || env.TERM_PROGRAM === 'WezTerm') return 3;
  if (/256color/.test(env.TERM ?? '') || env.TERM_PROGRAM) return 2;
  return 1;
}

export const level = detectLevel();

function to256([r, g, b]: RGB): number {
  if (r === g && g === b) {
    if (r < 8) return 16;
    if (r > 248) return 231;
    return Math.round(((r - 8) / 247) * 24) + 232;
  }
  const q = (v: number) => Math.round((v / 255) * 5);
  return 16 + 36 * q(r) + 6 * q(g) + q(b);
}

function to16([r, g, b]: RGB, background: boolean): number {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  let base: number;
  if (max < 50) base = 0;
  else if (max - min < 28) base = max > 190 ? 7 : 0;
  else base = (r > 127 ? 1 : 0) | (g > 127 ? 2 : 0) | (b > 127 ? 4 : 0);
  const bright = max > 170 || (base === 0 && max >= 50);
  const code = (background ? 40 : 30) + base + (bright ? 60 : 0);
  return code;
}

function fgOpen(c: RGB): string {
  if (level === 0) return '';
  if (level === 3) return `\x1b[38;2;${c[0]};${c[1]};${c[2]}m`;
  if (level === 2) return `\x1b[38;5;${to256(c)}m`;
  return `\x1b[${to16(c, false)}m`;
}

function bgOpen(c: RGB): string {
  if (level === 0) return '';
  if (level === 3) return `\x1b[48;2;${c[0]};${c[1]};${c[2]}m`;
  if (level === 2) return `\x1b[48;5;${to256(c)}m`;
  return `\x1b[${to16(c, true)}m`;
}

export type Painter = (s: string) => string;

function painter(open: string, close: string): Painter {
  if (level === 0 || !open) return (s) => s;
  return (s) => {
    if (s === '') return s;
    const body = s.includes(close) ? s.split(close).join(close + open) : s;
    return open + body + close;
  };
}

export const palette = {
  ember: [244, 99, 45] as RGB,
  glow: [255, 196, 84] as RGB,
  clay: [190, 128, 88] as RGB,
  ash: [142, 136, 130] as RGB,
  faint: [92, 86, 82] as RGB,
  bone: [233, 225, 211] as RGB,
  moss: [140, 196, 124] as RGB,
  rust: [232, 86, 80] as RGB,
  tide: [110, 170, 200] as RGB,
  ink: [26, 22, 20] as RGB,
};

const fg = (c: RGB) => painter(fgOpen(c), '\x1b[39m');

export const c = {
  ember: fg(palette.ember),
  glow: fg(palette.glow),
  clay: fg(palette.clay),
  ash: fg(palette.ash),
  faint: fg(palette.faint),
 dim: painter(level ? '\x1b[2m' : '', '\x1b[22m'),
  bone: fg(palette.bone),
  moss: fg(palette.moss),
  rust: fg(palette.rust),
  tide: fg(palette.tide),
  bold: painter(level ? '\x1b[1m' : '', '\x1b[22m'),
  italic: painter(level ? '\x1b[3m' : '', '\x1b[23m'),
  underline: painter(level ? '\x1b[4m' : '', '\x1b[24m'),
  strike: painter(level ? '\x1b[9m' : '', '\x1b[29m'),
};

export function chip(text: string, bg: RGB, color: RGB = palette.ink): string {
  if (level === 0) return `[${text}]`;
  if (level === 1) return `\x1b[7m${fgOpen(bg)}${text}\x1b[0m`;
  return `${bgOpen(bg)}${fgOpen(color)}${text}\x1b[39m\x1b[49m`;
}

export function tint(text: string, bg: RGB, color: RGB): string {
  if (level < 2) return fg(color)(text);
  return `${bgOpen(bg)}${fgOpen(color)}${text}\x1b[39m\x1b[49m`;
}

export function mix(a: RGB, b: RGB, t: number): RGB {
  const k = Math.max(0, Math.min(1, t));
  return [
    Math.round(a[0] + (b[0] - a[0]) * k),
    Math.round(a[1] + (b[1] - a[1]) * k),
    Math.round(a[2] + (b[2] - a[2]) * k),
  ];
}

export function color(rgb: RGB): Painter {
  return fg(rgb);
}

export function gradient(text: string, from: RGB, to: RGB): string {
  if (level < 2) return fg(to)(text);
  const chars = [...text];
  const last = Math.max(1, chars.length - 1);
  return chars
    .map((ch, i) => (ch === ' ' ? ch : fgOpen(mix(from, to, i / last)) + ch))
    .join('') + '\x1b[39m';
}

export const toolTone: Record<string, RGB> = {
  read: palette.tide,
  edit: palette.glow,
  exec: palette.ember,
  net: palette.moss,
  meta: palette.clay,
  mcp: palette.clay,
};

export const modeTone: Record<string, RGB> = {
  ask: palette.ash,
  edit: palette.glow,
  plan: palette.tide,
  auto: palette.rust,
};
