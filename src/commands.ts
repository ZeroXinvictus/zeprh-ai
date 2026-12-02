import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { App } from './app.js';
import { configPreview } from './configview.js';
import { MODES } from './core/permissions.js';
import { listSessions, loadSession } from './core/session.js';
import { runShell } from './core/shell.js';
import { loadSkills } from './core/skills.js';
import { loadCommands, renderCommand } from './core/markdown-commands.js';
import { PRESETS } from './providers/index.js';
import type { Mode } from './types.js';
import { choose, editor } from './ui/editor.js';
import { screen } from './ui/screen.js';
import { c, modeTone } from './ui/theme.js';
import { fmtTokens, homeRel, oneLine, plural } from './util.js';

export interface Command {
  name: string;
  hint: string;
  hidden?: boolean;
  run(app: App, args: string): Promise<void | 'exit'>;
}

function ago(ms: number): string {
  const s = Math.max(1, Math.round((Date.now() - ms) / 1000));
  if (s < 90) return `${s}s ago`;
  if (s < 5400) return `${Math.round(s / 60)}m ago`;
  if (s < 129600) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}

const MODE_HELP: Record<Mode, string> = {
  ask: 'approve every edit and command',
  edit: 'edits in the project are automatic, commands ask',
  plan: 'read only, the agent proposes a plan',
  auto: 'everything is automatic',
};

export const COMMANDS: Command[] = [
  {
    name: 'help',
    hint: 'commands and shortcuts',
    async run(app) {
      const rows: string[] = [''];
      for (const cmd of COMMANDS.filter((x) => !x.hidden)) rows.push(`   ${c.bone(('/' + cmd.name).padEnd(12))}${c.ash(cmd.hint)}`);
      rows.push('');
      const keys: Array<[string, string]> = [
        ['enter', 'send'],
        ['\\ + enter', 'new line (also alt+enter or ctrl+j)'],
        ['shift+tab', 'cycle permission mode'],
        ['esc', 'interrupt the agent, or clear the input'],
        ['@path', 'attach a file or folder to your message'],
        ['!command', 'run a shell command yourself'],
        ['ctrl+c', 'clear the input, or quit when empty'],
      ];
      for (const [k, v] of keys) rows.push(`   ${c.glow(k.padEnd(14))}${c.ash(v)}`);
      app.ui.lines(rows);
    },
  },
  {
    name: 'clear',
    hint: 'start a fresh session',
    async run(app) {
      app.fresh();
      app.ui.notice(`new session ${app.session.id}`);
    },
  },
  { name: 'new', hint: 'start a fresh session', hidden: true, run: (app) => COMMANDS[1]!.run(app, '') },
  {
    name: 'model',
    hint: 'switch model',
    async run(app, args) {
      let model = args.trim();
      if (!model) {
        const own = '\u0000own';
        const preset = app.resolved.preset;
        const list = [...new Set([app.resolved.model, ...preset.models])];
        const pick = await choose<string>({
          title: `model (${preset.label})`,
          layout: 'column',
          options: [...list.map((m) => ({ value: m, label: m, hint: m === app.resolved.model ? 'current' : undefined })), { value: own, label: 'other', hint: 'type a model name' }],
          escape: app.resolved.model,
        });
        model = pick === own ? ((await editor.readLine({ glyph: '›', placeholder: 'model id' })) ?? '').trim() : pick;
      }
      if (!model) return;
      app.setModel(model);
      app.ui.notice(`model is now ${model}`);
    },
  },
  {
    name: 'provider',
    hint: 'change provider or API key',
    async run(app) {
      if (await app.switchProvider()) app.ui.notice(`using ${app.resolved.preset.label} / ${app.resolved.model}`);
    },
  },
  {
    name: 'mode',
    hint: 'ask, edit, plan or auto',
    async run(app, args) {
      let mode = args.trim().toLowerCase() as Mode;
      if (!MODES.includes(mode)) {
        mode = await choose<Mode>({
          title: 'permission mode',
          layout: 'column',
          initial: MODES.indexOf(app.perms.mode),
          options: MODES.map((m) => ({ value: m, label: m, hint: MODE_HELP[m] })),
          escape: app.perms.mode,
          tone: modeTone[app.perms.mode],
 });
      app.setMode(mode);
      app.ui.notice(`mode: ${mode} (${MODE_HELP[mode]})`);
 }
    },
  },
  {
    name: 'compact',
    hint: 'summarise the conversation to free context',
    async run(app) {
      await app.withRun((signal) => app.compact(signal));
    },
  },
  {
    name: 'sessions',
    hint: 'browse and resume past sessions',
    async run(app) {
      const all = listSessions().filter((s) => s.id !== app.session.id).slice(0, 14);
      if (all.length === 0) return app.ui.notice('no saved sessions yet');
      const pick = await choose<string>({
        title: 'resume a session',
        layout: 'column',
        options: all.map((s) => ({ value: s.id, label: oneLine(s.title || s.id, 52), hint: `${ago(s.updatedAt)} · ${plural(s.turns, 'turn')} · ${homeRel(s.cwd)}` })),
        escape: '',
      });
      if (!pick) return;
      const data = loadSession(pick);
      if (!data) return app.ui.notice('could not read that session', 'error');
      app.adopt(data);
      app.ui.notice(`resumed ${data.id} with ${plural(data.messages.length, 'message')}`);
    },
  },
  {
    name: 'resume',
    hint: 'resume a session by id',
    hidden: true,
    async run(app, args) {
      const data = args.trim() ? loadSession(args.trim()) : null;
      if (!data) return app.ui.notice('usage: /resume <session id>, or use /sessions', 'warn');
      app.adopt(data);
      app.ui.notice(`resumed ${data.id}`);
    },
  },
  {
    name: 'cost',
    hint: 'token usage in this session',
    async run(app) {
      const u = app.session.usage;
      app.ui.lines(['', `   ${c.bone('input ')}${c.ash(fmtTokens(u.input) + ' tokens')}`, `   ${c.bone('output')} ${c.ash(fmtTokens(u.output) + ' tokens')}`, `   ${c.bone('context')} ${c.ash(`${fmtTokens(app.ctxTokens())} of ${fmtTokens(app.window)}`)}`]);
    },
  },
{
 name: 'tools',
 hint: 'list the tools the agent can use',
 async run(app) {
 app.ui.lines(['', ...app.tools.map((t) => ` ${c.bone(t.name.padEnd(28))}${c.ash(oneLine(t.description, Math.max(20, screen.cols - 36)))}`)]);
 },
 },
{
 name: 'skills',
 hint: 'list the skill bundles the agent can load',
 async run(app, args) {
 const skills = loadSkills(app.state.cwd);
 const target = args.trim();
 if (target) {
 const s = skills.find((x) => x.name === target);
 if (!s) {
 const names = skills.map((x) => x.name);
 const hint = names.length ? `. available: ${names.join(', ')}` : '';
 return app.ui.notice(`unknown skill '${target}'${hint}`, 'error');
 }
 app.ui.lines(['', ` ${c.ember(c.bold(s.name))} ${c.ash(s.description)}`, c.faint(s.source), '', ...s.body.split('\n')]);
 return;
 }
 if (skills.length === 0) {
 return app.ui.lines(['', ` ${c.ash('no skills found. add a folder or .md file under:')} ${c.bone('.zeprh/skills')} ${c.faint('(project)')} ${c.bone('~/.zeprh/skills')} ${c.faint('(user)')}`]);
 }
 app.ui.lines(['', ...skills.map((s) => ` ${c.bone(s.name.padEnd(24))}${c.ash(oneLine(s.description, Math.max(16, screen.cols - 44)))}`), '', c.faint('show one: /skills <name>'), ' ']);
 },
 },
  {
 name: 'command',
 hint: 'run a custom agent command defined in .zeprh/commands/*.md',
 async run(app, args) {
 const name = args.trim().split(/\s+/)[0];
 if (!name) {
 const cmds = loadCommands(app.state.cwd);
 if (cmds.length === 0) return app.ui.notice('no custom commands. add .zeprh/commands/<name>.md', 'warn');
 app.ui.lines(['', ...cmds.map((cmd) => ` ${c.bone(cmd.name.padEnd(20))}${c.ash(cmd.description)}`), '']);
 return;
 }
 const rest = args.trim().slice(name.length).trim();
 try {
 const rendered = await renderCommand(name, rest, app.state);
 if (rendered.model) app.ui.notice(`model override: ${rendered.model}`, 'info');
 app.session.messages.push({ role: 'user', content: [{ type: 'text', text: rendered.prompt }] });
 await app.turn('');
 } catch (e) {
 app.ui.notice((e as Error).message, 'error');
 }
 },
 }, {
 name: 'commands',
 hint: 'list all agent commands (built-in + markdown)',
 async run(app) {
 const cmds = loadCommands(app.state.cwd);
 if (cmds.length === 0) return app.ui.lines(['', ` ${c.ash('no custom commands')}`]);
 app.ui.lines(['', ...cmds.map((cmd) => ` ${c.bone(cmd.name.padEnd(20))}${c.ash(cmd.description)} ${c.faint('(' + cmd.source.replace(app.state.cwd, '.') + ')')}`), '']);
 },
 },

 {
 name: 'plan',
 hint: 'show the active implementation plan',
 async run(app) {
 const p = app.state.plan;
 if (!p) return app.ui.notice('no active plan. the agent can create one with the plan tool.', 'info');
 const lines: string[] = [];
 const title = p.title ? `plan: ${p.title}` : 'plan';
 lines.push(c.bold(title));
 for (const step of p.steps) {
 const mark = step.status === 'done' ? c.glow('\u2713') : step.status === 'active' ? c.ember('\u25b8') : step.status === 'skipped' ? c.faint('\u2717') : c.faint('\u25cb');
 lines.push(` ${mark} ${c.bone(step.title)}${step.detail ? c.faint(' ' + step.detail) : ''}`);
 }
 const done = p.steps.filter((s2) => s2.status === 'done').length;
 lines.push('');
 lines.push(c.faint(`${done}/${p.steps.length} steps complete`));
 app.ui.lines(lines);
 },
 },
{
    name: 'mcp',
    hint: 'MCP server status',
    async run(app) {
      if (app.mcp.length === 0) {
        return app.ui.lines(['', `   ${c.ash('no MCP servers configured. add one with:')} ${c.bone('zeprh mcp add <name> <command> [args]')}`]);
      }
      app.ui.lines(['']);
      for (const m of app.mcp) {
        const state = m.status === 'ready' ? c.moss(`${m.tools.length} tools`) : c.rust(m.error || 'offline');
        app.ui.lines([`   ${c.bone(m.name.padEnd(18))}${state}`]);
      }
    },
  },
  {
    name: 'init',
    hint: 'have the agent write a ZEPRH.md for this project',
    async run(app) {
      await app.turn(
        'Explore this repository and write a ZEPRH.md file in the project root for future agents working here. Cover: what the project is, how to build, test and run it, the directory layout, code conventions that are not obvious, and pitfalls. Keep it under 80 lines and factual. If ZEPRH.md already exists, improve it instead of replacing it.',
      );
    },
  },
  {
 name: 'undo',
 hint: 'revert file changes from the last turn (or N turns: /undo 3)',
 async run(app, args) {
 const n = Math.max(1, Math.floor(Number(args.trim()) || 1));
 const levels = app.state.undo(n);
 if (levels.length === 0) return app.ui.notice('nothing to undo');
 const names: string[] = [];
 for (const map of levels) {
 for (const [abs, previous] of map) {
 try {
 if (previous === null) await fsp.rm(abs, { force: true });
 else await fsp.writeFile(abs, previous, 'utf8');
 app.state.readFiles.delete(abs);
 names.push(path.relative(app.state.cwd, abs) || abs);
 } catch (e) {
 app.ui.notice(`could not restore ${abs}: ${(e as Error).message}`, 'error');
 }
 }
 }
 const unique = [...new Set(names)];
 const label = n > 1 ? `reverted ${n} turns` : 'reverted the last turn';
 app.session.messages.push({ role: 'user', content: [{ type: 'text', text: `I ${label} with /undo. These files were restored to their earlier state: ${unique.join(', ')}.` }] });
 app.ui.notice(`restored ${unique.join(', ')}`);
 },
 },
{
    name: 'diff',
    hint: 'show uncommitted changes',
    async run(app) {
      const res = await app.withRun((signal) => runShell('git --no-pager diff --no-color HEAD', { cwd: app.state.cwd, timeoutMs: 20000, signal }));
      if (!res) return;
      if (res.code !== 0) return app.ui.notice(res.output.split('\n')[0] || 'not a git repository', 'warn');
      if (!res.output) return app.ui.notice('working tree is clean');
      const lines = res.output.split('\n');
      for (const line of lines.slice(0, 220)) {
        const text = line.replace(/\t/g, '  ');
        if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff ')) screen.line(`   ${c.bold(c.bone(text))}`);
        else if (line.startsWith('+')) screen.line(`   ${c.moss(text)}`);
        else if (line.startsWith('-')) screen.line(`   ${c.rust(text)}`);
        else if (line.startsWith('@@')) screen.line(`   ${c.tide(text)}`);
        else screen.line(`   ${c.ash(text)}`);
      }
      if (lines.length > 220) app.ui.notice(`${lines.length - 220} more lines not shown`);
    },
  },
  {
    name: 'export',
    hint: 'write this session to a markdown file',
    async run(app, args) {
      const file = path.resolve(app.state.cwd, args.trim() || `zeprh-${app.session.id}.md`);
      const out: string[] = [`# ${app.session.title || app.session.id}`, ''];
      for (const m of app.session.messages) {
        for (const b of m.content) {
          if (b.type === 'text') out.push(`## ${m.role}`, '', b.text, '');
          else if (b.type === 'tool_use') out.push(`> tool: ${b.name} ${JSON.stringify(b.input).slice(0, 300)}`, '');
        }
      }
      fs.writeFileSync(file, out.join('\n'));
      app.ui.notice(`wrote ${homeRel(file)}`);
    },
  },
  {
    name: 'config',
    hint: 'show configuration',
    async run(app) {
      app.ui.lines(configPreview(app.cfg, app.resolved.preset.id, app.resolved.model, PRESETS));
    },
  },
  {
    name: 'exit',
    hint: 'leave zeprh',
    async run() {
      return 'exit';
    },
  },
  { name: 'quit', hint: 'leave zeprh', hidden: true, run: async () => 'exit' },
];

export async function runCommand(app: App, line: string): Promise<void> {
  const [head, ...rest] = line.slice(1).split(/\s+/);
  const name = (head ?? '').toLowerCase();
  const cmd = COMMANDS.find((x) => x.name === name);
  if (!cmd) {
    const near = COMMANDS.filter((x) => !x.hidden && x.name.startsWith(name.slice(0, 2))).map((x) => '/' + x.name);
    app.ui.notice(`unknown command /${name}${near.length ? `. did you mean ${near.slice(0, 3).join(', ')}?` : ''}`, 'warn');
    return;
  }
  try {
    const result = await cmd.run(app, rest.join(' '));
    if (result === 'exit') app.exitRequested = true;
  } catch (e) {
    app.ui.notice((e as Error).message, 'error');
  }
}
