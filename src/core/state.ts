import path from 'node:path';
import { expandHome } from '../util.js';
import type { Todo } from '../types.js';

export interface Job {
  id: number;
  pid: number;
  command: string;
  log: string;
  startedAt: number;
  exited: boolean;
  code: number | null;
}

export interface PlanStep {
id: string;
title: string;
status: string;
detail?: string;
}

export interface Plan {
title?: string;
steps: PlanStep[];
}

export class RunState {
  readFiles = new Map<string, number>();
  todos: Todo[] = [];
  jobs = new Map<number, Job>();
  undoStack: Array<Map<string, string | null>> = [];
plan: Plan | null = null;
  private turn: Map<string, string | null> | null = null;
  private jobCounter = 1;

  constructor(public cwd: string) {}

  resolve(p: string): string {
    return path.resolve(this.cwd, expandHome(p));
  }

  inside(abs: string): boolean {
    const rel = path.relative(this.cwd, abs);
    return !rel.startsWith('..') && !path.isAbsolute(rel);
  }

  beginTurn(): void {
    this.turn = new Map();
  }

  endTurn(): void {
    if (this.turn && this.turn.size > 0) this.undoStack.push(this.turn);
    this.turn = null;
  }

  undoLevels(): number {
    return this.undoStack.length;
  }

  undo(n: number): Map<string, string | null>[] {
    const count = Math.min(n, this.undoStack.length);
    const popped = this.undoStack.splice(this.undoStack.length - count, count).reverse();
    return popped;
  }

  snapshot(abs: string, previous: string | null): void {
    if (this.turn && !this.turn.has(abs)) this.turn.set(abs, previous);
  }

  newJobId(): number {
    return this.jobCounter++;
  }

  killJobs(): void {
    for (const job of this.jobs.values()) {
      if (job.exited) continue;
      try {
        process.kill(-job.pid, 'SIGTERM');
      } catch {
        continue;
      }
    }
  }
}
