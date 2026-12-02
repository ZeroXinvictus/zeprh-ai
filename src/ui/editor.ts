import { c, chip, modeTone, pad, palette, type RGB } from './theme.js';
import { input, type Key } from './keys.js';
import { Region } from './region.js';
import { screen } from './screen.js';
import { cpWidth, truncateAnsi, visibleWidth } from '../util.js';

export interface CommandInfo {
  name: string;
  hint: string;
}

export interface PromptOptions {
  mask?: boolean;
  initial?: string;
  placeholder?: string;
  glyph?: string;
  history?: string[];
  commands?: CommandInfo[];
  rule?: () => { left: string; right: string; tone: RGB };
  footer?: () => string;
  onBacktab?: () => void;
  allowEmpty?: boolean;
}

const LEAD = 3;

function isWordChar(ch: string): boolean {
  return /[\p{L}\p{N}_]/u.test(ch);
}

export class Editor {
  private region = new Region();

  readLine(o: PromptOptions = {}): Promise<string | null> {
    return new Promise((resolve) => {
      let chars: string[] = [...(o.initial ?? '')];
      if (input.typeahead) {
        chars.push(...input.typeahead);
        input.typeahead = '';
      }
      let cur = chars.length;
      let histIdx = -1;
      let draft = '';
      let menuSel = 0;
      let hint = '';
      let hintTimer: NodeJS.Timeout | null = null;
      let exitArmed = false;
      const history = o.history ?? [];
      const glyph = o.glyph ?? '›';

      const matches = (): CommandInfo[] => {
        if (!o.commands || chars[0] !== '/' || chars.includes(' ') || chars.includes('\n')) return [];
        const q = chars.slice(1).join('').toLowerCase();
        return o.commands.filter((cmd) => cmd.name.startsWith(q)).slice(0, 7);
      };

      const lineStart = (from: number): number => {
        let i = from;
        while (i > 0 && chars[i - 1] !== '\n') i--;
        return i;
      };

      const lineEnd = (from: number): number => {
        let i = from;
        while (i < chars.length && chars[i] !== '\n') i++;
        return i;
      };

      const draw = (): void => {
        const cols = screen.cols;
        const avail = cols - LEAD - 1;
        const shown = o.mask ? chars.map((ch) => (ch === '\n' ? ch : '•')) : chars;
        const rows: string[] = [''];
        let row = 0;
        let col = 0;
        let cRow = 0;
        let cCol = 0;
        for (let i = 0; i <= shown.length; i++) {
          if (i === cur) {
            cRow = row;
            cCol = col;
          }
          if (i === shown.length) break;
          const ch = shown[i]!;
          if (ch === '\n') {
            rows.push('');
            row++;
            col = 0;
            continue;
          }
          const w = cpWidth(ch.codePointAt(0)!);
          if (col + w > avail) {
            rows.push('');
            row++;
            col = 0;
          }
          rows[row] += ch;
          col += w;
        }
        const lines: string[] = [];
        let top = 0;
        if (o.rule) {
          const r = o.rule();
          const left = ` ${c.faint('──')} ${r.left} `;
          const right = ` ${r.right} ${c.faint('──')}`;
          const fill = Math.max(2, Math.min(cols - 2, 100) - visibleWidth(left) - visibleWidth(right));
          lines.push(left + c.faint('─'.repeat(fill)) + right);
          top = 1;
        }
        rows.forEach((r, i) => {
          const lead = i === 0 ? ` ${c.ember(c.bold(glyph))} ` : '   ';
          if (i === 0 && chars.length === 0 && o.placeholder) lines.push(lead + c.faint(o.placeholder));
          else lines.push(lead + c.bone(r));
        });
        const m = matches();
        if (m.length) {
          menuSel = Math.min(menuSel, m.length - 1);
          const nameW = Math.max(...m.map((x) => x.name.length)) + 2;
          m.forEach((cmd, i) => {
            const sel = i === menuSel;
            const name = ('/' + cmd.name).padEnd(nameW + 1);
            lines.push(sel ? `   ${c.ember('▸')} ${c.bold(c.bone(name))}${c.ash(cmd.hint)}` : `     ${c.ash(name)}${c.faint(cmd.hint)}`);
          });
        }
        if (hint) lines.push(' ' + c.glow(hint));
        else if (o.footer) lines.push(truncateAnsi(' ' + o.footer(), cols - 1));
        this.region.draw(lines, { row: top + cRow, col: LEAD + cCol });
      };

      const flashHint = (text: string): void => {
        hint = text;
        if (hintTimer) clearTimeout(hintTimer);
        hintTimer = setTimeout(() => {
          hint = '';
          exitArmed = false;
          draw();
        }, 2000);
        draw();
      };

      const finish = (value: string | null): void => {
        if (hintTimer) clearTimeout(hintTimer);
        input.setHandler(null);
        process.stdout.off('resize', draw);
        this.region.clear();
        resolve(value);
      };

      const insert = (text: string): void => {
        const add = [...text.replace(/\r\n?/g, '\n').replace(/\t/g, '  ')];
        chars.splice(cur, 0, ...add);
        cur += add.length;
        menuSel = 0;
      };

      const setBuffer = (text: string): void => {
        chars = [...text];
        cur = chars.length;
        menuSel = 0;
      };

      const submit = (): void => {
        const text = chars.join('').replace(/\s+$/, '');
        if (!text && !o.allowEmpty) return;
        finish(text);
      };

      const onKey = (k: Key): void => {
        if (k.name !== 'c' || !k.ctrl) exitArmed = false;
        if (k.name === 'paste') {
          insert(k.paste ?? '');
          draw();
          return;
        }
        const m = matches();
        if (k.ctrl && k.name.length === 1) {
          switch (k.name) {
            case 'c':
              if (chars.length) {
                chars = [];
                cur = 0;
              } else if (exitArmed) {
                finish(null);
                return;
              } else {
                exitArmed = true;
                flashHint('press ctrl-c again to exit');
                return;
              }
              break;
            case 'd':
              if (chars.length === 0) {
                finish(null);
                return;
              }
              chars.splice(cur, 1);
              break;
            case 'a':
              cur = lineStart(cur);
              break;
            case 'e':
              cur = lineEnd(cur);
              break;
            case 'b':
              cur = Math.max(0, cur - 1);
              break;
            case 'f':
              cur = Math.min(chars.length, cur + 1);
              break;
            case 'u': {
              const s = lineStart(cur);
              chars.splice(s, cur - s);
              cur = s;
              break;
            }
            case 'k':
              chars.splice(cur, lineEnd(cur) - cur);
              break;
            case 'w': {
              let i = cur;
              while (i > 0 && !isWordChar(chars[i - 1]!)) i--;
              while (i > 0 && isWordChar(chars[i - 1]!)) i--;
              chars.splice(i, cur - i);
              cur = i;
              break;
            }
            case 'j':
              insert('\n');
              break;
            case 'l':
              screen.raw('\x1b[2J\x1b[H');
              this.region.reset();
              break;
            default:
              return;
          }
          draw();
          return;
        }
        switch (k.name) {
          case 'enter': {
            if (k.alt || k.shift) {
              insert('\n');
              break;
            }
            if (chars[chars.length - 1] === '\\') {
              chars.pop();
              cur = chars.length;
              insert('\n');
              break;
            }
            if (m.length) {
              const picked = m[menuSel]!;
              const typed = chars.slice(1).join('');
              if (typed !== picked.name) setBuffer('/' + picked.name);
            }
            submit();
            return;
          }
          case 'tab':
            if (m.length) setBuffer('/' + m[menuSel]!.name + ' ');
            break;
          case 'backtab':
            o.onBacktab?.();
            break;
          case 'escape':
            if (chars.length) {
              chars = [];
              cur = 0;
            }
            break;
          case 'backspace':
            if (k.alt) {
              let i = cur;
              while (i > 0 && !isWordChar(chars[i - 1]!)) i--;
              while (i > 0 && isWordChar(chars[i - 1]!)) i--;
              chars.splice(i, cur - i);
              cur = i;
            } else if (cur > 0) {
              chars.splice(cur - 1, 1);
              cur--;
            }
            menuSel = 0;
            break;
          case 'delete':
            if (cur < chars.length) chars.splice(cur, 1);
            break;
          case 'left':
            if (k.alt || k.ctrl) {
              while (cur > 0 && !isWordChar(chars[cur - 1]!)) cur--;
              while (cur > 0 && isWordChar(chars[cur - 1]!)) cur--;
            } else cur = Math.max(0, cur - 1);
            break;
          case 'right':
            if (k.alt || k.ctrl) {
              while (cur < chars.length && !isWordChar(chars[cur]!)) cur++;
              while (cur < chars.length && isWordChar(chars[cur]!)) cur++;
            } else cur = Math.min(chars.length, cur + 1);
            break;
          case 'home':
            cur = lineStart(cur);
            break;
          case 'end':
            cur = lineEnd(cur);
            break;
          case 'up': {
            if (m.length) {
              menuSel = (menuSel + m.length - 1) % m.length;
              break;
            }
            const s = lineStart(cur);
            if (s > 0) {
              const col = cur - s;
              const ps = lineStart(s - 1);
              cur = Math.min(ps + col, s - 1);
              break;
            }
            if (history.length === 0) break;
            if (histIdx === -1) draft = chars.join('');
            histIdx = Math.min(history.length - 1, histIdx + 1);
            setBuffer(history[history.length - 1 - histIdx]!);
            break;
          }
          case 'down': {
            if (m.length) {
              menuSel = (menuSel + 1) % m.length;
              break;
            }
            const e = lineEnd(cur);
            if (e < chars.length) {
              const col = cur - lineStart(cur);
              const ns = e + 1;
              cur = Math.min(ns + col, lineEnd(ns));
              break;
            }
            if (histIdx === -1) break;
            histIdx--;
            setBuffer(histIdx === -1 ? draft : history[history.length - 1 - histIdx]!);
            break;
          }
          case 'char':
            if (k.alt) return;
            insert(k.ch ?? '');
            break;
          default:
            return;
        }
        draw();
      };

      input.setHandler(onKey);
      process.stdout.on('resize', draw);
      draw();
    });
  }
}

export interface ChooseOption<T extends string> {
  value: T;
  label: string;
  hint?: string;
  key?: string;
  tone?: RGB;
}

export interface ChooseSpec<T extends string> {
  title: string;
  tone?: RGB;
  detail?: string[];
  options: ChooseOption<T>[];
  initial?: number;
  layout: 'row' | 'column';
  escape?: T;
}

export function choose<T extends string>(spec: ChooseSpec<T>): Promise<T> {
  return new Promise((resolve) => {
    const region = new Region();
    let sel = Math.max(0, Math.min(spec.initial ?? 0, spec.options.length - 1));
    const tone = spec.tone ?? palette.ember;

    const draw = (): void => {
      const cols = screen.cols;
      const lines: string[] = [];
      const head = ` ${c.faint('╭─')} ${chip(` ${spec.title} `, tone)} `;
      lines.push(head + c.faint('─'.repeat(Math.max(2, Math.min(cols - 2, 100) - visibleWidth(head)))));
      for (const d of spec.detail ?? []) lines.push(truncateAnsi(` ${c.faint('│')} ${d}`, cols - 1));
      if (spec.layout === 'row') {
        const parts = spec.options.map((o, i) => {
          const keyTag = o.key ? `${o.key} ` : '';
          const body = ` ${keyTag}${o.label} `;
          return i === sel ? chip(body, o.tone ?? tone) : c.ash(body);
        });
        lines.push(` ${c.faint('│')}`);
        lines.push(` ${c.faint('╰─')} ${parts.join(' ')}  ${c.faint('← →  enter')}`);
      } else {
        const labelW = Math.max(...spec.options.map((o) => visibleWidth(o.label)));
        spec.options.forEach((o, i) => {
          const on = i === sel;
          const mark = on ? c.ember('▸') : ' ';
          const padded = o.hint ? o.label.padEnd(labelW) : o.label;
          const label = on ? c.bold(c.bone(padded)) : c.ash(padded);
          lines.push(truncateAnsi(` ${c.faint('│')} ${mark} ${label}${o.hint ? '  ' + c.faint(o.hint) : ''}`, cols - 1));
        });
        lines.push(` ${c.faint('╰─')} ${c.faint('↑ ↓  enter')}`);
      }
      region.draw(lines);
    };

    const done = (value: T): void => {
      input.setHandler(null);
      process.stdout.off('resize', draw);
      region.clear();
      resolve(value);
    };

    const step = (d: number): void => {
      sel = (sel + d + spec.options.length) % spec.options.length;
      draw();
    };

    input.setHandler((k) => {
      if (k.name === 'enter') return done(spec.options[sel]!.value);
      if (k.name === 'escape' || (k.ctrl && k.name === 'c')) {
        if (spec.escape !== undefined) return done(spec.escape);
        return;
      }
      if (k.name === 'left' || k.name === 'up' || k.name === 'backtab' || (k.name === 'char' && k.ch === 'k')) {
        if (spec.layout === 'column' && k.name === 'left') return;
        return step(-1);
      }
      if (k.name === 'right' || k.name === 'down' || k.name === 'tab' || (k.name === 'char' && k.ch === 'j' && spec.layout === 'column')) {
        if (spec.layout === 'column' && k.name === 'right') return;
        return step(1);
      }
      if (k.name === 'char' && k.ch) {
        const idx = spec.options.findIndex((o) => o.key === k.ch!.toLowerCase());
        if (idx >= 0) done(spec.options[idx]!.value);
      }
    });
    process.stdout.on('resize', draw);
    draw();
  });
}

export const editor = new Editor();

export const modeChip = (mode: string): string => chip(` ${mode} `, modeTone[mode] ?? palette.ash);
