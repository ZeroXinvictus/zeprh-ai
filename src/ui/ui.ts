import type { ConfirmRequest, Sink, ToolEvent, Verdict } from '../core/sink.js';
import type { Todo, Usage } from '../types.js';
import { fmtDuration, fmtTokens, truncateAnsi, visibleWidth, wrapAnsi } from '../util.js';
import { choose, editor } from './editor.js';
import { input, type KeyHandler } from './keys.js';
import { MarkdownStream } from './markdown.js';
import { screen } from './screen.js';
import { c, color, palette, pad, toolTone, type RGB } from './theme.js';

const GUTTER = '   ';

function tone(kind: string): RGB {
  return toolTone[kind] ?? palette.clay;
}

export class UI implements Sink {
  readonly depth = 0;
  keyHandler: KeyHandler | null = null;
  private md: MarkdownStream | null = null;
  private chars = 0;
  private queue: Promise<unknown> = Promise.resolve();

  beginRun(): void {
    this.chars = 0;
    screen.spinner.extra = () => (this.chars > 40 ? `  ~${fmtTokens(this.chars / 3.8)} tokens` : '');
  }

  status(label: string | null): void {
    if (!screen.tty) return;
    if (label === null) {
      screen.spinner.stop();
      return;
    }
    if (screen.spinner.running) screen.spinner.label = label;
    else screen.spinner.start(label);
  }

  text(delta: string): void {
    if (!this.md) {
      screen.line();
      this.md = new MarkdownStream((row) => screen.line(row), { first: ` ${c.ember('◆')} `, rest: GUTTER, width: 3 }, () => screen.cols);
    }
    this.chars += delta.length;
    this.md.push(delta);
  }

  textEnd(): void {
    this.md?.end();
    this.md = null;
  }

  tool(ev: ToolEvent): void {
    if (ev.label === 'plan' && !ev.isError) return;
    const col = tone(ev.kind);
    const width = Math.min(screen.cols - 1, 104);
    const glyph = ev.isError ? c.rust(pad('\u25B8')) : color(col)(pad('\u25B8'));
    const label = c.bold(color(col)(ev.label.padEnd(6)));
    let right = '';
    if (ev.summary) right += ev.isError ? c.rust(ev.summary) : c.ash(ev.summary);
    const dur = ev.ms >= 1000 ? ' ' + fmtDuration(ev.ms) : ev.ms >= 100 ? ' ' + (Math.round(ev.ms / 100) / 10) + 's' : '';
    if (dur) right += c.faint(dur);
    const head = `${GUTTER}${glyph} ${label} `;
    const room = width - visibleWidth(head) - visibleWidth(right) - 2;
    const detail = truncateAnsi(c.bone(ev.detail), Math.max(10, room));
    const gap = Math.max(2, width - visibleWidth(head) - visibleWidth(detail) - visibleWidth(right));
    screen.line(head + detail + (right ? ' '.repeat(gap) + right : ''));
    if (ev.meta) screen.line(`${GUTTER}${c.faint('     ')} ${c.faint(ev.meta)}`);
    if (ev.body && ev.body.length) {
      const raw = ev.kind === 'exec';
      for (const line of ev.body) {
        if (raw) screen.line(`${GUTTER} ${c.faint('\u2502')} ${truncateAnsi(c.ash(line.replace(/\t/g, ' ')), Math.max(20, width - 8))}`);
        else screen.line(`${GUTTER} ${line}`);
      }
    }
  }

 usage(u: Usage): void {
 if (!screen.tty) return;
 const parts = [`in ${fmtTokens(u.input)}`, `out ${fmtTokens(u.output)}`];
 screen.line(`${GUTTER}${c.faint(pad('\u25CB'))} ${c.faint(parts.join(' \u00b7 '))}`);
 }

  notice(message: string, level: 'info' | 'warn' | 'error' = 'info'): void {
    const mark = level === 'error' ? c.rust('×') : level === 'warn' ? c.glow('~') : c.ash('·');
    const paint = level === 'error' ? c.rust : level === 'warn' ? c.glow : c.ash;
    const rows = wrapAnsi(paint(message), Math.min(screen.cols, 110) - 6);
    rows.forEach((row, i) => screen.line(`${GUTTER}${i === 0 ? mark : ' '} ${row}`));
  }

  todos(list: Todo[]): void {
    const done = list.filter((t) => t.status === 'completed').length;
    screen.line(`${GUTTER}${c.clay('▸')} ${c.bold(c.clay('plan'.padEnd(6)))} ${c.ash(`${done}/${list.length} done`)}`);
    for (const t of list) {
      const text = truncateAnsi(t.content, Math.min(screen.cols, 100) - 12);
      if (t.status === 'completed') screen.line(`${GUTTER}    ${c.moss('●')} ${c.faint(c.strike(text))}`);
      else if (t.status === 'in_progress') screen.line(`${GUTTER}    ${c.glow('◐')} ${c.bold(c.bone(text))}`);
      else screen.line(`${GUTTER}    ${c.ash('○')} ${c.ash(text)}`);
    }
  }

  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => undefined);
    return run;
  }

  confirm(req: ConfirmRequest): Promise<Verdict> {
    return this.exclusive(async () => {
      screen.spinner.stop();
      const cols = Math.min(screen.cols, 104);
      const detail: string[] = [];
      let title: string;
      if (req.kind === 'exec') {
        title = 'run command';
        for (const row of req.subject.split('\n').slice(0, 8)) {
          for (const piece of wrapAnsi(c.bone(row), cols - 8)) detail.push(piece);
        }
      } else if (req.kind === 'edit') {
        title = 'edit file';
        detail.push(c.bone(req.detail) + (req.outside ? c.glow('  outside the project') : ''));
        if (req.preview) detail.push(...req.preview);
      } else if (req.kind === 'net') {
        title = 'network';
        detail.push(c.bone(req.detail));
      } else {
        title = req.label;
        detail.push(c.bone(truncateAnsi(req.detail, cols - 8)));
      }
      const prefix = req.agent ? `${req.agent} · ` : '';
      const verdict = await choose<Verdict>({
        title: prefix + title,
        tone: tone(req.kind),
        detail,
        layout: 'row',
        escape: 'deny',
        options: [
          { value: 'once', label: 'allow', key: 'y' },
          { value: 'always', label: 'always', key: 'a' },
          { value: 'deny', label: 'deny', key: 'n', tone: palette.rust },
        ],
      });
      input.setHandler(this.keyHandler);
      return verdict;
    });
  }

  ask(question: string, options?: string[]): Promise<string> {
    return this.exclusive(async () => {
      screen.spinner.stop();
      screen.line();
      for (const row of wrapAnsi(c.bold(c.bone(question)), Math.min(screen.cols, 104) - 6)) screen.line(`${GUTTER}${c.glow('?')} ${row}`);
      let answer = '';
      if (options && options.length) {
        const own = '\u0000own';
        const picked = await choose<string>({
          title: 'choose',
          tone: palette.glow,
          layout: 'column',
          options: [...options.map((o) => ({ value: o, label: o })), { value: own, label: 'something else', hint: 'type your own answer' }],
        });
        answer = picked === own ? ((await editor.readLine({ glyph: '›', placeholder: 'your answer' })) ?? '') : picked;
      } else {
        answer = (await editor.readLine({ glyph: '›', placeholder: 'your answer' })) ?? '';
      }
      input.setHandler(this.keyHandler);
      if (answer) screen.line(`${GUTTER}${c.faint('›')} ${c.bone(answer)}`);
      return answer;
    });
  }

  child(label: string): Sink {
    return new ChildSink(this, label, 1);
  }

  user(text: string): void {
    screen.line();
    const rows = text.split('\n').flatMap((line) => wrapAnsi(c.bone(line), Math.min(screen.cols, 110) - 4));
    rows.forEach((row, i) => screen.line(` ${i === 0 ? c.ember('›') : ' '} ${row}`));
  }

  footer(ms: number, calls: number, ctx: string): void {
    const parts = [fmtDuration(ms)];
    if (calls > 0) parts.push(`${calls} tool ${calls === 1 ? 'call' : 'calls'}`);
    if (ctx) parts.push(ctx);
    screen.line();
    screen.line(`${GUTTER}${c.faint('◇ ' + parts.join('  ·  '))}`);
  }

  lines(rows: string[]): void {
    for (const row of rows) screen.line(row);
  }
}

class ChildSink implements Sink {
  private count = 0;

  constructor(
    private root: UI,
    private label: string,
    readonly depth: number,
  ) {}

  status(label: string | null): void {
    if (label === null) return;
    this.root.status(`agent ${this.label}: ${label}`);
  }
  text(): void {
    return;
  }
  textEnd(): void {
    return;
  }
  tool(ev: ToolEvent): void {
    this.count++;
    this.root.status(`agent ${this.label}: ${ev.label} ${ev.detail}`.slice(0, 90));
  }
 usage(): void {
 return;
 }

  notice(message: string, level?: 'info' | 'warn' | 'error'): void {
    this.root.notice(`${this.label}: ${message}`, level);
  }
  confirm(req: ConfirmRequest): Promise<Verdict> {
    return this.root.confirm({ ...req, agent: this.label });
  }
  ask(question: string, options?: string[]): Promise<string> {
    return this.root.ask(question, options);
  }
  todos(): void {
    return;
  }
  child(label: string): Sink {
    return new ChildSink(this.root, `${this.label}/${label}`, this.depth + 1);
  }
}

export function meter(used: number, total: number, cells = 8): string {
  const pct = total > 0 ? Math.min(1, used / total) : 0;
  const filled = Math.round(pct * cells);
  const hot = pct > 0.85 ? palette.rust : pct > 0.6 ? palette.glow : palette.ember;
  return color(hot)('▰'.repeat(filled)) + c.faint('▱'.repeat(cells - filled)) + c.ash(` ${Math.round(pct * 100)}%`);
}
