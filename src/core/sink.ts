import type { Todo, ToolUseBlock, Usage } from '../types.js';
import type { AccessKind } from '../tools/types.js';

export interface ToolEvent {
  call: ToolUseBlock;
  label: string;
  kind: AccessKind;
  detail: string;
  summary?: string;
  meta?: string;
  body?: string[];
  isError?: boolean;
  ms: number;
}

export interface ConfirmRequest {
  label: string;
  kind: AccessKind;
  detail: string;
  subject: string;
  outside?: boolean;
  preview: string[] | null;
  agent?: string;
}

export type Verdict = 'once' | 'always' | 'deny';

export interface Sink {
  readonly depth: number;
  status(label: string | null): void;
  text(delta: string): void;
  textEnd(): void;
  tool(ev: ToolEvent): void;
 usage(u: Usage): void;
  notice(message: string, tone?: 'info' | 'warn' | 'error'): void;
  confirm(req: ConfirmRequest): Promise<Verdict>;
  ask(question: string, options?: string[]): Promise<string>;
  todos(list: Todo[]): void;
  child(label: string): Sink;
}
