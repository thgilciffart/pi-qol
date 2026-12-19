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
const output = new SVG({ fontCache: 'none' });

async function typeset(source, color, background) {
  const input = new TeX({ packages: ['base', 'ams'], maxMacros: 1000, maxBuffer: 8192, formatError: () => { throw invalidTex; } });
  const doc = mathjax.document('', { InputJax: input, OutputJax: output });
  const root = await doc.convertPromise(source, { display: true });
  const node = adaptor.firstChild(root);
  const ex = name => Number(adaptor.getAttribute(node, name)?.match(/^([0-9.]+)ex$/)?.[1]);
  const width = Math.ceil(ex('width') * 18);
  const height = Math.ceil(ex('height') * 18);
  if (!(width > 0 && height > 0 && width <= 4096 && height <= 2048 && width * height <= 4000000)) return null;
  const padding = background ? 12 : 0;
  adaptor.setAttribute(node, 'width', String(width));
  adaptor.setAttribute(node, 'height', String(height));
  const svg = adaptor.outerHTML(node).replaceAll('currentColor', color);
  if (svg.length > 2_000_000 || svg.includes('<text')) return null;
  const canvas = background
    ? `<svg xmlns="http://www.w3.org/2000/svg" width="${width + padding * 2}" height="${height + padding * 2}"><g transform="translate(${padding} ${padding})">${svg}</g></svg>`
    : svg;
  const image = new Resvg(canvas, {
    background,
    font: { loadSystemFonts: false },
  }).render();
  return image.asPng().toString('base64');
}

parentPort.on('message', async ({ source, color, background }) => {
  try {
    parentPort.postMessage(await typeset(source, color, background));
  } catch (error) {
    if (error !== invalidTex) throw error;
    parentPort.postMessage(null);
  }
});
