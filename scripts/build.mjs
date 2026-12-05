import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';

const files = [
  ['PAGE_HTML', 'frontend/index.html'],
  ['PAGE_CSS', 'frontend/style.css'],
  ['PAGE_ALIGNMENT_CSS', 'frontend/alignment.css'],
  ['PAGE_CATALOG', 'frontend/service-catalog.js'],
  ['PAGE_JS', 'frontend/app.js'],
];
const prefix = '/* Cloudflare Workers module. Configure bindings: D1 CRM_DB and secret CRM_PASSWORD.\n * Builder may replace the exact PAGE_HTML marker below with a JSON-escaped HTML string.\n */\n';
let source = prefix;
for (const [name, path] of files) {
  const content = await readFile(new URL(`../${path}`, import.meta.url), 'utf8');
  source += `const ${name} = ${JSON.stringify(content)};\n`;
}
source += await readFile(new URL('../backend-original.mjs', import.meta.url), 'utf8');
await writeFile(new URL('../worker.mjs', import.meta.url), source, 'utf8');
const sha256 = createHash('sha256').update(source).digest('hex');
console.log(`Worker construído: worker.mjs (SHA-256 ${sha256})`);
