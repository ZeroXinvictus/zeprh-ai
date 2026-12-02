import path from 'node:path';
import { relPath } from '../util.js';
import { renderDiff } from '../ui/diff.js';
import { ToolError, optBool, reqStr } from './util.js';
import { assertFresh, commit, readIfExists } from './write.js';
import type { Tool } from './types.js';

interface Hunk {
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  oldLines: string[];
  newLines: string[];
}

function parseUnified(diff: string): { files: Array<{ oldPath: string; newPath: string; hunks: Hunk[] }> } {
  const lines = diff.replace(/\r\n/g, '\n').split('\n');
  const files: Array<{ oldPath: string; newPath: string; hunks: Hunk[] }> = [];
  let current: (typeof files)[0] | null = null;
  let hunk: Hunk | null = null;
  let hunkLines: string[] = [];

  const flushHunk = (): void => {
    if (!hunk || !current) return;
 hunk.oldLines = hunkLines.filter((l) => l.startsWith('-') || l.startsWith(' ')).map((l) => l.slice(1));
 hunk.newLines = hunkLines.filter((l) => l.startsWith('+') || l.startsWith(' ')).map((l) => l.slice(1));
    current.hunks.push(hunk);
    hunk = null;
    hunkLines = [];
  };

  const flushFile = (): void => {
    flushHunk();
    if (current && current.hunks.length) files.push(current);
    current = null;
    hunk = null;
    hunkLines = [];
  };

  for (const raw of lines) {
    if (raw.startsWith('--- ')) {
      flushFile();
      current = { oldPath: '', newPath: '', hunks: [] };
      current.oldPath = raw.slice(4).split('\t')[0]!.replace(/^a\//, '').trim();
      continue;
    }
    if (raw.startsWith('+++ ')) {
      if (!current) current = { oldPath: '', newPath: '', hunks: [] };
      current.newPath = raw.slice(4).split('\t')[0]!.replace(/^b\//, '').trim();
      continue;
    }
    if (/^@@ -(\d+)(?:,(\d+))? \+(.*)/.test(raw)) {
      flushHunk();
      if (!current) current = { oldPath: '', newPath: '', hunks: [] };
      const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(raw)!;
      hunk = {
        oldStart: Number(m[1]),
        oldCount: m[2] !== undefined ? Number(m[2]) : 1,
        newStart: Number(m[3]),
        newCount: m[4] !== undefined ? Number(m[4]) : 1,
        oldLines: [],
        newLines: [],
      };
      hunkLines = [];
      continue;
    }
    if (raw.startsWith('diff --git ')) {
      flushFile();
      current = { oldPath: '', newPath: '', hunks: [] };
      continue;
    }
    if (hunk) {
      if (raw.startsWith('-') || raw.startsWith('+') || raw.startsWith(' ')) hunkLines.push(raw);
      else if (raw.startsWith('\\')) {
 hunk.oldLines = hunkLines.filter((l) => l.startsWith('-') || l.startsWith(' ')).map((l) => l.slice(1));
 hunk.newLines = hunkLines.filter((l) => l.startsWith('+') || l.startsWith(' ')).map((l) => l.slice(1));
        hunk = null;
        hunkLines = [];
      }
    }
  }
  flushFile();
  return { files };
}

function applyHunks(original: string, hunks: Hunk[]): { result: string; applied: number; failed: number } {
  let content = original.split('\n');
  let offset = 0;
  let applied = 0;
  let failed = 0;
  for (const h of hunks) {
    const start = h.oldStart - 1 + offset;
    const window = Math.min(40, Math.max(10, Math.floor(content.length / 4)));
    const matchPos = h.oldLines.length > 0 ? matchAt(content, start, h.oldLines, window) : start + h.oldCount <= content.length ? start : null;
    if (matchPos !== null) {
      const removeCount = h.oldLines.length > 0 ? h.oldLines.length : h.oldCount;
      content.splice(matchPos, removeCount, ...h.newLines);
      offset += h.newLines.length - removeCount;
      applied++;
    } else {
      failed++;
    }
  }
  return { result: content.join('\n'), applied, failed };
}

function matchAt(content: string[], target: number, block: string[], window: number): number | null {
  for (let delta = 0; delta <= window; delta++) {
    for (const dir of [0, 1, -1]) {
      const pos = target + dir * delta;
      if (pos < 0 || pos + block.length > content.length) continue;
      let ok = true;
      for (let j = 0; j < block.length; j++) {
        if (content[pos + j] !== block[j]) {
          ok = false;
          break;
        }
      }
      if (ok) return pos;
    }
  }
  return null;
}

export const patchTool: Tool = {
  name: 'patch',
  label: 'patch',
  description:
    'Apply a unified diff or patch to a file. Pass the diff text (it may contain one or more hunks, with or without the ---/+++ header lines). ' +
    'Hunks are matched by their old-line context with line-number tolerance, so small drift in line numbers still applies. ' +
    'Use for surgical multi-hunk edits in one call. The file must be read first and is snapshotted for /undo.',
  schema: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Target file path, or leave empty to apply a multi-file diff' },
      diff: { type: 'string', description: 'The unified diff / patch text to apply' },
      allow_unmatched: { type: 'boolean', description: 'If true, apply the hunks that match and report the rest instead of failing' },
    },
    required: ['diff'],
  },
  access: (input, state) => {
    const p = typeof input.path === 'string' && input.path !== '' ? input.path : null;
    return { kind: 'edit', subject: p ? state.resolve(p) : 'diff', outside: p ? !state.inside(state.resolve(p)) : false };
  },
  describe: (input, state) => {
    const p = typeof input.path === 'string' && input.path !== '' ? input.path : 'diff';
    return p ? relPath(state.cwd, state.resolve(p)) : 'diff';
  },
  async preview(input, state) {
    const abs = state.resolve(typeof input.path === 'string' && input.path !== '' ? input.path : '');
    if (!abs) return null;
    const before = await readIfExists(abs);
    if (before === null) return null;
    const diff = reqStr(input, 'diff');
    const { files } = parseUnified(diff);
    const target = files.find((f) => relMatch(state.cwd, f, abs)) ?? files[0];
    if (!target) return null;
    const { result } = applyHunks(before, target.hunks);
    return renderDiff(before, result, { maxLines: 18 }).lines;
  },
  async run(input, ctx) {
    const diff = reqStr(input, 'diff');
    const parsed = parseUnified(diff);
    if (parsed.files.length === 0) throw new ToolError('no hunks found in the diff; make sure it contains @@ ... @@ context lines');

    const single = typeof input.path === 'string' && input.path !== '' ? ctx.state.resolve(input.path) : null;

    const targets: Array<{ abs: string; hunks: Hunk[]; label: string }> = [];
    if (single) {
      const before = await readIfExists(single);
      if (before === null) throw new ToolError(`no such file: ${single}`);
      await assertFresh(ctx.state, single);
      const target = parsed.files.find((f) => relMatch(ctx.state.cwd, f, single)) ?? { oldPath: '', newPath: single, hunks: parsed.files.flatMap((f) => f.hunks) };
      targets.push({ abs: single, hunks: target.hunks, label: relPath(ctx.state.cwd, single) });
    } else {
      for (const f of parsed.files) {
        const abs = ctx.state.resolve(f.newPath || f.oldPath);
        const before = await readIfExists(abs);
        if (before === null) {
          if (optBool(input, 'allow_unmatched')) continue;
          throw new ToolError(`file not found: ${abs} (use path to target a single file, or allow_unmatched to skip missing files)`);
        }
        await assertFresh(ctx.state, abs);
        targets.push({ abs, hunks: f.hunks, label: relPath(ctx.state.cwd, abs) });
      }
    }

    let totalApplied = 0;
    let totalFailed = 0;
    const touched: string[] = [];
    for (const t of targets) {
      const before = await readIfExists(t.abs);
      if (before === null) {
        totalFailed++;
        continue;
      }
      const { result, applied, failed } = applyHunks(before, t.hunks);
      if (failed > 0 && !optBool(input, 'allow_unmatched')) {
        throw new ToolError(`${applied}/${t.hunks.length} hunks applied to ${t.label}; ${failed} did not match. Read the file and re-issue the diff with exact context.`);
      }
      await commit(ctx.state, t.abs, before, result);
      totalApplied += applied;
      totalFailed += failed;
      touched.push(t.label);
    }

    if (totalFailed > 0) {
      const note = `applied ${totalApplied} hunk(s), ${totalFailed} did not match${touched.length ? ` in: ${touched.join(', ')}` : ''}`;
      return { text: note, summary: `${totalApplied} applied, ${totalFailed} failed`, meta: `${totalApplied} ok · ${totalFailed} missed` };
    }
    return {
      text: `patched ${touched.join(', ') || 'file(s)'} — ${totalApplied} hunk(s) applied`,
      summary: `${totalApplied} hunk(s)`,
      meta: `unified diff · ${totalApplied} hunk(s)`,
    };
  },
};

function relMatch(cwd: string, f: { oldPath: string; newPath: string }, abs: string): boolean {
  const a = path.resolve(cwd, f.newPath || f.oldPath);
  return a === abs || a === path.resolve(cwd, abs);
}
