import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Mode } from './types.js';

export interface McpServerConfig {
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  disabled?: boolean;
}

export interface ProviderEntry {
  apiKey?: string;
  baseUrl?: string;
  model?: string;
}

export interface Config {
  provider?: string;
  providers: Record<string, ProviderEntry>;
  mode: Mode;
  mcp: Record<string, McpServerConfig>;
  permissions: { allow: string[]; deny: string[] };
  contextWindow?: number;
  maxTurns: number;
}

export function homeDir(): string {
  return process.env.ZEPRH_HOME || path.join(os.homedir(), '.zeprh');
}

export const paths = {
  config: () => path.join(homeDir(), 'config.json'),
  sessions: () => path.join(homeDir(), 'sessions'),
  history: () => path.join(homeDir(), 'history.jsonl'),
  jobs: () => path.join(homeDir(), 'jobs'),
  instructions: () => path.join(homeDir(), 'ZEPRH.md'),
};

function defaults(): Config {
  return {
    providers: {},
    mode: 'ask',
    mcp: {},
    permissions: { allow: [], deny: [] },
    maxTurns: 80,
  };
}

export function loadConfig(): Config {
  const base = defaults();
  try {
    const raw = JSON.parse(fs.readFileSync(paths.config(), 'utf8')) as Partial<Config>;
    return {
      provider: raw.provider,
      providers: raw.providers ?? base.providers,
      mode: raw.mode ?? base.mode,
      mcp: raw.mcp ?? base.mcp,
      permissions: {
        allow: raw.permissions?.allow ?? [],
        deny: raw.permissions?.deny ?? [],
      },
      contextWindow: raw.contextWindow,
      maxTurns: raw.maxTurns ?? base.maxTurns,
    };
  } catch {
    return base;
  }
}

export function saveConfig(cfg: Config): void {
  fs.mkdirSync(homeDir(), { recursive: true });
  const file = paths.config();
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(tmp, file);
}
