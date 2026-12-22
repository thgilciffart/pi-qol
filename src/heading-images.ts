import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { getCapabilities, getCellDimensions, Image } from '@earendil-works/pi-tui';

type Font = { path: string; family: string };
type Heading = { depth: number; text: string; color: string };
type Placement = { key: string; columns: number; image: Image };

function systemFont(): Font | undefined {
  if (process.platform === 'darwin') return { path: '/System/Library/Fonts/Menlo.ttc', family: 'Menlo' };
  if (process.platform === 'win32') return { path: (process.env.WINDIR ?? 'C:\\Windows') + '\\Fonts\\consolab.ttf', family: 'Consolas' };
  const [path, family] = execFileSync('fc-match', ['-f', '%{file}\\n%{family[0]}', 'monospace:bold'],
    { encoding: 'utf8', timeout: 500, stdio: ['ignore', 'pipe', 'ignore'] }).split('\n');
  if (path && family) return { path, family };
}

const sizes = [144, 128, 112, 96, 82];
const row = 96;

export function createHeadingImages() {
  const placements = new WeakMap<object, Placement>();
  let font: Font;
  let Resvg: typeof import('@resvg/resvg-js').Resvg;
  try {
    const found = systemFont();
    if (!found || !existsSync(found.path)) return;
    font = found;
    Resvg = createRequire(import.meta.url)('@resvg/resvg-js').Resvg;
  } catch { return; }

  function draw({ depth, text, color }: Heading, cell: number, key: string): Placement | undefined {
    const size = sizes[depth - 1];
    if (!size || !/^#[\da-f]{6}$/i.test(color)) return;
    const escaped = text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="16384" height="384"><text x="32" y="192" font-family="monospace" font-size="${size}" font-weight="bold" fill="${color}">${escaped}</text></svg>`;
    const scene = new Resvg(svg, { font: { loadSystemFonts: false, fontFiles: [font.path], monospaceFamily: font.family } });
    const box = scene.innerBBox();
    if (!box || !box.width || box.height > row * 2 || box.x + box.width >= scene.width) return;
    const columns = Math.ceil((box.width + 8) / cell);
    box.x = Math.max(0, box.x - 4);
    box.y = Math.round(box.y + box.height / 2 - row);
    box.width = Math.round(columns * cell);
    box.height = row * 2;
    scene.cropByBBox(box);
    const png = scene.render().asPng().toString('base64');
    const image = new Image(png, 'image/png', { fallbackColor: text => text },
      { maxWidthCells: columns, maxHeightCells: 2 }, { widthPx: box.width, heightPx: box.height });
    return { image, columns, key };
  }

  return function renderHeading(args: Heading & { token: object; width: number; padding: number }) {
    const { token, depth, text, color, width, padding } = args;
    if (!getCapabilities().images || !sizes[depth - 1] || !/^[ -~]{1,120}$/.test(text) || text.length > width - 2) return;
    const { widthPx, heightPx } = getCellDimensions();
    const cell = row * widthPx / heightPx;
    if (!Number.isFinite(cell) || cell < 1) return;
    const key = JSON.stringify([depth, text, color, cell]);
    let placement = placements.get(token);
    if (placement?.key !== key) {
      try { placement = draw(args, cell, key); } catch { return; }
      if (!placement) return;
      placements.set(token, placement);
    }
    if (placement.columns > width - 2) return;
    return placement.image.render(width).map(line => line ? ' '.repeat(padding) + line : line);
  };
}
