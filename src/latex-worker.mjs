import { parentPort } from 'node:worker_threads';
import { mathjax } from '@mathjax/src/js/mathjax.js';
import { TeX } from '@mathjax/src/js/input/tex.js';
import { SVG } from '@mathjax/src/js/output/svg.js';
import { liteAdaptor } from '@mathjax/src/js/adaptors/liteAdaptor.js';
import { RegisterHTMLHandler } from '@mathjax/src/js/handlers/html.js';
import '@mathjax/src/js/input/tex/ams/AmsConfiguration.js';
import '@mathjax/src/js/util/asyncLoad/esm.js';
import { Resvg } from '@resvg/resvg-js';

const adaptor = liteAdaptor();
RegisterHTMLHandler(adaptor);
const invalidTex = Symbol('invalid TeX');
const output = new SVG({ fontCache: 'none', linebreaks: { inline: false } });
const baselineRatio = 0.73;
const targetEmRatio = 0.8;
const supersample = 3;

function convert(source, display) {
  const input = new TeX({ packages: ['base', 'ams'], maxMacros: 1000, maxBuffer: 8192, formatError: () => { throw invalidTex; } });
  const doc = mathjax.document('', { InputJax: input, OutputJax: output });
  return doc.convertPromise(source, { display });
}

function svgNode(root) {
  const node = adaptor.firstChild(root);
  if (!node) return null;
  return node;
}

// MathJax writes the TeX source into data-latex attributes without escaping '<', which XML
// parsers (resvg) reject. The attributes are only metadata, so drop them before serializing.
function svgMarkup(node) {
  const stack = [node];
  while (stack.length) {
    const current = stack.pop();
    if (current?.attributes) delete current.attributes['data-latex'];
    if (current?.children) stack.push(...current.children);
  }
  return adaptor.outerHTML(node);
}

function renderPng(node, color) {
  const svg = svgMarkup(node).replaceAll('currentColor', color);
  if (svg.length > 2_000_000 || svg.includes('<text')) return null;
  const image = new Resvg(svg, { font: { loadSystemFonts: false } }).render();
  return image.asPng().toString('base64');
}

async function typesetDisplay(source, color, background) {
  const root = await convert(source, true);
  const node = svgNode(root);
  if (!node) return null;
  const ex = name => Number(adaptor.getAttribute(node, name)?.match(/^([0-9.]+)ex$/)?.[1]);
  const width = Math.ceil(ex('width') * 18);
  const height = Math.ceil(ex('height') * 18);
  if (!(width > 0 && height > 0 && width <= 4096 && height <= 2048 && width * height <= 4000000)) return null;
  const padding = background ? 12 : 0;
  adaptor.setAttribute(node, 'width', String(width * supersample));
  adaptor.setAttribute(node, 'height', String(height * supersample));
  if (background) {
    const svg = svgMarkup(node).replaceAll('currentColor', color);
    if (svg.length > 2_000_000 || svg.includes('<text')) return null;
    const scaledPadding = padding * supersample;
    const canvas = `<svg xmlns="http://www.w3.org/2000/svg" width="${(width + padding * 2) * supersample}" height="${(height + padding * 2) * supersample}"><g transform="translate(${scaledPadding} ${scaledPadding})">${svg}</g></svg>`;
    const image = new Resvg(canvas, { background, font: { loadSystemFonts: false } }).render();
    return { png: image.asPng().toString('base64'), widthPx: width, heightPx: height };
  }
  const png = renderPng(node, color);
  return png ? { png, widthPx: width, heightPx: height } : null;
}

function metrics(node) {
  const values = adaptor.getAttribute(node, 'viewBox')?.trim().split(/\s+/).map(Number);
  if (!values || values.length !== 4 || values.some(value => !Number.isFinite(value))) return null;
  const [x, y, width, height] = values;
  if (!(width > 0 && height > 0)) return null;
  const top = -y;
  const bottom = y + height;
  if (!(top > 0 && bottom >= 0)) return null;
  return { x, width, top, bottom };
}

function chooseLayout(shape, rowsSetting, cellWidthPx, cellHeightPx) {
  const maxRows = rowsSetting === 'auto' ? 3 : rowsSetting;
  const targetScale = (cellHeightPx * targetEmRatio) / 1000;
  const margin = 1;
  const evaluate = (rows, above) => {
    const baseline = (above + baselineRatio) * cellHeightPx;
    const topRoom = baseline - margin;
    const bottomRoom = rows * cellHeightPx - baseline - margin;
    if (!(topRoom > 0 && bottomRoom > 0)) return null;
    const scale = Math.min(targetScale, topRoom / shape.top, shape.bottom > 0 ? bottomRoom / shape.bottom : Infinity);
    return scale > 0 ? { rows, above, scale } : null;
  };
  const bestForRows = rows => {
    let best = null;
    for (let above = 0; above < rows; above++) {
      const candidate = evaluate(rows, above);
      if (candidate && (!best || candidate.scale > best.scale)) best = candidate;
    }
    return best;
  };
  if (rowsSetting !== 'auto') return bestForRows(rowsSetting);
  let fallback = null;
  for (let rows = 1; rows <= maxRows; rows++) {
    const candidate = bestForRows(rows);
    if (!candidate) continue;
    if (!fallback || candidate.scale > fallback.scale) fallback = candidate;
    if (candidate.scale >= targetScale * 0.75) return candidate;
  }
  return fallback;
}

async function typesetInline(source, color, rowsSetting, cellWidthPx, cellHeightPx) {
  const root = await convert(`\\displaystyle ${source}`, false);
  const node = svgNode(root);
  if (!node) return null;
  const shape = metrics(node);
  if (!shape) return null;
  const targetScale = (cellHeightPx * targetEmRatio) / 1000;
  const layout = chooseLayout(shape, rowsSetting, cellWidthPx, cellHeightPx);
  if (!layout || layout.scale < targetScale * 0.25) return null;
  const { rows, above, scale } = layout;
  const columns = Math.max(1, Math.ceil((shape.width * scale + 2) / cellWidthPx));
  const canvasWidth = columns * cellWidthPx;
  const canvasHeight = rows * cellHeightPx;
  if (columns > 400 || canvasWidth > 4096 || canvasHeight > 2048 || canvasWidth * canvasHeight > 4000000) return null;
  const baseline = (above + baselineRatio) * cellHeightPx;
  const offsetX = (canvasWidth - shape.width * scale) / 2;
  const left = shape.x - offsetX / scale;
  adaptor.setAttribute(node, 'viewBox', `${left} ${-baseline / scale} ${canvasWidth / scale} ${canvasHeight / scale}`);
  adaptor.setAttribute(node, 'width', String(canvasWidth * supersample));
  adaptor.setAttribute(node, 'height', String(canvasHeight * supersample));
  const png = renderPng(node, color);
  if (!png) return null;
  return { png, columns, rows, above };
}

parentPort.on('message', async message => {
  try {
    if (message?.kind === 'inline') {
      parentPort.postMessage(await typesetInline(message.source, message.color, message.rows, message.cellWidthPx, message.cellHeightPx));
      return;
    }
    parentPort.postMessage(await typesetDisplay(message.source, message.color, message.background));
  } catch (error) {
    if (error !== invalidTex) throw error;
    parentPort.postMessage(null);
  }
});
