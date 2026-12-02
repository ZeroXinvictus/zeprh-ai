import { bashTool, jobTool } from './bash.js';
import { editTool } from './edit.js';
import { lsTool } from './ls.js';
import { askTool, taskTool, todoTool } from './meta.js';
import { readTool } from './read.js';
import { globTool, grepTool } from './search.js';
import { ocrTool, searchTool } from './apilx.js';
import { fetchTool } from './web.js';
import { diagnosticsTool } from './diagnostics.js';
import { patchTool } from './patch.js';
import { planTool, diffTool } from './agent.js';
import { browserTool } from './browser.js';
import { skillTool } from './skill.js';
import { writeTool } from './write.js';
import type { ToolSpec } from '../types.js';
import type { Tool } from './types.js';

export function coreTools(): Tool[] {
return [readTool, grepTool, globTool, lsTool, editTool, writeTool, patchTool, diffTool, diagnosticsTool, bashTool, jobTool, fetchTool, searchTool, ocrTool, browserTool, planTool, skillTool, todoTool, askTool, taskTool];
}

export const EXPLORE_TOOLS = new Set(['read', 'grep', 'glob', 'ls', 'webfetch', 'websearch', 'ocr', 'diagnostics', 'browser']);
export const BLOCKED_FOR_GENERAL = new Set(['task', 'ask', 'todo']);

export function toSpecs(tools: Tool[]): ToolSpec[] {
return tools.map((t) => ({ name: t.name, description: t.description, schema: t.schema }));
}
