import fs from 'node:fs';
import path from 'node:path';
import { ToolError, clipMiddle, optStr, reqStr } from './util.js';
import type { Tool } from './types.js';

const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.tiff', '.tif', '.heic', '.svg', '.ico']);

export const viewImageTool: Tool = {
name: 'view_image',
label: 'view_image',
description:
 'Read an image file and return its metadata plus a base64-encoded copy that can be sent to a vision-capable model. ' +
 'Use when you need to inspect a screenshot, UI mockup, diagram, or generated image in the workspace. ' +
 'Returns file size, dimensions (if detectable), and a data-URL the model can see.',
schema: {
type: 'object',
properties: {
path: { type: 'string', description: 'Path to the image file (relative to cwd or absolute)' },
},
required: ['path'],
},
access: (input) => ({ kind: 'read', subject: optStr(input, 'path') ?? 'image' }),
describe: (input) => reqStr(input, 'path'),
parallel: () => true,
async run(input, ctx) {
const raw = reqStr(input, 'path');
const abs = ctx.state.resolve(raw);
let stat: fs.Stats;
try {
stat = await fs.promises.stat(abs);
} catch {
throw new ToolError(`no such file: ${abs}`);
}
if (!stat.isFile()) throw new ToolError(`${abs} is not a file`);
if (stat.size === 0) throw new ToolError(`${abs} is empty`);
if (stat.size > 20_000_000) throw new ToolError(`image too large (${Math.ceil(stat.size / 1024 / 1024)}MB, max 20MB)`);
const ext = path.extname(abs).toLowerCase();
if (ext && !IMAGE_EXT.has(ext)) throw new ToolError(`unsupported image type ${ext}; use .png, .jpg, .jpeg, .gif, .webp, .bmp, .tiff, .heic, .svg, .ico`);
const buf = await fs.promises.readFile(abs);
const mime =
ext === '.png' ? 'image/png' :
ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' :
ext === '.gif' ? 'image/gif' :
ext === '.webp' ? 'image/webp' :
ext === '.bmp' ? 'image/bmp' :
ext === '.svg' ? 'image/svg+xml' :
ext === '.ico' ? 'image/x-icon' :
ext === '.tiff' || ext === '.tif' ? 'image/tiff' :
ext === '.heic' ? 'image/heic' :
'image/octet-stream';
let width = 0;
let height = 0;
if (ext === '.png' && buf.length > 24) {
width = buf.readUInt32BE(16);
height = buf.readUInt32BE(20);
} else if ((ext === '.jpg' || ext === '.jpeg') && buf.length > 100) {
let i = 2;
while (i < buf.length - 8) {
if (buf[i] !== 0xff) { i++; continue; }
const marker = buf[i + 1]!;
if ((marker >= 0xc0 && marker <= 0xc3) || (marker >= 0xc5 && marker <= 0xc7) || (marker >= 0xc9 && marker <= 0xcb) || (marker >= 0xcd && marker <= 0xcf)) {
const len = buf.readUInt16BE(i + 2);
height = buf.readUInt16BE(i + 5);
width = buf.readUInt16BE(i + 7);
break;
}
const l = buf.readUInt16BE(i + 2);
i += 2 + l;
}
} else if (ext === '.gif' && buf.length > 10) {
width = buf.readUInt16LE(6);
height = buf.readUInt16LE(8);
}
const b64 = buf.toString('base64');
const dataUrl = `data:${mime};base64,${b64}`;
const dims = (width || height) ? ` · ${width}x${height}` : '';
return {
text: `image: ${abs}\nsize: ${(buf.length / 1024).toFixed(1)}KB${dims}\ntype: ${mime}\ndata-url: ${dataUrl.slice(0, 128)}... (truncated, ${b64.length} chars total)\n\n[The full base64 payload is ${b64.length} chars. Send it to a vision model to analyse the image.]`,
summary: `viewed ${path.basename(abs)}${dims}`,
meta: `${(buf.length / 1024).toFixed(1)}KB${dims}`,
};
}
};
