// Photo AI MCP sunucusu (stdio). Aynı Gemini çekirdeğini MCP araçları olarak açar.
// Claude Desktop / Claude Code gibi bir MCP istemcisine eklenebilir (README'ye bakın).
import fs from 'node:fs';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { runImageOp, getUsage, ROOT } from './gemini.mjs';

const OUT_DIR = path.join(ROOT, 'output');

function readImage(p) {
  const abs = path.resolve(p);
  const buf = fs.readFileSync(abs);
  const ext = path.extname(abs).toLowerCase();
  const mime = ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : ext === '.webp' ? 'image/webp' : 'image/png';
  // PNG boyutunu başlıktan oku (en-boy oranı için)
  let width, height;
  if (mime === 'image/png' && buf.length > 24) { width = buf.readUInt32BE(16); height = buf.readUInt32BE(20); }
  return { image: buf.toString('base64'), mime, width, height };
}

async function run(args) {
  try {
    const out = await runImageOp({ ...args, source: 'mcp' });
    fs.mkdirSync(OUT_DIR, { recursive: true });
    const files = out.images.map((img, i) => {
      const f = path.join(OUT_DIR, `${args.op}-${out.record.id}-${i}.${img.mime.includes('jpeg') ? 'jpg' : 'png'}`);
      fs.writeFileSync(f, Buffer.from(img.data, 'base64'));
      return f;
    });
    const summary = `Katmanlar kaydedildi:\n${files.join('\n')}\nToken: giriş ${out.usage.input}, çıkış ${out.usage.output}, toplam ${out.usage.total}. Tahmini maliyet: $${out.cost.toFixed(4)}` + (out.chroma ? '\nNot: Arka plan yeşil (#00FF00); şeffaflık için Nano Banana 3 kullanın.' : '');
    return {
      content: [
        { type: 'text', text: summary },
        ...out.images.map((img) => ({ type: 'image', data: img.data, mimeType: img.mime })),
      ],
    };
  } catch (e) {
    return { isError: true, content: [{ type: 'text', text: e.message }] };
  }
}

const server = new McpServer({ name: 'photo-ai', version: '1.0.0' });

server.registerTool('generate_layer', {
  description: 'İstemden yeni bir görsel katman üretir (PNG olarak output/ klasörüne kaydeder).',
  inputSchema: { prompt: z.string(), aspect_ratio: z.string().optional().describe('ör. 1:1, 16:9') },
}, async ({ prompt, aspect_ratio }) => {
  const [w, h] = (aspect_ratio || '1:1').split(':').map(Number);
  return run({ op: 'generate', prompt, width: w, height: h });
});

server.registerTool('edit_layer', {
  description: 'Var olan bir görsel dosyasını istemle düzenler, sonucu yeni katman olarak kaydeder.',
  inputSchema: { image_path: z.string(), prompt: z.string() },
}, async ({ image_path, prompt }) => run({ op: 'edit', prompt, ...readImage(image_path) }));

server.registerTool('segment_object', {
  description: 'Görseldeki adı verilen nesneyi/karakteri şeffaf arka planlı ayrı bir katmana çıkarır.',
  inputSchema: { image_path: z.string(), object: z.string().describe('ör. "kırmızı ceketli adam"') },
}, async ({ image_path, object }) => run({ op: 'segment', prompt: object, ...readImage(image_path) }));

server.registerTool('remove_background', {
  description: 'Arka planı kaldırır, ana öznenin şeffaf PNG katmanını döndürür.',
  inputSchema: { image_path: z.string() },
}, async ({ image_path }) => run({ op: 'removeBg', ...readImage(image_path) }));

server.registerTool('decompose_layers', {
  description: 'Görseli katmanlara ayırır (arka plan + nesne başına şeffaf katman). Yalnızca Nano Banana 3.',
  inputSchema: { image_path: z.string(), prompt: z.string().optional() },
}, async ({ image_path, prompt }) => run({ op: 'decompose', prompt, ...readImage(image_path) }));

server.registerTool('expand_layer', {
  description: 'Görselin çevresindeki boş/magenta (#FF00FF) genişletme kenarlarını yapay zekâ ile doğal biçimde doldurur (outpaint).',
  inputSchema: { image_path: z.string(), prompt: z.string().optional(), image_size: z.string().optional().describe('1K, 2K, 4K, 8K') },
}, async ({ image_path, prompt, image_size }) => run({ op: 'expand', prompt, imageSize: image_size, ...readImage(image_path) }));

server.registerTool('upscale_layer', {
  description: 'Görselin çözünürlüğünü ve detay kalitesini yapay zekâ ile artırır.',
  inputSchema: { image_path: z.string(), prompt: z.string().optional(), image_size: z.string().optional().describe('2K, 4K, 8K') },
}, async ({ image_path, prompt, image_size }) => run({ op: 'upscale', prompt, imageSize: image_size, ...readImage(image_path) }));

server.registerTool('get_usage', {
  description: 'Toplam istek, token ve tahmini maliyet istatistiklerini döndürür.',
  inputSchema: {},
}, async () => ({ content: [{ type: 'text', text: JSON.stringify(getUsage().totals, null, 2) }] }));

await server.connect(new StdioServerTransport());
