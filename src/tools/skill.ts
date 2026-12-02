import { skillBody, loadSkills } from '../core/skills.js';
import { ToolError, reqStr } from './util.js';
import type { Tool } from './types.js';

export const skillTool: Tool = {
  name: 'skill',
  label: 'skill',
  description:
    'Load a skill (a focused capability bundle) into the working context by name. The available skills and their descriptions are listed in your system prompt. ' +
    'Pass the exact skill name. Returns the full skill instructions to follow for the current task.',
  schema: {
    type: 'object',
    properties: {
      name: { type: 'string', description: 'The skill name to load' },
    },
    required: ['name'],
  },
  access: () => ({ kind: 'meta', subject: 'skill' }),
  describe: (input) => reqStr(input, 'name'),
  parallel: () => true,
  async run(input, ctx) {
    const name = reqStr(input, 'name');
    const body = skillBody(ctx.state.cwd, name);
    if (!body) {
      const available = loadSkills(ctx.state.cwd).map((s) => s.name);
      throw new ToolError(`unknown skill '${name}'. available: ${available.length ? available.join(', ') : 'none (create one in .zeprh/skills or ~/.zeprh/skills)'}`);
    }
    return { text: `# Skill: ${name}\n${body}`, summary: `loaded ${name}`, meta: `skill · ${name}` };
  },
};
