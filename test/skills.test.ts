import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadSkills, skillBody, skillIndex } from '../src/core/skills.js';
import { skillTool } from '../src/tools/skill.js';

test('skill discovery from user and project dirs', () => {
 const home = process.env.ZEPRH_HOME;
 process.env.ZEPRH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'zeprh-home-'));
 const userDir = path.join(process.env.ZEPRH_HOME, 'skills', 'demo');
 fs.mkdirSync(userDir, { recursive: true });
 fs.writeFileSync(path.join(userDir, 'SKILL.md'), '---\ndescription: demo skill\n---\nDo the demo thing.\n');
 const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'zeprh-cwd-'));
 const projDir = path.join(cwd, '.zeprh', 'skills', 'proj');
 fs.mkdirSync(projDir, { recursive: true });
 fs.writeFileSync(path.join(projDir, 'SKILL.md'), 'project skill\n');
 const skills = loadSkills(cwd);
 const names = skills.map((s) => s.name);
 assert.ok(names.includes('demo'), 'user skill discovered');
 assert.ok(names.includes('proj'), 'project skill discovered');
 const demo = skills.find((s) => s.name === 'demo')!;
 assert.equal(demo.description, 'demo skill');
 assert.match(demo.body, /Do the demo thing/);
 process.env.ZEPRH_HOME = home ?? '';
});

test('skill tool loads a known skill and rejects an unknown one', async () => {
 const home = process.env.ZEPRH_HOME;
 process.env.ZEPRH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'zeprh-home2-'));
 const userDir = path.join(process.env.ZEPRH_HOME, 'skills', 'known');
 fs.mkdirSync(userDir, { recursive: true });
 fs.writeFileSync(path.join(userDir, 'SKILL.md'), 'the body\n');
 const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'zeprh-cwd2-'));
 const ctx = { state: { cwd, resolve: (p: string) => p, inside: () => true }, signal: AbortSignal.timeout(5000), sink: {} as never } as never;
 const out = await skillTool.run({ name: 'known' }, ctx);
 assert.match(out.text ?? '', /the body/);
 let threw = false;
 try {
 await skillTool.run({ name: 'nope' }, ctx);
 } catch {
 threw = true;
 }
 assert.ok(threw, 'unknown skill should throw');
 process.env.ZEPRH_HOME = home ?? '';
});

test('skillIndex renders when skills exist and is empty otherwise', () => {
 const home = process.env.ZEPRH_HOME;
 process.env.ZEPRH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'zeprh-home3-'));
 const emptyCwd = fs.mkdtempSync(path.join(os.tmpdir(), 'zeprh-cwd3-'));
 assert.equal(skillIndex(emptyCwd), '');
 const userDir = path.join(process.env.ZEPRH_HOME, 'skills', 'one');
 fs.mkdirSync(userDir, { recursive: true });
 fs.writeFileSync(path.join(userDir, 'SKILL.md'), '---\ndescription: one\n---\nbody\n');
 assert.match(skillIndex(emptyCwd), /one/);
 process.env.ZEPRH_HOME = home ?? '';
});

test('skillBody returns null for unknown names', () => {
 const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'zeprh-cwd4-'));
 assert.equal(skillBody(cwd, 'definitely-not-there'), null);
});
