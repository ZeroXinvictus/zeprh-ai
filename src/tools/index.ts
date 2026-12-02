import { bashTool, jobTool } from './bash.js';
import { editTool } from './edit.js';
import { lsTool } from './ls.js';
import { askTool, taskTool, todoTool } from './meta.js';
import { readTool } from './read.js';
import { globTool, grepTool } from './search.js';
import { fetchTool } from './web.js';
import { webSearchTool } from './websearch.js';
import { viewImageTool } from './view-image.js';
import { notebookTool } from './notebook.js';
import { imageGenTool } from './image-gen.js';
import { codeSearchTool } from './codesearch.js';
import { diagnosticsTool } from './diagnostics.js';
import { patchTool } from './patch.js';
import { planTool, diffTool } from './agent.js';
import { skillTool } from './skill.js';
import { writeTool } from './write.js';
import type { ToolSpec } from '../types.js';
import type { Tool } from './types.js';

export function coreTools(): Tool[] {
return [readTool, grepTool, globTool, lsTool, editTool, writeTool, patchTool, diffTool, diagnosticsTool, bashTool, jobTool, fetchTool, webSearchTool, viewImageTool, notebookTool, imageGenTool, codeSearchTool, planTool, skillTool, todoTool, askTool, taskTool];
}

export const EXPLORE_TOOLS = new Set(['read', 'grep', 'glob', 'ls', 'webfetch', 'websearch', 'code_search', 'view_image', 'diagnostics']);
export const BLOCKED_FOR_GENERAL = new Set(['task', 'ask', 'todo']);

export function toSpecs(tools: Tool[]): ToolSpec[] {
return tools.map((t) => ({ name: t.name, description: t.description, schema: t.schema }));
}
