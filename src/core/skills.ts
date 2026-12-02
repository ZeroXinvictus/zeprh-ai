import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { homeDir } from '../config.js';

export interface Skill {
  name: string;
  description: string;
  body: string;
  source: string;
}

const FRONTMATTER = /^---\s*([\s\S]*?)\s*---\s*/;
const MAX_BODY = 12_000;

function readSkill(dir: string): Skill | null {
  const candidates = ['SKILL.md', 'skill.md', 'README.md'];
  for (const name of candidates) {
    const file = path.join(dir, name);
    if (fs.existsSync(file)) return parse(file, path.basename(dir));
  }
  return null;
}

function parse(file: string, fallback: string): Skill | null {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  let description = '';
  let body = text;
  const fm = FRONTMATTER.exec(text);
  if (fm) {
    const lines = fm[1]!.split('\n');
    for (let i = 0; i < lines.length; i++) {
      const m = /^description:\s*(.+)$/.exec(lines[i]!.trim());
      if (m) description = m[1]!.replace(/^["']|["']$/g, '').trim();
    }
    body = text.slice(fm[0].length);
  }
  const desc = description || firstNonEmpty(body);
  return { name: fallback, description: desc, body: body.trim().slice(0, MAX_BODY), source: file };
}

function firstNonEmpty(text: string): string {
  for (const line of text.split('\n')) {
    const t = line.trim();
    if (t && !t.startsWith('#')) return t;
  }
  return text.trim().split('\n')[0]?.replace(/^#+\s*/, '').trim() ?? '';
}

export function loadSkills(cwd: string): Skill[] {
  const seen = new Map<string, Skill>();
  const userDir = path.join(homeDir(), 'skills');
  const projectDir = path.join(cwd, '.zeprh', 'skills');
  for (const dir of [projectDir, userDir]) {
    if (!fs.existsSync(dir)) continue;
    let entries: string[];
    try {
      entries = fs.readdirSync(dir);
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry);
      let st;
      try {
        st = fs.statSync(full);
      } catch {
        continue;
      }
      if (!st.isDirectory() && entry.toLowerCase().endsWith('.md')) {
        const s = parse(full, entry.replace(/\.md$/i, ''));
        if (s) seen.set(s.name, s);
        continue;
      }
      if (!st.isDirectory()) continue;
      const s = readSkill(full);
      if (s) seen.set(s.name, s);
    }
  }
  return [...seen.values()].sort((a, b) => a.name.localeCompare(b.name));
}

export function skillIndex(cwd: string): string {
  const skills = loadSkills(cwd);
  if (skills.length === 0) return '';
  const lines = skills.map((s) => `- ${s.name}: ${s.description}`);
  return `# Available skills\nSkills are focused capability bundles. Load a skill when the task matches its description by passing its name to the skill tool.\n${lines.join('\n')}`;
}

export function skillBody(cwd: string, name: string): string | null {
  const s = loadSkills(cwd).find((x) => x.name === name);
  return s ? s.body : null;
}
