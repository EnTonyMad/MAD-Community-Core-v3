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
const statusColors = { recorded: '#d7dbe1', observed: '#6fda99', open: '#ff9a43', proposed: '#83baff', future: '#a0a5ad' };
const rootColors = ['#ff8128', '#ff9d50', '#e86b1d', '#ffb36c', '#d95a14', '#f58a35', '#c94b0d', '#f2a456', '#ff7418', '#dd6419'];
const shadowCss = [
  ':host { --mm-bg: #17191c; --mm-text: #f2eee9; --mm-toggle-bg: #26292d; --mm-link: #ff913e; }',
  'svg.markmap { background: #17191c; --mm-bg: #17191c; --mm-text: #f2eee9; --mm-toggle-bg: #26292d; --mm-link: #ff913e; }',
  ...rootColors.map((color, index) => `svg.markmap { --mm-branch-${index}: ${color}; }`),
  'svg.markmap g[data-key^="node:"] text { cursor: pointer; }',
  'svg.markmap g[data-key^="node:"] rect { stroke: #ff913e !important; }',
  `svg.markmap g[data-mad-status="recorded"] .mad-status-marker { fill: ${statusColors.recorded} !important; }`,
  `svg.markmap g[data-mad-status="observed"] .mad-status-marker { fill: ${statusColors.observed} !important; }`,
  `svg.markmap g[data-mad-status="open"] .mad-status-marker { fill: ${statusColors.open} !important; }`,
  `svg.markmap g[data-mad-status="proposed"] .mad-status-marker { fill: ${statusColors.proposed} !important; }`,
  `svg.markmap g[data-mad-status="future"] .mad-status-marker { fill: ${statusColors.future} !important; }`,
  '.markmap-toolbar { gap: 5px; padding: 6px; border: 1px solid #49443f; border-radius: 14px; background: #222427f5; color: #f2eee9; box-shadow: 0 4px 18px #0007; }',
  '.markmap-toolbar button, .markmap-toolbar select { height: 44px; min-width: 44px; border-radius: 10px; color: inherit; font: 14px system-ui, sans-serif; }',
  '.markmap-toolbar button:hover:enabled, .markmap-toolbar select:hover:enabled { background: #38312b; }',
  '.markmap-toolbar :focus-visible { outline: 2px solid #ff913e; outline-offset: 1px; }',
  '.markmap-toolbar path { stroke: #ffad69; }',
  '.markmap-toolbar img { width: 20px; height: 20px; }',
  '.markmap-toolbar option { background: #222427; color: #f2eee9; }',
  '.markmap-toolbar button[data-mad-overview] { min-width: 64px; padding: 0 10px; border: 1px solid #ff913e; background: #3a291d; color: #ffd0a8; font-weight: 650; }',
  '@media (max-width: 420px) { .markmap-toolbar button[aria-label="Раскрыть все ветви"] { display: none; } }',
].join('\n');

const presentation = `
<style id="mad-mindmap-presentation">
:root { color-scheme: dark; background: #17191c; }
html, body { width: 100%; height: 100%; margin: 0; overflow: hidden; background: #17191c; }
markmap-view { display: block; width: 100vw !important; height: 100vh !important; background: #17191c; }
.map-legend { position: fixed; z-index: 10; top: 12px; left: 12px; max-width: min(320px, calc(100vw - 24px)); color: #f2eee9; font: 14px/1.35 system-ui, sans-serif; }
.map-legend summary { display: flex; align-items: center; min-height: 44px; box-sizing: border-box; padding: 0 14px; border: 1px solid #46413c; border-radius: 12px; background: #222427; color: #f2eee9; cursor: pointer; list-style: none; box-shadow: 0 4px 16px #0005; }
.map-legend summary::-webkit-details-marker { display: none; }
.map-legend summary::after { content: '⌄'; margin-left: 10px; color: #ff913e; }
.map-legend[open] summary::after { content: '⌃'; }
.map-legend ul { margin: 8px 0 0; padding: 10px 12px; border: 1px solid #46413c; border-radius: 12px; background: #222427f5; list-style: none; box-shadow: 0 4px 16px #0006; }
.map-legend li { display: flex; align-items: center; gap: 10px; padding: 5px 0; }
.map-legend .legend-mark { width: 1.25em; text-align: center; font-size: 18px; font-weight: 800; }
.map-legend .recorded { color: #d7dbe1; }
.map-legend .observed { color: #6fda99; }
.map-legend .open { color: #ff9a43; }
.map-legend .proposed { color: #83baff; }
.map-legend .future { color: #a0a5ad; }
@media (max-width: 420px) {
  .map-legend { top: 8px; left: 8px; }
}
</style>
<details class="map-legend" aria-label="Легенда статусов">
  <summary>Статусы</summary>
  <ul>
    <li><span class="legend-mark recorded" aria-hidden="true">◆</span><span>Зафиксировано в источнике</span></li>
    <li><span class="legend-mark observed" aria-hidden="true">●</span><span>Наблюдается</span></li>
    <li><span class="legend-mark open" aria-hidden="true">○</span><span>Открыто</span></li>
    <li><span class="legend-mark proposed" aria-hidden="true">▲</span><span>Предлагается</span></li>
    <li><span class="legend-mark future" aria-hidden="true">◇</span><span>Будущее</span></li>
  </ul>
</details>
<script>
(() => {
  const statusLabels = { '◆': 'Зафиксировано в источнике', '●': 'Наблюдается', '○': 'Открыто', '▲': 'Предлагается', '◇': 'Будущее' };
  const statusClasses = { '◆': 'recorded', '●': 'observed', '○': 'open', '▲': 'proposed', '◇': 'future' };
  let attempts = 0;

  function initialize() {
    const view = document.querySelector('markmap-view');
    const shadow = view && view.shadowRoot;
    const svg = shadow && shadow.querySelector('svg.markmap');
    if (!svg) {
      if (attempts++ < 120) requestAnimationFrame(initialize);
      return;
    }

    if (!shadow.querySelector('#mad-mindmap-shadow-style')) {
      const style = document.createElement('style');
      style.id = 'mad-mindmap-shadow-style';
      style.textContent = ${JSON.stringify(shadowCss)};
      shadow.append(style);
    }

    const defaultWrapWidth = view.map.options.wrapWidth;
    const toolbar = shadow.querySelector('[role="toolbar"]');
    if (toolbar && !toolbar.dataset.madLocalized) {
      toolbar.dataset.madLocalized = 'true';
      toolbar.setAttribute('aria-label', 'Управление картой');
      const labels = new Map([
        ['Made with markmap', 'О Markmap'],
        ['Zoom in', 'Увеличить карту'],
        ['Zoom out', 'Уменьшить карту'],
        ['Fit to view', 'Вписать карту'],
        ['Expand all', 'Раскрыть все ветви'],
      ]);
      for (const button of toolbar.querySelectorAll('button')) {
        const label = labels.get(button.getAttribute('aria-label') || button.title);
        if (label) { button.title = label; button.setAttribute('aria-label', label); }
      }
      const level = toolbar.querySelector('select');
      if (level) {
        level.title = 'Свернуть до уровня';
        level.setAttribute('aria-label', 'Свернуть до уровня');
        for (const option of level.options) {
          if (option.value === '') option.textContent = 'Уровень';
          else if (option.value === '1') option.textContent = '1 · обзор';
          else if (option.value === '2') option.textContent = '2 · детали';
          else option.textContent = option.value + ' · глубже';
        }
        const overview = document.createElement('button');
        overview.type = 'button';
        overview.textContent = 'Обзор';
        overview.title = 'Свернуть карту к 12 направлениям';
        overview.setAttribute('aria-label', 'Свернуть карту к 12 направлениям');
        overview.dataset.madOverview = 'true';
        overview.addEventListener('click', () => {
          view.map.setOptions({ ...view.map.options, wrapWidth: defaultWrapWidth });
          view.map.foldToLevel(1);
          view.map.fit();
        });
        toolbar.append(overview);
      }
    }

    const labelsForNodes = () => {
      for (const group of svg.querySelectorAll('g[data-key^="node:"]')) {
        const text = group.querySelector('text');
        if (!text) continue;
        const raw = text.textContent.trim();
        const marker = raw[0];
        const label = statusLabels[marker];
        if (label) {
          const kind = statusClasses[marker];
          group.dataset.madStatus = kind;
          group.setAttribute('aria-label', label + ': ' + raw.slice(marker.length).trim());
          const first = text.querySelector('tspan');
          if (first && !first.classList.contains('mad-status-marker') && first.textContent.startsWith(marker)) {
            const tailText = first.textContent.slice(marker.length);
            first.textContent = marker;
            first.classList.add('mad-status-marker');
            first.setAttribute('aria-hidden', 'true');
            if (tailText) {
              const tail = document.createElementNS('http://www.w3.org/2000/svg', 'tspan');
              tail.textContent = tailText;
              tail.setAttribute('y', first.getAttribute('y') || '');
              tail.setAttribute('style', first.getAttribute('style') || '');
              tail.classList.add('mad-status-label');
              first.after(tail);
            }
          }
        }
        const expandable = !!group.querySelector(':scope > rect');
        if (expandable) {
          text.setAttribute('tabindex', '0');
          text.setAttribute('role', 'button');
          const folded = view.map.foldedIds.has(group.dataset.nodeId);
          text.setAttribute('aria-expanded', String(!folded));
          text.setAttribute('aria-label', group.getAttribute('aria-label') || text.textContent.trim());
        }
      }
    };
    labelsForNodes();

    const toggleLabel = (group) => {
      const nodeId = group.dataset.nodeId;
      const wasFolded = view.map.foldedIds.has(nodeId);
      view.map.toggle(nodeId);
      labelsForNodes();
      if (wasFolded && window.matchMedia('(max-width: 600px)').matches) {
        view.map.setOptions({ ...view.map.options, wrapWidth: 300 });
        const roadmapGroup = [...svg.querySelectorAll('g[data-key^="node:"]')]
          .find((node) => node.querySelector('text')?.textContent.trim() === '01 · Roadmap');
        const roadmapNode = roadmapGroup && view.map.subtree(roadmapGroup.dataset.nodeId);
        const contains = (node, id) => node?.id === id || node?.children?.some((child) => contains(child, id));
        const insideRoadmap = roadmapNode && nodeId !== roadmapNode.id && contains(roadmapNode, nodeId);
        view.map.focusNode(nodeId, { scale: 1, animate: false });
        const transform = view.map.transform;
        const leftOffset = insideRoadmap ? 230 : 125;
        view.map.zoomTo(transform.translate(-leftOffset / transform.k, -32 / transform.k), false);
      } else if (!wasFolded && window.matchMedia('(max-width: 600px)').matches) {
        view.map.setOptions({ ...view.map.options, wrapWidth: defaultWrapWidth });
        labelsForNodes();
      }
    };

    if (!svg.dataset.madTouchLabels) {
      svg.dataset.madTouchLabels = 'true';
      svg.addEventListener('click', (event) => {
        const target = event.target;
        const group = target.closest && target.closest('g[data-key^="node:"]');
        if (!group) return;
        const text = group.querySelector('text');
        if (!group.querySelector(':scope > rect') || !text) return;
        if (target.closest('a')) return;
        if (target.closest('text, tspan')) {
          event.preventDefault();
          event.stopPropagation();
          toggleLabel(group);
        }
      }, true);
      svg.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        const text = event.target.closest && event.target.closest('text[role="button"]');
        if (!text) return;
        event.preventDefault();
        const group = text.closest('g[data-key^="node:"]');
        if (group) toggleLabel(group);
      });
      new MutationObserver(labelsForNodes).observe(svg, { childList: true, subtree: true });
      view.addEventListener('fold', labelsForNodes);
      view.addEventListener('render', labelsForNodes);
    }
  }

  initialize();
})();
</script>
`;
const styledHtml = html
  .replace('<html lang="en">', '<html lang="ru">')
  .replace('<title>MAD 3.0</title>', '<title>MAD 3.0 · карта проекта</title>')
  .replace('</body>', `${presentation}</body>`);
await writeFile(outputFile, styledHtml);
console.log(`Generated standalone interactive map: ${path.relative(root, outputFile)}`);
