import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outputDir = path.join(root, 'pages-artifact');
const outputFile = path.join(outputDir, 'index.html');
await mkdir(outputDir, { recursive: true });

const cli = path.join(root, 'node_modules', '@markmap', 'cli', 'dist', 'cli.js');
const result = spawnSync(process.execPath, [cli, 'docs/MINDMAP.md', '--no-open', '--output', outputFile], {
  cwd: root,
  stdio: 'inherit',
});
if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status ?? 1);

const html = await readFile(outputFile, 'utf8');
if (!html.includes('id="markmap-data"') || !html.includes('toolbar":true')) {
  throw new Error('Generated HTML is missing the interactive Markmap payload.');
}
for (const control of ['zoom-in', 'zoom-out', 'fit', 'expand-all', 'fold-level']) {
  if (!html.includes(`\`${control}\``)) throw new Error(`Generated Markmap is missing the ${control} control.`);
}
if (/<script\s+src=["']https?:/i.test(html) || /<link[^>]+href=["']https?:/i.test(html)) {
  throw new Error('Generated HTML must bundle its runtime assets for offline use.');
}
await writeFile(outputFile, html.replace('<html lang="en">', '<html lang="ru">'));
console.log(`Generated standalone interactive map: ${path.relative(root, outputFile)}`);
