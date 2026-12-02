import { ToolError, clipMiddle, optStr, optNum, optBool } from './util.js';
import type { Tool } from './types.js';
import { anySignal } from '../util.js';
import fs from 'node:fs';
import path from 'node:path';

const PROVIDERS: Record<string, string> = {
openai: 'https://api.openai.com/v1/images/generations',
};

export const imageGenTool: Tool = {
name: 'image_generate',
label: 'image',
description:
 'Generate an image from a text prompt via an OpenAI-compatible images API. Requires IMAGE_GEN_API_KEY and optionally ' +
 'IMAGE_GEN_BASE_URL + IMAGE_GEN_MODEL. Use when the task needs a generated visual (diagram, asset, mockup). ' +
 'Returns a local file path where the image was saved.',
schema: {
type: 'object',
properties: {
prompt: { type: 'string', description: 'What to generate' },
size: { type: 'string', description: 'e.g. 1024x1024, 512x512, 1792x1024' },
n: { type: 'integer', description: 'Number of images (default 1)' },
out: { type: 'string', description: 'Output file path (default: cwd/generated-<ts>.png)' },
timeout: { type: 'integer', description: 'Timeout in seconds (default 120, max 300)' },
},
required: ['prompt'],
},
access: () => ({ kind: 'net', subject: 'image_gen' }),
describe: (input) => `gen ${optStr(input, 'prompt') ?? ''}`.trim().slice(0, 60),
parallel: () => false,
async run(input, ctx) {
const prompt = optStr(input, 'prompt');
if (!prompt) throw new ToolError('prompt is required');
const key = process.env.IMAGE_GEN_API_KEY;
if (!key) throw new ToolError('IMAGE_GEN_API_KEY is not set. Export it to enable image generation.');
const baseUrl = process.env.IMAGE_GEN_BASE_URL || PROVIDERS.openai!;
const model = process.env.IMAGE_GEN_MODEL || 'gpt-image-1';
const size = optStr(input, 'size') ?? '1024x1024';
const n = Math.min(4, Math.max(1, Math.floor(optNum(input, 'n') ?? 1)));
const timeoutMs = Math.min(300, Math.max(10, Math.floor(optNum(input, 'timeout') ?? 120))) * 1000;
const signal = anySignal([ctx.signal, AbortSignal.timeout(timeoutMs)]);
const t0 = Date.now();
const res = await fetch(baseUrl, {
method: 'POST',
headers: {
'Authorization': `Bearer ${key}`,
'Content-Type': 'application/json',
},
body: JSON.stringify({ model, prompt, n, size, response_format: 'b64_json' }),
signal,
});
if (!res.ok) {
const body = await res.text().catch(() => '');
throw new ToolError(`image generation failed: HTTP ${res.status} ${body.slice(0, 200)}`);
}
const data = (await res.json()) as { data?: Array<{ b64_json?: string; url?: string }> };
const items = data.data ?? [];
if (items.length === 0) throw new ToolError('provider returned no images');
const outDir = path.resolve(ctx.state.cwd, path.dirname(optStr(input, 'out') ?? `generated-${Date.now()}.png`));
if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });
const base = path.basename(optStr(input, 'out') ?? `generated-${Date.now()}.png`);
const noExt = base.replace(/\.[^.]+$/, '');
const saved: string[] = [];
for (let i = 0; i < items.length; i++) {
const item = items[i]!;
const suffix = items.length > 1 ? `-${i + 1}` : '';
const outPath = path.join(outDir, `${noExt}${suffix}.png`);
if (item.b64_json) {
fs.writeFileSync(outPath, Buffer.from(item.b64_json, 'base64'));
saved.push(outPath);
} else if (item.url) {
const imgRes = await fetch(item.url, { signal });
const buf = Buffer.from(await imgRes.arrayBuffer());
fs.writeFileSync(outPath, buf);
saved.push(outPath);
}
}
const elapsed = Date.now() - t0;
return {
text: saved.map((s) => path.relative(ctx.state.cwd, s)).join('\n'),
summary: `${saved.length} image(s) in ${outDir}`,
meta: `${saved.length} img · ${elapsed}ms`,
};
}
};
