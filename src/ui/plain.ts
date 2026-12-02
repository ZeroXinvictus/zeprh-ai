import type { ConfirmRequest, Sink, ToolEvent, Verdict } from '../core/sink.js';
import type { Todo, Usage } from '../types.js';

export interface PlainOptions {
  stream: boolean;
  verbose: boolean;
}

export class PlainSink implements Sink {
  text_ = '';
  private lastNewline = true;

  constructor(
    private opts: PlainOptions,
    readonly depth = 0,
    private root?: PlainSink,
  ) {}

  status(): void {
    return;
  }

  text(delta: string): void {
    if (this.depth > 0) return;
    this.text_ += delta;
    if (this.opts.stream) {
      process.stdout.write(delta);
      this.lastNewline = delta.endsWith('\n');
    }
  }

  textEnd(): void {
    if (this.depth > 0) return;
    if (this.opts.stream && !this.lastNewline) {
      process.stdout.write('\n');
      this.lastNewline = true;
    }
    this.text_ += '\n';
  }

  tool(ev: ToolEvent): void {
    if (!this.opts.verbose) return;
    const pad = '  '.repeat(this.depth);
    process.stderr.write(`${pad}[${ev.label}] ${ev.detail}${ev.summary ? ` -> ${ev.summary}` : ''}\n`);
  }

 usage(_u: Usage): void {
 return;
 }

  notice(message: string, level: 'info' | 'warn' | 'error' = 'info'): void {
    if (level === 'info' && !this.opts.verbose) return;
    process.stderr.write(`${level}: ${message}\n`);
  }

  async confirm(_req: ConfirmRequest): Promise<Verdict> {
    return 'deny';
  }

  async ask(): Promise<string> {
    return '';
  }

  todos(_list: Todo[]): void {
    return;
  }

  child(_label: string): Sink {
    return new PlainSink(this.opts, this.depth + 1, this.root ?? this);
  }
}
