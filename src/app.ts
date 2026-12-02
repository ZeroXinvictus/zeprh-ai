import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig, paths, saveConfig, type Config } from './config.js';
import { compactMessages, estimateContext } from './core/compact.js';
import { runLoop, type LoopEnv } from './core/loop.js';
import { expandMentions } from './core/mentions.js';
import { McpClient, connectAll } from './core/mcp.js';
import { Permissions } from './core/permissions.js';
import { loadSession, latestFor, newSession, saveSession, type SessionData } from './core/session.js';
import { runShell } from './core/shell.js';
import type { Sink } from './core/sink.js';
import { runSetup } from './core/setup.js';
import { RunState } from './core/state.js';
import { buildSystem, loadInstructions, type Instruction } from './core/system.js';
import { renderCommand, loadCommands, commandIndexText } from './core/markdown-commands.js';
import { skillIndex } from './core/skills.js';
import { PRESETS, contextWindowFor, createProvider, isConfigured, type Resolved } from './providers/index.js';
import { coreTools } from './tools/index.js';
import { mcpTools } from './tools/mcp.js';
import type { Tool } from './tools/types.js';
import type { Message, Mode } from './types.js';
import { banner } from './ui/banner.js';
import { COMMANDS, runCommand } from './commands.js';
import { editor, modeChip } from './ui/editor.js';
import { input, type KeyHandler } from './ui/keys.js';
import { screen } from './ui/screen.js';
import { c } from './ui/theme.js';
import { UI, meter } from './ui/ui.js';
import { errMsg, fmtTokens, homeRel, isAbort } from './util.js';

export interface AppOptions {
  cwd: string;
  provider?: string;
  model?: string;
  mode?: Mode;
  yolo?: boolean;
  continueLast?: boolean;
  resume?: string;
  maxTurns?: number;
}

export class App {
  cfg: Config;
  resolved!: Resolved;
  session!: SessionData;
  state: RunState;
  perms: Permissions;
  tools: Tool[] = [];
  mcp: McpClient[] = [];
  ui = new UI();
  history: string[] = [];
  instructions: Instruction[] = [];
  resumed = false;
  branch = '';
  private lastInput = 0;
  private lastCount = 0;
  private sysCache: { key: string; at: number; text: string } | null = null;
  exitRequested = false;

  constructor(readonly opts: AppOptions) {
    this.cfg = loadConfig();
    this.state = new RunState(opts.cwd);
    this.perms = new Permissions(opts.yolo ? 'auto' : (opts.mode ?? this.cfg.mode), this.cfg.permissions.allow, this.cfg.permissions.deny, true);
  }

  async init(interactive: boolean): Promise<void> {
    let id = this.opts.provider ?? this.cfg.provider ?? PRESETS.find((p) => p.id !== 'custom' && p.id !== 'ollama' && isConfigured(this.cfg, p.id))?.id;
    if (!id || !isConfigured(this.cfg, id)) {
      if (!interactive) throw new Error('no provider configured. Set ANTHROPIC_API_KEY (or another provider key) or run: zeprh setup');
      if (!(await runSetup(this.cfg))) throw new Error('setup was cancelled');
      id = this.cfg.provider!;
    }
    this.resolved = createProvider(this.cfg, id, this.opts.model);
    this.instructions = loadInstructions(this.opts.cwd);
    this.perms.interactive = interactive;

    if (Object.keys(this.cfg.mcp).length) {
      if (interactive) screen.spinner.start('connecting MCP servers');
      this.mcp = await connectAll(this.cfg.mcp);
      if (interactive) screen.spinner.stop();
    }
    this.tools = [...coreTools(), ...this.mcp.filter((m) => m.status === 'ready').flatMap(mcpTools)];

    let existing: SessionData | null = null;
    if (this.opts.resume) existing = loadSession(this.opts.resume);
    else if (this.opts.continueLast) {
      const meta = latestFor(this.opts.cwd);
      existing = meta ? loadSession(meta.id) : null;
    }
    if (this.opts.resume && !existing) throw new Error(`no saved session matches '${this.opts.resume}'`);
    if (existing) {
      this.session = existing;
      this.resumed = true;
      this.state.todos = existing.todos ?? [];
    } else {
      this.session = newSession(this.opts.cwd, this.resolved.preset.id, this.resolved.model);
    }
    this.loadHistory();
    this.refreshGit();
  }

  private loadHistory(): void {
    try {
      const lines = fs.readFileSync(paths.history(), 'utf8').split('\n').filter(Boolean).slice(-500);
      this.history = lines.map((l) => JSON.parse(l) as string);
    } catch {
      this.history = [];
    }
  }

  private remember(line: string): void {
    if (this.history[this.history.length - 1] === line) return;
    this.history.push(line);
    try {
      fs.mkdirSync(paths.history().replace(/[/\\][^/\\]+$/, ''), { recursive: true });
      fs.appendFileSync(paths.history(), JSON.stringify(line) + '\n', { mode: 0o600 });
    } catch {
      return;
    }
  }

  refreshGit(): void {
    try {
      this.branch = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: this.state.cwd, timeout: 1200, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    } catch {
      this.branch = '';
    }
  }

  get window(): number {
    return contextWindowFor(this.cfg, this.resolved.preset, this.resolved.model);
  }

  ctxTokens(): number {
    return estimateContext(this.session.messages, this.lastInput, this.lastCount);
  }

  system(sub?: 'explore' | 'general'): string {
    const key = `${this.state.cwd}|${this.perms.mode}|${this.resolved.model}|${sub ?? ''}`;
    const now = Date.now();
    if (this.sysCache && this.sysCache.key === key && now - this.sysCache.at < 15000) return this.sysCache.text;
    const text = buildSystem({ cwd: this.state.cwd, mode: this.perms.mode, model: this.resolved.model, instructions: this.instructions, skills: sub ? undefined : skillIndex(this.state.cwd), subagent: sub });
    this.sysCache = { key, at: now, text };
    return text;
  }

  loopEnv(signal: AbortSignal, sink: Sink, messages: Message[] = this.session.messages): LoopEnv {
    return {
      provider: this.resolved.provider,
      model: this.resolved.model,
      maxTokens: 16000,
      system: () => this.system(),
      subSystem: (kind) => buildSystem({ cwd: this.state.cwd, mode: this.perms.mode, model: this.resolved.model, instructions: [], subagent: kind }),
      tools: this.tools,
      messages,
      state: this.state,
      perms: this.perms,
      sink,
      signal,
      maxTurns: this.opts.maxTurns ?? this.cfg.maxTurns,
      allowSubagents: true,
      onUsage: (u) => {
        if (u.input > 0) {
          this.lastInput = u.input;
          this.lastCount = this.session.messages.length;
        }
        this.session.usage.input += u.input;
        this.session.usage.output += u.output;
      },
      beforeRequest: async () => {
        if (this.ctxTokens() > this.window * 0.8) await this.compact(signal);
      },
      compact: () => this.compact(signal),
    };
  }

  async compact(signal: AbortSignal): Promise<boolean> {
    this.ui.status('compacting context');
    try {
      const out = await compactMessages(this.resolved.provider, this.resolved.model, this.session.messages, signal);
      if (!out) {
        this.ui.notice('nothing to compact yet');
        return false;
      }
      this.session.messages.splice(0, this.session.messages.length, ...out.messages);
      this.lastInput = 0;
      this.lastCount = 0;
      this.ui.notice(`folded ${out.folded} earlier messages into a summary`);
      return true;
    } catch (e) {
      if (isAbort(e)) throw e;
      this.ui.notice(`compaction failed: ${errMsg(e)}`, 'warn');
      return false;
    }
  }

  async withRun<T>(fn: (signal: AbortSignal) => Promise<T>): Promise<T | undefined> {
    const ac = new AbortController();
    const keys: KeyHandler = (k) => {
      if (k.name === 'escape' || (k.ctrl && k.name === 'c')) ac.abort();
      else if (k.name === 'char' && k.ch && !k.ctrl && !k.alt) input.typeahead += k.ch;
      else if (k.name === 'paste') input.typeahead += k.paste ?? '';
    };
    this.ui.keyHandler = keys;
    input.setHandler(keys);
    this.ui.beginRun();
    try {
      return await fn(ac.signal);
    } catch (e) {
      this.ui.textEnd();
      if (isAbort(e) || ac.signal.aborted) this.ui.notice('interrupted');
      else this.ui.notice(errMsg(e), 'error');
      return undefined;
    } finally {
      this.ui.status(null);
      this.ui.keyHandler = null;
      input.setHandler(null);
    }
  }

  async turn(text: string): Promise<void> {
    const expanded = await expandMentions(text, this.state);
    if (expanded.attached.length) this.ui.notice(`attached ${expanded.attached.join(', ')}`);
    this.session.messages.push({ role: 'user', content: [{ type: 'text', text: expanded.text }] });
    this.state.beginTurn();
    const started = Date.now();
    const res = await this.withRun((signal) => runLoop(this.loopEnv(signal, this.ui)));
    this.state.endTurn();
    this.session.todos = this.state.todos;
    this.session.provider = this.resolved.preset.id;
    this.session.model = this.resolved.model;
    saveSession(this.session);
    this.refreshGit();
    this.ui.footer(Date.now() - started, res?.calls ?? 0, `ctx ${fmtTokens(this.ctxTokens())}/${fmtTokens(this.window)}`);
  }

  async shell(command: string): Promise<void> {
    const cmd = command.trim();
    if (!cmd) return;
    const res = await this.withRun(async (signal) => {
      this.ui.status('running');
      return runShell(cmd, { cwd: this.state.cwd, timeoutMs: 120000, signal });
    });
    if (!res) return;
    if (res.cwd && res.cwd !== this.state.cwd && fs.existsSync(res.cwd)) this.state.cwd = res.cwd;
    const out = res.output || '(no output)';
    for (const line of out.split('\n').slice(-60)) screen.line(`   ${c.faint('│')} ${c.ash(line)}`);
    this.session.messages.push({
      role: 'user',
      content: [{ type: 'text', text: `I ran this in my terminal: ${cmd}\n\nOutput (exit ${res.code}):\n${out.slice(-8000)}` }],
    });
  }

  setMode(mode: Mode): void {
    this.perms.mode = mode;
    this.sysCache = null;
  }

  setModel(model: string): void {
    const id = this.resolved.preset.id;
    this.cfg.providers[id] = { ...(this.cfg.providers[id] ?? {}), model };
    saveConfig(this.cfg);
    this.resolved = createProvider(this.cfg, id, model);
    this.session.model = model;
    this.sysCache = null;
  }

  async switchProvider(): Promise<boolean> {
    if (!(await runSetup(this.cfg))) return false;
    this.resolved = createProvider(this.cfg, this.cfg.provider!);
    this.session.provider = this.resolved.preset.id;
    this.session.model = this.resolved.model;
    this.sysCache = null;
    this.lastInput = 0;
    return true;
  }

  fresh(): void {
    saveSession(this.session);
    this.session = newSession(this.state.cwd, this.resolved.preset.id, this.resolved.model);
    this.state.todos = [];
    this.state.readFiles.clear();
    this.state.undoStack = [];
    this.lastInput = 0;
    this.lastCount = 0;
    this.resumed = false;
  }

  adopt(data: SessionData): void {
    saveSession(this.session);
    this.session = data;
    this.state.todos = data.todos ?? [];
    this.state.readFiles.clear();
    this.lastInput = 0;
    this.lastCount = 0;
    this.resumed = true;
  }

  private footerText(): string {
 const parts = [meter(this.ctxTokens(), this.window, 8), c.ash(this.resolved.model)];
 if (this.branch) parts.push(c.ash(this.branch));
 parts.push(c.faint('shift+tab mode'));
    return parts.join(c.faint('  ·  '));
  }

  async repl(firstPrompt?: string): Promise<void> {
    screen.clear();
    this.ui.lines(
      banner({
        version: __VERSION__,
        provider: this.resolved.preset.label,
        model: this.resolved.model,
        cwd: this.state.cwd,
        mode: this.perms.mode,
        session: this.session.id,
        resumed: this.resumed,
        mcp: this.mcp.length ? this.mcp.map((m) => `${m.name} ${m.status === 'ready' ? m.tools.length + ' tools' : 'offline'}`).join(', ') : '',
 branch: this.branch,
      }),
    );
    for (const m of this.mcp.filter((x) => x.status === 'failed')) this.ui.notice(`MCP server ${m.name} failed: ${m.error}`, 'warn');
    if (firstPrompt) {
      this.ui.user(firstPrompt);
      await this.turn(firstPrompt);
    }
    while (!this.exitRequested) {
      screen.line();
      const line = await editor.readLine({
        history: this.history,
        commands: COMMANDS.filter((x) => !x.hidden).map((x) => ({ name: x.name, hint: x.hint })),
        placeholder: 'describe a task, or / for commands',
        rule: () => ({
          left: `${c.bold(c.ember('zeprh'))} ${c.faint(path.basename(this.state.cwd) || this.state.cwd)}`,
          right: modeChip(this.perms.mode),
          tone: [0, 0, 0],
        }),
        footer: () => this.footerText(),
        onBacktab: () => {
          this.perms.cycle();
          this.sysCache = null;
        },
      });
      if (line === null) break;
      this.remember(line);
      this.ui.user(line);
      if (line.startsWith('/')) {
        await runCommand(this, line);
      } else if (line.startsWith('!')) {
        await this.shell(line.slice(1));
      } else {
        await this.turn(line);
      }
    }
  }

  shutdown(): void {
    try {
      saveSession(this.session);
    } catch {
      screen.raw('');
    }
    this.state.killJobs();
    for (const m of this.mcp) m.close();
    input.stop();
  }

  describeCwd(): string {
    return homeRel(this.state.cwd);
  }
}

export interface HeadlessOptions {
  json: boolean;
  verbose: boolean;
}

export async function runHeadless(app: App, prompt: string, o: HeadlessOptions, sink: Sink & { text_?: string }): Promise<number> {
  const ac = new AbortController();
  const onSig = () => ac.abort();
  process.once('SIGINT', onSig);
  process.once('SIGTERM', onSig);
  app.session.messages.push({ role: 'user', content: [{ type: 'text', text: prompt }] });
  let code = 0;
  let result: { text: string; turns: number; calls: number } | null = null;
  try {
    result = await runLoop(app.loopEnv(ac.signal, sink));
  } catch (e) {
    process.stderr.write(`error: ${isAbort(e) ? 'interrupted' : errMsg(e)}\n`);
    code = 1;
  }
  saveSession(app.session);
  if (o.json) {
    process.stdout.write(
      JSON.stringify({ ok: code === 0, text: result?.text ?? '', session: app.session.id, turns: result?.turns ?? 0, toolCalls: result?.calls ?? 0, usage: app.session.usage }) + '\n',
    );
  }
  app.state.killJobs();
  for (const m of app.mcp) m.close();
  return code;
}
