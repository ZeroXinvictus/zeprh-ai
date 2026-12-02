import { anySignal, plural } from '../util.js';
import { ToolError, clipMiddle, optNum, reqStr } from './util.js';
import type { Tool } from './types.js';

const UA = 'Mozilla/5.0 (compatible; ZeprhAgent/0.1; +https://github.com/zeprh-agent)';

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '-', mdash: '-', hellip: '...', rsquo: "'", lsquo: "'", ldquo: '"', rdquo: '"' };

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

export function htmlToText(html: string): string {
  let s = html;
  s = s.replace(/<!--[\s\S]*?-->/g, '');
  s = s.replace(/<(script|style|noscript|svg|head|template|iframe)[\s\S]*?<\/\1>/gi, '');
  s = s.replace(/<pre[^>]*>([\s\S]*?)<\/pre>/gi, (_, code: string) => '\n```\n' + code.replace(/<[^>]+>/g, '') + '\n```\n');
  s = s.replace(/<code[^>]*>([\s\S]*?)<\/code>/gi, (_, code: string) => '`' + code.replace(/<[^>]+>/g, '') + '`');
  s = s.replace(/<a\s[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_, href: string, text: string) => {
    const label = text.replace(/<[^>]+>/g, '').trim();
    return label && !href.startsWith('#') && !href.startsWith('javascript:') ? `[${label}](${href})` : label;
  });
  s = s.replace(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi, (_, n: string, t: string) => `\n\n${'#'.repeat(Number(n))} ${t.replace(/<[^>]+>/g, '').trim()}\n\n`);
  s = s.replace(/<li[^>]*>/gi, '\n- ');
  s = s.replace(/<br\s*\/?>/gi, '\n');
  s = s.replace(/<\/(p|div|section|article|tr|ul|ol|table|blockquote|header|footer|main)>/gi, '\n\n');
  s = s.replace(/<[^>]+>/g, '');
  s = decodeEntities(s);
  s = s.replace(/[ \t]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n');
  return s.trim();
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

export const fetchTool: Tool = {
  name: 'webfetch',
  label: 'fetch',
  description: 'Fetch a URL over HTTP(S) and return its content as readable text. HTML is converted to markdown-like text, JSON is pretty printed.',
  schema: {
    type: 'object',
    properties: {
      url: { type: 'string', description: 'Absolute http or https URL' },
      max_chars: { type: 'integer', description: 'Maximum characters to return (default 40000)' },
    },
    required: ['url'],
  },
  access: (input) => ({ kind: 'net', subject: hostOf(reqStr(input, 'url')) }),
  describe: (input) => reqStr(input, 'url'),
  parallel: () => false,
  async run(input, ctx) {
    const url = reqStr(input, 'url');
    if (!/^https?:\/\//i.test(url)) throw new ToolError('url must start with http:// or https://');
    const max = Math.min(120_000, Math.max(1000, optNum(input, 'max_chars') ?? 40_000));
    const signal = anySignal([ctx.signal, AbortSignal.timeout(25_000)]);
    const t0 = Date.now();
    let res: Response;
    try {
      res = await fetch(url, { signal, redirect: 'follow', headers: { 'user-agent': UA, accept: 'text/html,application/json,text/plain,*/*' } });
    } catch (e) {
      if (ctx.signal.aborted) throw e;
      throw new ToolError(`request failed: ${(e as Error).message}`);
    }
    const type = res.headers.get('content-type') ?? '';
    if (!res.ok) throw new ToolError(`HTTP ${res.status} ${res.statusText} for ${url}`);
    if (/^(image|audio|video)\//.test(type) || /octet-stream|zip|pdf/.test(type)) throw new ToolError(`unsupported content type: ${type}`);
    const raw = await res.text();
    const ms = Date.now() - t0;
    let text: string;
    if (/json/.test(type)) {
      try {
        text = JSON.stringify(JSON.parse(raw), null, 2);
      } catch {
        text = raw;
      }
    } else if (/html/.test(type) || /^\s*<(!doctype|html)/i.test(raw)) text = htmlToText(raw);
    else text = raw;
    const out = clipMiddle(text, max);
    const kind = /json/.test(type) ? 'json' : /html/.test(type) || /^\s*<(!doctype|html)/i.test(raw) ? 'html' : 'text';
    return {
      text: `${res.url}\n\n${out}`,
      summary: `${res.status} · ${plural(text.split('\n').length, 'line')}`,
      meta: `${res.status} ${ms >= 1000 ? (ms / 1000).toFixed(1) + 's' : ms + 'ms'} · ${kind} · ${(raw.length / 1024).toFixed(1)}KB`,
    };
  },
};
