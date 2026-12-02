import type { Config } from '../config.js';
import type { Provider } from '../types.js';
import { AnthropicProvider } from './anthropic.js';
import { OpenAIProvider } from './openai.js';

export interface Preset {
  id: string;
  label: string;
  hint: string;
  kind: 'anthropic' | 'openai';
  baseUrl: string;
  envKey: string;
  needsKey: boolean;
  defaultModel: string;
  models: string[];
  contextWindow: number;
}

export const PRESETS: Preset[] = [
  {
    id: 'anthropic',
    label: 'Anthropic',
    hint: 'Claude models, native API',
    kind: 'anthropic',
    baseUrl: 'https://api.anthropic.com',
    envKey: 'ANTHROPIC_API_KEY',
    needsKey: true,
    defaultModel: 'claude-sonnet-5-5',
    models: ['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-5-5'],
    contextWindow: 200000,
  },
  {
    id: 'openai',
    label: 'OpenAI',
    hint: 'GPT models',
    kind: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    envKey: 'OPENAI_API_KEY',
    needsKey: true,
    defaultModel: 'gpt-5',
    models: ['gpt-5', 'gpt-5-mini', 'gpt-4.1'],
    contextWindow: 400000,
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    hint: 'one key, hundreds of models',
    kind: 'openai',
    baseUrl: 'https://openrouter.ai/api/v1',
    envKey: 'OPENROUTER_API_KEY',
    needsKey: true,
    defaultModel: 'anthropic/claude-sonnet-4.5',
    models: ['anthropic/claude-sonnet-4.5', 'openai/gpt-5', 'google/gemini-2.5-pro', 'deepseek/deepseek-chat'],
    contextWindow: 200000,
  },
  {
    id: 'gemini',
    label: 'Google Gemini',
    hint: 'OpenAI compatible endpoint',
    kind: 'openai',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    envKey: 'GEMINI_API_KEY',
    needsKey: true,
    defaultModel: 'gemini-2.5-pro',
    models: ['gemini-2.5-pro', 'gemini-2.5-flash'],
    contextWindow: 1000000,
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    hint: 'low cost coding models',
    kind: 'openai',
    baseUrl: 'https://api.deepseek.com/v1',
    envKey: 'DEEPSEEK_API_KEY',
    needsKey: true,
    defaultModel: 'deepseek-chat',
    models: ['deepseek-chat', 'deepseek-reasoner'],
    contextWindow: 128000,
  },
  {
    id: 'groq',
    label: 'Groq',
    hint: 'fast open models',
    kind: 'openai',
    baseUrl: 'https://api.groq.com/openai/v1',
    envKey: 'GROQ_API_KEY',
    needsKey: true,
    defaultModel: 'llama-3.3-70b-versatile',
    models: ['llama-3.3-70b-versatile'],
    contextWindow: 128000,
  },
  {
    id: 'ollama',
    label: 'Ollama',
    hint: 'local models, no key',
    kind: 'openai',
    baseUrl: 'http://localhost:11434/v1',
    envKey: 'OLLAMA_API_KEY',
    needsKey: false,
    defaultModel: 'qwen2.5-coder',
    models: ['qwen2.5-coder', 'llama3.1'],
    contextWindow: 32000,
  },
  {
    id: 'custom',
    label: 'Custom endpoint',
    hint: 'any OpenAI compatible server',
    kind: 'openai',
    baseUrl: '',
    envKey: 'ZEPRH_API_KEY',
    needsKey: false,
    defaultModel: '',
    models: [],
    contextWindow: 128000,
  },
];

export function presetFor(id: string): Preset {
  return PRESETS.find((p) => p.id === id) ?? PRESETS[PRESETS.length - 1]!;
}

export interface Resolved {
  provider: Provider;
  preset: Preset;
  model: string;
  baseUrl: string;
}

export function resolveKey(cfg: Config, id: string): string | undefined {
  const preset = presetFor(id);
  return process.env[preset.envKey] || cfg.providers[id]?.apiKey || undefined;
}

export function isConfigured(cfg: Config, id: string | undefined): boolean {
  if (!id) return false;
  const preset = presetFor(id);
  if (id === 'custom') return !!(cfg.providers.custom?.baseUrl || process.env.ZEPRH_BASE_URL) && !!(cfg.providers.custom?.model || process.env.ZEPRH_MODEL);
  return !preset.needsKey || !!resolveKey(cfg, id);
}

export function createProvider(cfg: Config, id: string, modelOverride?: string): Resolved {
  const preset = presetFor(id);
  const entry = cfg.providers[id] ?? {};
  const model = modelOverride || process.env.ZEPRH_MODEL || entry.model || preset.defaultModel;
  const baseUrl = process.env.ZEPRH_BASE_URL || entry.baseUrl || preset.baseUrl;
  const key = resolveKey(cfg, id);
  if (preset.needsKey && !key) throw new Error(`no API key for ${preset.label}. Set ${preset.envKey} or run: zeprh setup`);
  if (!baseUrl) throw new Error('no base URL configured. Run: zeprh setup');
  if (!model) throw new Error('no model configured. Run: zeprh setup, or pass --model');
  const provider: Provider = preset.kind === 'anthropic' ? new AnthropicProvider(key!, baseUrl) : new OpenAIProvider(id, key, baseUrl);
  return { provider, preset, model, baseUrl };
}

export function contextWindowFor(cfg: Config, preset: Preset, model: string): number {
  if (cfg.contextWindow) return cfg.contextWindow;
  const m = model.toLowerCase();
  if (m.includes('claude')) return 200000;
  if (m.includes('gemini')) return 1000000;
  if (m.includes('gpt-5')) return 400000;
  if (m.includes('gpt-4.1')) return 1000000;
  return preset.contextWindow;
}
