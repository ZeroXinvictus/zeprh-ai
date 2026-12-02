import { spawn, type ChildProcess } from 'node:child_process';
import type { McpServerConfig } from '../config.js';
import { sseEvents } from '../providers/http.js';
import { abortError, anySignal, errMsg } from '../util.js';

interface Transport {
  request(method: string, params: unknown, signal?: AbortSignal, timeoutMs?: number): Promise<any>;
  notify(method: string, params?: unknown): Promise<void>;
  close(): void;
}

type Pending = { resolve: (v: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout; cleanup?: () => void };

class StdioTransport implements Transport {
  private proc: ChildProcess;
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private buf = '';
  private errTail = '';
  private dead: Error | null = null;

  constructor(cfg: McpServerConfig) {
    this.proc = spawn(cfg.command!, cfg.args ?? [], {
      env: { ...process.env, ...(cfg.env ?? {}) },
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: process.platform === 'win32',
    });
    this.proc.stdout!.setEncoding('utf8');
    this.proc.stderr!.setEncoding('utf8');
    this.proc.stdout!.on('data', (d: string) => this.onData(d));
    this.proc.stderr!.on('data', (d: string) => {
      this.errTail = (this.errTail + d).slice(-1500);
    });
    this.proc.on('error', (e) => this.fail(e));
    this.proc.on('exit', (code) => this.fail(new Error(`server exited with code ${code}${this.errTail ? `: ${this.errTail.trim().split('\n').pop()}` : ''}`)));
    this.proc.stdin!.on('error', () => undefined);
  }

  private fail(err: Error): void {
    this.dead = this.dead ?? err;
    for (const [id, p] of this.pending) {
      clearTimeout(p.timer);
      p.cleanup?.();
      p.reject(this.dead);
      this.pending.delete(id);
    }
  }

  private onData(chunk: string): void {
    this.buf += chunk;
    let idx: number;
    while ((idx = this.buf.indexOf('\n')) >= 0) {
      const line = this.buf.slice(0, idx).trim();
      this.buf = this.buf.slice(idx + 1);
      if (!line) continue;
      let msg: any;
      try {
        msg = JSON.parse(line);
      } catch {
        continue;
      }
      if (msg.id !== undefined && ('result' in msg || 'error' in msg)) {
        const p = this.pending.get(msg.id);
        if (!p) continue;
        clearTimeout(p.timer);
        p.cleanup?.();
        this.pending.delete(msg.id);
        if (msg.error) p.reject(new Error(msg.error.message ?? 'MCP error'));
        else p.resolve(msg.result);
      } else if (msg.method && msg.id !== undefined) {
        const reply = msg.method === 'ping' ? { jsonrpc: '2.0', id: msg.id, result: {} } : { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'method not supported' } };
        this.write(reply);
      }
    }
  }

  private write(obj: unknown): void {
    if (this.dead) return;
    try {
      this.proc.stdin!.write(JSON.stringify(obj) + '\n');
    } catch {
      return;
    }
  }

  request(method: string, params: unknown, signal?: AbortSignal, timeoutMs = 30000): Promise<any> {
    if (this.dead) return Promise.reject(this.dead);
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method} timed out after ${Math.round(timeoutMs / 1000)}s`));
      }, timeoutMs);
      const onAbort = () => {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(abortError());
      };
      const entry: Pending = { resolve, reject, timer };
      if (signal) {
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener('abort', onAbort, { once: true });
        entry.cleanup = () => signal.removeEventListener('abort', onAbort);
      }
      this.pending.set(id, entry);
      this.write({ jsonrpc: '2.0', id, method, params });
    });
  }

  async notify(method: string, params?: unknown): Promise<void> {
    this.write({ jsonrpc: '2.0', method, params });
  }

  close(): void {
    this.dead = this.dead ?? new Error('closed');
    try {
      this.proc.stdin!.end();
      this.proc.kill('SIGTERM');
    } catch {
      return;
    }
  }
}

class HttpTransport implements Transport {
  private nextId = 1;
  private session: string | null = null;

  constructor(
    private url: string,
    private headers: Record<string, string>,
  ) {}

  private async post(body: unknown, signal: AbortSignal | undefined, timeoutMs: number): Promise<Response> {
    const timeout = AbortSignal.timeout(timeoutMs);
    const res = await fetch(this.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        ...this.headers,
        ...(this.session ? { 'mcp-session-id': this.session } : {}),
      },
      body: JSON.stringify(body),
      signal: signal ? anySignal([signal, timeout]) : timeout,
    });
    const sid = res.headers.get('mcp-session-id');
    if (sid) this.session = sid;
    if (!res.ok) throw new Error(`HTTP ${res.status} from ${this.url}`);
    return res;
  }

  async request(method: string, params: unknown, signal?: AbortSignal, timeoutMs = 30000): Promise<any> {
    const id = this.nextId++;
    const res = await this.post({ jsonrpc: '2.0', id, method, params }, signal, timeoutMs);
    const unwrap = (msg: any) => {
      if (msg.error) throw new Error(msg.error.message ?? 'MCP error');
      return msg.result;
    };
    if ((res.headers.get('content-type') ?? '').includes('text/event-stream')) {
      for await (const ev of sseEvents(res)) {
        let msg: any;
        try {
          msg = JSON.parse(ev.data);
        } catch {
          continue;
        }
        if (msg.id === id) return unwrap(msg);
      }
      throw new Error('the server closed the stream without answering');
    }
    return unwrap(await res.json());
  }

  async notify(method: string, params?: unknown): Promise<void> {
    const res = await this.post({ jsonrpc: '2.0', method, params }, undefined, 15000);
    await res.body?.cancel().catch(() => undefined);
  }

  close(): void {
    this.session = null;
  }
}

export interface McpToolInfo {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

export class McpClient {
  tools: McpToolInfo[] = [];
  status: 'pending' | 'ready' | 'failed' = 'pending';
  error = '';
  private transport: Transport | null = null;

  constructor(
    readonly name: string,
    private cfg: McpServerConfig,
  ) {}

  async connect(): Promise<void> {
    try {
      if (this.cfg.url) this.transport = new HttpTransport(this.cfg.url, this.cfg.headers ?? {});
      else if (this.cfg.command) this.transport = new StdioTransport(this.cfg);
      else throw new Error('needs either "command" or "url"');
      await this.transport.request(
        'initialize',
        { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'zeprh', version: __VERSION__ } },
        undefined,
        20000,
      );
      await this.transport.notify('notifications/initialized');
      let cursor: string | undefined;
      do {
        const page = await this.transport.request('tools/list', cursor ? { cursor } : {}, undefined, 20000);
        this.tools.push(...((page.tools ?? []) as McpToolInfo[]));
        cursor = page.nextCursor;
      } while (cursor);
      this.status = 'ready';
    } catch (e) {
      this.status = 'failed';
      this.error = errMsg(e);
      this.transport?.close();
      this.transport = null;
    }
  }

  async call(tool: string, args: unknown, signal: AbortSignal): Promise<{ text: string; isError: boolean }> {
    if (!this.transport) throw new Error(`MCP server ${this.name} is not connected`);
    const res = await this.transport.request('tools/call', { name: tool, arguments: args ?? {} }, signal, 180000);
    const parts: string[] = [];
    for (const item of (res?.content ?? []) as Array<{ type: string; text?: string }>) {
      if (item.type === 'text' && item.text) parts.push(item.text);
      else if (item.type !== 'text') parts.push(`[${item.type} content omitted]`);
    }
    if (parts.length === 0 && res?.structuredContent) parts.push(JSON.stringify(res.structuredContent, null, 2));
    return { text: parts.join('\n'), isError: res?.isError === true };
  }

  close(): void {
    this.transport?.close();
    this.transport = null;
  }
}

export async function connectAll(servers: Record<string, McpServerConfig>): Promise<McpClient[]> {
  const clients = Object.entries(servers)
    .filter(([, cfg]) => !cfg.disabled)
    .map(([name, cfg]) => new McpClient(name, cfg));
  await Promise.all(clients.map((c) => c.connect()));
  return clients;
}
