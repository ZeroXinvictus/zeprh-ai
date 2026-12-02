import fs from 'node:fs';
import path from 'node:path';
import { App, runHeadless, type AppOptions } from './app.js';
import { loadConfig, paths, saveConfig, type McpServerConfig } from './config.js';
import { runSetup } from './core/setup.js';
import { deleteAllSessions, deleteSession, listSessions } from './core/session.js';
import { presetFor } from './providers/index.js';
import type { Mode } from './types.js';
import { input } from './ui/keys.js';
import { PlainSink } from './ui/plain.js';
import { screen } from './ui/screen.js';
import { c } from './ui/theme.js';
import { errMsg, homeRel, plural } from './util.js';

interface Parsed {
  positional: string[];
  flags: Map<string, string | true>;
}

const VALUE_FLAGS = new Set(['model', 'm', 'provider', 'mode', 'cwd', 'resume', 'r', 'max-turns', 'url']);
const SHORT: Record<string, string> = { m: 'model', r: 'resume', c: 'continue', p: 'print', v: 'version', h: 'help' };

function parse(argv: string[]): Parsed {
  const positional: string[] = [];
  const flags = new Map<string, string | true>();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === '--') {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (a.startsWith('--') || (a.startsWith('-') && a.length === 2)) {
      const raw = a.replace(/^-+/, '');
      const eq = raw.indexOf('=');
      const key = SHORT[eq === -1 ? raw : raw.slice(0, eq)] ?? (eq === -1 ? raw : raw.slice(0, eq));
      if (eq !== -1) flags.set(key, raw.slice(eq + 1));
      else if (VALUE_FLAGS.has(raw) && argv[i + 1] !== undefined) flags.set(key, argv[++i]!);
      else flags.set(key, true);
    } else positional.push(a);
  }
  return { positional, flags };
}

const HELP = `
${c.bold(c.ember('zeprh'))} ${c.ash('agentic coding in your terminal')}

${c.bold('usage')}
  zeprh                         start an interactive session
  zeprh "fix the failing test"  start with a first task
  zeprh run "explain src/"      run once, print the answer, exit
  cat log.txt | zeprh run "find the root cause"

${c.bold('commands')}
  setup                        choose provider, key and model
  sessions                     list saved sessions
 sessions delete <id> remove one saved session
 sessions clear delete every saved session
 provider key list show which providers have a stored key
 provider key clear remove a stored key for a provider
 jobs list background jobs started in earlier runs
 docs open the local reference guide
  mcp add <name> <cmd> [args]  register a stdio MCP server
  mcp add <name> --url <url>   register a remote MCP server
  mcp list | remove <name>

${c.bold('options')}
  -c, --continue               resume the latest session in this folder
  -r, --resume <id>            resume a specific session
  -m, --model <name>           model for this run
      --provider <id>          provider for this run
      --mode <ask|edit|plan|auto>
      --yolo                   approve every action (same as --mode auto)
      --cwd <dir>              work in another folder
  -p, --print                  non-interactive, same as: zeprh run
      --json                   with run: print a JSON result
      --verbose                with run: log tool calls to stderr
      --max-turns <n>          limit agent turns
  -v, --version    -h, --help
`;

function fail(message: string): never {
  process.stderr.write(`${c.rust('error')} ${message}\n`);
  process.exit(1);
}

async function readStdin(waitMs: number): Promise<string> {
  if (process.stdin.isTTY) return '';
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let timer: NodeJS.Timeout | null = waitMs > 0 ? setTimeout(done, waitMs) : null;
    function done(): void {
      if (timer) clearTimeout(timer);
      process.stdin.removeAllListeners('data');
      process.stdin.removeAllListeners('end');
      process.stdin.pause();
      resolve(Buffer.concat(chunks).toString('utf8'));
    }
    process.stdin.on('data', (d: Buffer) => {
      chunks.push(d);
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    });
    process.stdin.on('end', done);
    process.stdin.on('error', done);
    process.stdin.resume();
  });
}

function appOptions(flags: Map<string, string | true>): AppOptions {
  const mode = flags.get('mode');
  if (typeof mode === 'string' && !['ask', 'edit', 'plan', 'auto'].includes(mode)) fail(`unknown mode '${mode}'. use ask, edit, plan or auto`);
  const cwdFlag = flags.get('cwd');
  const cwd = path.resolve(typeof cwdFlag === 'string' ? cwdFlag : process.cwd());
  if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) fail(`not a directory: ${cwd}`);
  const resume = flags.get('resume');
  const turns = Number(flags.get('max-turns'));
  return {
    cwd,
    provider: typeof flags.get('provider') === 'string' ? (flags.get('provider') as string) : undefined,
    model: typeof flags.get('model') === 'string' ? (flags.get('model') as string) : undefined,
    mode: typeof mode === 'string' ? (mode as Mode) : undefined,
    yolo: flags.get('yolo') === true,
    continueLast: flags.get('continue') === true,
    resume: typeof resume === 'string' ? resume : undefined,
    maxTurns: Number.isFinite(turns) && turns > 0 ? turns : undefined,
  };
}


function sessionsCommand(args: string[], flags: Map<string, string | true>): void {
  const action = flags.get("delete") ? "delete" : flags.get("clear") ? "clear" : args[0];
  if (action === "delete") {
    const target = args.find((x) => x !== "delete");
    if (!target) fail("usage: zeprh sessions delete <id>");
    if (!deleteSession(target)) fail(`no saved session matches '${target}'`);
    process.stdout.write(`removed session ${target}\n`);
    return;
  }
  if (action === "clear") {
    const n = deleteAllSessions();
    process.stdout.write(`removed ${n} session${n === 1 ? "" : "s"}\n`);
    return;
  }
  const all = listSessions().slice(0, 30);
  if (all.length === 0) {
    process.stdout.write("no saved sessions\n");
    return;
  }
  for (const s of all) process.stdout.write(`${s.id} ${new Date(s.updatedAt).toISOString().slice(0, 16).replace("T", " ")} ${plural(s.turns, "turn").padEnd(9)} ${homeRel(s.cwd)} ${s.title}\n`);
}

function providerCommand(args: string[]): void {
  const sub = args[0];
  const rest = args.slice(1);
  if (sub === "key" || !sub) {
    const mode = sub === "key" ? rest[0] : "list";
    const cfg = loadConfig();
    if (mode === "list" || !mode) {
      const stored = Object.keys(cfg.providers).filter((id) => cfg.providers[id]?.apiKey || process.env[presetFor(id).envKey]);
      if (stored.length === 0) {
        process.stdout.write("no API keys are stored. run: zeprh setup\n");
        return;
      }
      for (const id of stored) {
        const preset = presetFor(id);
        const entry = cfg.providers[id] ?? {};
        const src = entry.apiKey ? "config" : process.env[preset.envKey] ? "environment" : "stored";
        process.stdout.write(`${id.padEnd(14)}${src.padEnd(14)}${entry.model ?? preset.defaultModel ?? ""}\n`);
      }
      return;
    }
    if (mode === "clear") {
      const target = rest[1];
      if (!target) fail("usage: zeprh provider key clear <provider>");
      const cfg2 = loadConfig();
      if (!cfg2.providers[target]) fail(`no stored configuration for provider '${target}'`);
      delete cfg2.providers[target];
      if (cfg2.provider === target) delete cfg2.provider;
      saveConfig(cfg2);
      process.stdout.write(`cleared stored key for ${target}\n`);
      return;
    }
    fail(`unknown provider action '${mode}'. use list or clear`);
  }
  fail(`unknown provider action '${sub}'. use: zeprh provider key list | clear <provider>`);
}

function jobsCommand(): void {
  const dir = paths.jobs();
  let files: string[] = [];
  try {
    files = fs.readdirSync(dir);
  } catch {
    files = [];
  }
  const rows = files
    .filter((f) => f.endsWith(".log"))
    .map((f) => {
      const abs = path.join(dir, f);
      const st = fs.statSync(abs);
      const m = f.match(/^(\d+)-(\d+)\.log$/);
      return { pid: m ? Number(m[1]) || 0 : 0, id: m ? m[2] : f, abs, size: st.size, mtime: st.mtimeMs };
    })
    .sort((a, b) => b.mtime - a.mtime);
  if (rows.length === 0) {
    process.stdout.write("no background job logs\n");
    return;
  }
  for (const r of rows.slice(0, 20)) {
    const age = Math.round((Date.now() - r.mtime) / 1000);
    const ageStr = age < 60 ? `${age}s` : age < 3600 ? `${Math.round(age / 60)}m` : `${Math.round(age / 3600)}h`;
    process.stdout.write(`job ${r.id.padEnd(4)}pid ${String(r.pid).padEnd(7)}${ageStr.padEnd(6)}${(r.size / 1024).toFixed(1)}KB  ${path.basename(r.abs)}\n`);
  }
}

function docsCommand(): void {
  const docs = [
    "# Zeprh reference",
    "",
    "## Install",
    "    ./install.sh",
    "",
    "## Usage",
    "    cd my-project && zeprh",
    "    zeprh run 'fix the failing test'",
    "    zeprh -c            continue last session",
    "    zeprh sessions      list saved sessions",
    "    zeprh mcp add files npx -y @modelcontextprotocol/server-filesystem /path",
    "",
    "## Slash commands",
    "    /help /clear /model /provider /mode /compact /sessions /cost /tools /mcp /init /undo /diff /export /config /exit",
    "",
    "## Permission modes",
    "    ask   every edit and shell command needs approval",
    "    edit  in-project edits are automatic, shell still asks",
    "    plan  read-only, the agent proposes a plan",
    "    auto  everything is automatic (same as --yolo)",
    "",
    "## Config",
    "    All config is stored in ~/.zeprh/config.json (owner-only permissions).",
    "    Run zeprh setup to choose a provider, paste a key and pick a model.",
  ];
  const out = path.join(process.cwd(), "ZEPRH_DOCS.md");
  fs.writeFileSync(out, docs.join("\n") + "\n");
  process.stdout.write(`wrote ${homeRel(out)}\n`);
}


function mcpCommand(args: string[], flags: Map<string, string | true>): void {
  const cfg = loadConfig();
  const [action, name, ...rest] = args;
  if (action === 'list' || !action) {
    const entries = Object.entries(cfg.mcp);
    if (entries.length === 0) {
      process.stdout.write(`no MCP servers. add one: zeprh mcp add <name> <command> [args]\n`);
      return;
    }
    for (const [n, s] of entries) process.stdout.write(`${n.padEnd(18)}${s.url ? s.url : [s.command, ...(s.args ?? [])].join(' ')}\n`);
    return;
  }
  if (action === 'add') {
    if (!name) fail('usage: zeprh mcp add <name> <command> [args...]  or  zeprh mcp add <name> --url <url>');
    const entry: McpServerConfig = {};
    const url = flags.get('url');
    if (typeof url === 'string') entry.url = url;
    else {
      if (rest.length === 0) fail('give a command to run, or pass --url');
      entry.command = rest[0];
      entry.args = rest.slice(1);
    }
    cfg.mcp[name] = entry;
    saveConfig(cfg);
    process.stdout.write(`added MCP server ${name}\n`);
    return;
  }
  if (action === 'remove' || action === 'rm') {
    if (!name || !cfg.mcp[name]) fail(`no MCP server named '${name ?? ''}'`);
    delete cfg.mcp[name];
    saveConfig(cfg);
    process.stdout.write(`removed ${name}\n`);
    return;
  }
  fail(`unknown mcp action '${action}'. use add, list or remove`);
}

function restoreTerminal(): void {
  input.stop();
  screen.raw('\x1b[?25h\x1b[0m');
}

async function main(): Promise<void> {
  const { positional, flags } = parse(process.argv.slice(2));
  if (flags.get('version')) {
    process.stdout.write(`zeprh ${__VERSION__}\n`);
    return;
  }
  if (flags.get('help') || positional[0] === 'help') {
    process.stdout.write(HELP);
    return;
  }

  const sub = positional[0];

  if (sub === 'mcp') return mcpCommand(positional.slice(1), flags);

 if (sub === 'sessions') return sessionsCommand(positional.slice(1), flags);

 if (sub === 'provider') return providerCommand(positional.slice(1));

  if (sub === 'jobs') return jobsCommand();

  if (sub === 'docs') return docsCommand();

 if (sub === 'setup') {
    if (!input.interactive) fail('setup needs an interactive terminal');
    input.start();
    const ok = await runSetup(loadConfig());
    restoreTerminal();
    process.exit(ok ? 0 : 1);
  }

  const headless = sub === 'run' || flags.get('print') === true;
  const promptWords = sub === 'run' ? positional.slice(1) : positional;

  if (headless) {
    let prompt = promptWords.join(' ').trim();
    const piped = await readStdin(prompt ? 400 : 0);
    if (piped.trim()) prompt = prompt ? `${prompt}\n\n<stdin>\n${piped.trim()}\n</stdin>` : piped.trim();
    if (!prompt) fail('nothing to do. usage: zeprh run "your task"');
    const app = new App(appOptions(flags));
    app.perms.interactive = false;
    try {
      await app.init(false);
    } catch (e) {
      fail(errMsg(e));
    }
    const json = flags.get('json') === true;
    const sink = new PlainSink({ stream: !json, verbose: flags.get('verbose') === true });
    process.exitCode = await runHeadless(app, prompt, { json, verbose: flags.get('verbose') === true }, sink);
    return;
  }

  if (!input.interactive) fail('zeprh needs an interactive terminal. for scripts use: zeprh run "your task"');
  const app = new App(appOptions(flags));
  input.start();
  process.on('exit', restoreTerminal);
  process.on('SIGTERM', () => {
    app.shutdown();
    process.exit(143);
  });
process.on('SIGINT', () => {
  if (app.exitRequested) return;
  app.exitRequested = true;
  app.shutdown();
  restoreTerminal();
  process.exit(0);
});
  process.on('uncaughtException', (e) => {
    restoreTerminal();
    process.stderr.write(`\n${c.rust('fatal')} ${e.stack ?? e.message}\n`);
    process.exit(1);
  });
  try {
    await app.init(true);
    await app.repl(promptWords.length ? promptWords.join(' ') : undefined);
  } catch (e) {
    restoreTerminal();
    process.stderr.write(`${c.rust('error')} ${errMsg(e)}\n`);
    process.exitCode = 1;
    return;
  }
  app.shutdown();
  screen.line();
  screen.line(` ${c.faint('session ' + app.session.id + '  ·  resume with: zeprh -r ' + app.session.id.slice(0, 8))}`);
  process.exit(0);
}

main().catch((e) => {
  restoreTerminal();
  process.stderr.write(`${c.rust('fatal')} ${e instanceof Error ? (e.stack ?? e.message) : String(e)}\n`);
  process.exit(1);
});
