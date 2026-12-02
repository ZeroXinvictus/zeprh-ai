import type { Block, ChatResult, Message, Provider, ToolResultBlock, ToolUseBlock, Usage } from '../types.js';
import type { Tool, ToolContext, SubRequest } from '../tools/types.js';
import { BLOCKED_FOR_GENERAL, EXPLORE_TOOLS, toSpecs } from '../tools/index.js';
import { ToolError, clipMiddle } from '../tools/util.js';
import { ProviderError } from '../providers/http.js';
import { abortError, errMsg, isAbort, oneLine } from '../util.js';
import type { Permissions } from './permissions.js';
import type { Sink } from './sink.js';
import type { RunState } from './state.js';

export interface LoopEnv {
  provider: Provider;
  model: string;
  maxTokens: number;
  system: () => string;
  subSystem?: (kind: 'explore' | 'general') => string;
  tools: Tool[];
  messages: Message[];
  state: RunState;
  perms: Permissions;
  sink: Sink;
  signal: AbortSignal;
  maxTurns: number;
  onUsage?: (usage: Usage) => void;
  beforeRequest?: () => Promise<void>;
  compact?: () => Promise<boolean>;
  allowSubagents: boolean;
}

export interface LoopResult {
  text: string;
  turns: number;
  calls: number;
}

export function repairHistory(messages: Message[]): void {
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i]!;
    if (m.role !== 'assistant') continue;
    const uses = m.content.filter((b): b is ToolUseBlock => b.type === 'tool_use');
    if (uses.length === 0) continue;
    const next = messages[i + 1];
    const have = new Set<string>();
    if (next && next.role === 'user') for (const b of next.content) if (b.type === 'tool_result') have.add(b.toolUseId);
    const missing = uses.filter((u) => !have.has(u.id));
    if (missing.length === 0) continue;
    const fill: ToolResultBlock[] = missing.map((u) => ({ type: 'tool_result', toolUseId: u.id, content: 'interrupted before the tool finished', isError: true }));
    if (next && next.role === 'user') next.content.unshift(...fill);
    else messages.splice(i + 1, 0, { role: 'user', content: fill });
  }
}

function interrupted(u: ToolUseBlock): ToolResultBlock {
  return { type: 'tool_result', toolUseId: u.id, content: 'interrupted by the user before this tool ran', isError: true };
}

async function execOne(env: LoopEnv, call: ToolUseBlock): Promise<ToolResultBlock> {
  let started = Date.now();
  const tool = env.tools.find((t) => t.name === call.name);
  const result = (content: string, isError = false): ToolResultBlock => ({ type: 'tool_result', toolUseId: call.id, content, isError });
  if (!tool) {
    env.sink.tool({ call, label: call.name, kind: 'meta', detail: '', summary: 'unknown tool', isError: true, ms: 0 });
    return result(`unknown tool '${call.name}'. Available tools: ${env.tools.map((t) => t.name).join(', ')}`, true);
  }
  if (call.parseError) {
    env.sink.tool({ call, label: tool.label, kind: 'meta', detail: '', summary: 'bad arguments', isError: true, ms: 0 });
    return result(`${call.parseError}. Send the call again with valid JSON arguments.`, true);
  }
  let detail = '';
  let access;
  try {
    detail = tool.describe(call.input, env.state);
    access = tool.access(call.input, env.state);
  } catch (e) {
    env.sink.tool({ call, label: tool.label, kind: 'meta', detail, summary: 'bad arguments', isError: true, ms: 0 });
    return result(errMsg(e), true);
  }
  const decision = env.perms.decide(tool, access);
  if (decision.action === 'deny') {
    env.sink.tool({ call, label: tool.label, kind: access.kind, detail, summary: 'not allowed', isError: true, ms: 0 });
    return result(`not allowed: ${decision.reason}`, true);
  }
  let asked = false;
  if (decision.action === 'ask') {
    asked = true;
    env.sink.status(null);
    let preview: string[] | null = null;
    try {
      preview = (await tool.preview?.(call.input, env.state)) ?? null;
    } catch {
      preview = null;
    }
    const verdict = await env.sink.confirm({ label: tool.label, kind: access.kind, detail, subject: access.subject, outside: access.outside, preview });
    if (env.signal.aborted) return interrupted(call);
    if (verdict === 'deny') {
      env.sink.tool({ call, label: tool.label, kind: access.kind, detail, summary: 'denied', isError: true, ms: 0 });
      return result('the user declined this action. Do not retry it unchanged; ask what they would prefer or take a different approach.', true);
    }
    if (verdict === 'always') env.perms.remember(tool, access, env.state.cwd);
  }
  started = Date.now();
  env.sink.status(`${tool.label} ${oneLine(detail, 60)}`);
  const ctx: ToolContext = {
    state: env.state,
    signal: env.signal,
    sink: env.sink,
    depth: env.sink.depth,
    progress: (line) => env.sink.status(`${tool.label} ${oneLine(line, 70)}`),
    subagent: env.allowSubagents ? makeSubagent(env) : undefined,
  };
  try {
    const out = await tool.run(call.input, ctx);
    const elapsed = Date.now() - started;
    env.sink.tool({
      call,
      label: tool.label,
      kind: access.kind,
      detail,
      summary: out.summary,
      meta: out.meta,
      body: asked && access.kind === 'edit' ? undefined : out.body,
      isError: out.isError,
      ms: elapsed,
    });
    return result(clipMiddle(out.text, 60_000), out.isError === true);
  } catch (e) {
    if (isAbort(e) || env.signal.aborted) return interrupted(call);
    const msg = e instanceof ToolError ? e.message : `unexpected error: ${errMsg(e)}`;
    env.sink.tool({ call, label: tool.label, kind: access.kind, detail, summary: oneLine(msg, 70), isError: true, ms: Date.now() - started });
    return result(msg, true);
  }
}

async function runTools(env: LoopEnv, uses: ToolUseBlock[]): Promise<ToolResultBlock[]> {
  const groups: Array<{ parallel: boolean; calls: ToolUseBlock[] }> = [];
  for (const u of uses) {
    const tool = env.tools.find((t) => t.name === u.name);
    let parallel = false;
    try {
      parallel = !!tool && !u.parseError && !!tool.parallel?.(u.input);
    } catch {
      parallel = false;
    }
    const last = groups[groups.length - 1];
    if (parallel && last?.parallel) last.calls.push(u);
    else groups.push({ parallel, calls: [u] });
  }
  const out: ToolResultBlock[] = [];
  for (const g of groups) {
    if (env.signal.aborted) {
      for (const u of g.calls) out.push(interrupted(u));
      continue;
    }
    if (g.parallel && g.calls.length > 1) {
      env.sink.status(`running ${g.calls.length} tools`);
      out.push(...(await Promise.all(g.calls.map((c) => execOne(env, c)))));
    } else {
      for (const u of g.calls) out.push(env.signal.aborted ? interrupted(u) : await execOne(env, u));
    }
  }
  return out;
}

export function makeSubagent(env: LoopEnv): (req: SubRequest) => Promise<{ text: string; calls: number }> {
  return async (req) => {
    const sink = env.sink.child(req.label);
    const tools = req.kind === 'explore' ? env.tools.filter((t) => EXPLORE_TOOLS.has(t.name)) : env.tools.filter((t) => !BLOCKED_FOR_GENERAL.has(t.name));
    const messages: Message[] = [{ role: 'user', content: [{ type: 'text', text: req.prompt }] }];
    const res = await runLoop({
      ...env,
      sink,
      tools,
      messages,
      system: () => (env.subSystem ? env.subSystem(req.kind) : env.system()),
      maxTurns: 40,
      allowSubagents: false,
      onUsage: undefined,
      beforeRequest: undefined,
      compact: undefined,
    });
    return { text: res.text || '(the sub-agent finished without writing a report)', calls: res.calls };
  };
}

export async function runLoop(env: LoopEnv): Promise<LoopResult> {
  const specs = toSpecs(env.tools);
  let turns = 0;
  let calls = 0;
  let finalText = '';
  let compacted = false;
  while (turns < env.maxTurns) {
    if (env.signal.aborted) throw abortError();
    if (env.beforeRequest) await env.beforeRequest();
    repairHistory(env.messages);
    turns++;
 if (turns > 1) env.sink.notice(`turn ${turns}`, 'info');
    env.sink.status('thinking');
    let result: ChatResult;
    try {
      result = await env.provider.chat(
        { model: env.model, system: env.system(), messages: env.messages, tools: specs, maxTokens: env.maxTokens, signal: env.signal },
        {
          onText: (delta) => {
            env.sink.status('writing');
            env.sink.text(delta);
          },
          onRetry: (info) => env.sink.notice(`${info.reason}, retrying in ${Math.round(info.waitMs / 1000)}s (attempt ${info.attempt})`, 'warn'),
        },
      );
    } catch (e) {
      env.sink.textEnd();
      if (e instanceof ProviderError && e.contextOverflow && env.compact && !compacted) {
        compacted = true;
        turns--;
        if (await env.compact()) continue;
      }
      throw e;
    }
    env.sink.textEnd();
    env.onUsage?.(result.usage);
 env.sink.usage(result.usage);
    const content: Block[] = result.content.filter((b) => b.type !== 'text' || b.text.trim() !== '');
    if (content.length === 0) {
      env.sink.notice('the model returned an empty reply', 'warn');
      break;
    }
    env.messages.push({ role: 'assistant', content });
    const text = content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n').trim();
    if (text) finalText = text;
    const uses = content.filter((b): b is ToolUseBlock => b.type === 'tool_use');
    if (uses.length === 0) {
      if (result.stop === 'length') env.sink.notice('the reply was cut off by the output limit; say "continue" to resume', 'warn');
      break;
    }
 if (result.stop === 'length') {
 for (const u of uses) {
 const note = `this tool call was cut off by the output limit before its arguments finished. Do not retry it as-is. Send the same call again, and if it is large, split it into smaller calls.`;
 env.sink.tool({ call: u, label: u.name, kind: 'meta', detail: '', summary: 'truncated by output limit', isError: true, ms: 0 });
 env.messages.push({ role: 'user', content: [{ type: 'tool_result', toolUseId: u.id, content: note, isError: true }] });
 }
 break;
 }
    calls += uses.length;
    const results = await runTools(env, uses);
    env.messages.push({ role: 'user', content: results });
    if (env.signal.aborted) throw abortError();
  }
  if (turns >= env.maxTurns) env.sink.notice(`stopped after ${env.maxTurns} turns; send a message to continue`, 'warn');
  return { text: finalText, turns, calls };
}
