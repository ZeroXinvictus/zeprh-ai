import { saveConfig, paths, type Config, type ProviderEntry } from '../config.js';
import { PRESETS, createProvider, presetFor } from '../providers/index.js';
import { choose, editor } from '../ui/editor.js';
import { screen } from '../ui/screen.js';
import { c, palette } from '../ui/theme.js';
import { errMsg, homeRel } from '../util.js';

async function ask(label: string, hint: string, placeholder: string, initial?: string, mask = false): Promise<string> {
  screen.line();
  screen.line(` ${c.bold(c.bone(label))}${hint ? '  ' + c.faint(hint) : ''}`);
  const value = await editor.readLine({ glyph: '›', placeholder, initial, mask });
  return (value ?? '').trim();
}

export async function runSetup(cfg: Config): Promise<boolean> {
  screen.line();
  screen.line(` ${c.bold(c.ember('zeprh'))} ${c.ash('setup')}`);
  screen.line(` ${c.faint('pick a provider, paste a key, choose a model')}`);
  screen.line();

  const current = Math.max(0, PRESETS.findIndex((p) => p.id === cfg.provider));
  const id = await choose<string>({
    title: 'provider',
    layout: 'column',
    initial: current,
    options: PRESETS.map((p) => ({ value: p.id, label: p.label, hint: p.hint })),
  });
  const preset = presetFor(id);
  const entry: ProviderEntry = { ...(cfg.providers[id] ?? {}) };

  if (id === 'custom') {
    const url = await ask('Base URL', 'OpenAI compatible, ending in /v1', 'https://host.example/v1', entry.baseUrl);
    if (!url) return false;
    entry.baseUrl = url;
  }

  const fromEnv = process.env[preset.envKey];
  if (preset.needsKey || id === 'custom') {
    if (fromEnv) {
      screen.line();
      screen.line(` ${c.moss('●')} ${c.bone(`found ${preset.envKey} in the environment`)}`);
    } else if (!entry.apiKey || (await keepKey())) {
      const key = await ask(`${preset.label} API key`, 'saved owner-only on this machine', id === 'custom' ? 'leave empty if the server needs no key' : 'paste your key', undefined, true);
      if (!key && preset.needsKey) return false;
      if (key) entry.apiKey = key;
    }
  }

  if (preset.models.length) {
    const own = '\u0000own';
    const start = Math.max(0, preset.models.indexOf(entry.model ?? preset.defaultModel));
    const picked = await choose<string>({
      title: 'model',
      layout: 'column',
      initial: start,
      options: [...preset.models.map((m) => ({ value: m, label: m })), { value: own, label: 'other', hint: 'type a model name' }],
    });
    entry.model = picked === own ? await ask('Model name', '', 'model id', entry.model) : picked;
  } else {
    entry.model = await ask('Model name', '', 'model id', entry.model);
  }
  if (!entry.model) return false;

  const trial: Config = { ...cfg, provider: id, providers: { ...cfg.providers, [id]: entry } };
  screen.line();
  screen.spinner.start('testing connection');
  let failure = '';
  try {
    const r = createProvider(trial, id, entry.model);
    await r.provider.chat(
      {
        model: r.model,
        system: 'Reply with the single word ok.',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'ping' }] }],
        tools: [],
        maxTokens: 16,
        signal: AbortSignal.timeout(30000),
      },
      { onText: () => undefined },
    );
  } catch (e) {
    failure = errMsg(e);
  }
  screen.spinner.stop();

  if (failure) {
    screen.line(` ${c.rust('×')} ${c.rust('connection failed')} ${c.ash(failure.slice(0, 200))}`);
    const next = await choose<string>({
      title: 'what now',
      layout: 'column',
      tone: palette.rust,
      options: [
        { value: 'keep', label: 'save anyway' },
        { value: 'cancel', label: 'cancel' },
      ],
    });
    if (next === 'cancel') return false;
  } else {
    screen.line(` ${c.moss('●')} ${c.bone('connected')} ${c.ash(`${preset.label} / ${entry.model}`)}`);
  }

  cfg.provider = id;
  cfg.providers[id] = entry;
  saveConfig(cfg);
  screen.line(` ${c.faint('saved to ' + homeRel(paths.config()))}`);
  return true;
}

async function keepKey(): Promise<boolean> {
  const choice = await choose<string>({
    title: 'api key',
    layout: 'row',
    options: [
      { value: 'keep', label: 'keep saved key', key: 'k' },
      { value: 'new', label: 'enter a new one', key: 'n' },
    ],
    escape: 'keep',
  });
  return choice === 'new';
}
