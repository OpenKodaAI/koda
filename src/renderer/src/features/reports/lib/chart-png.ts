import type { ChartSeries } from '@/design-system/charts';

/** A picture of a stacked series, drawn from the data of the chart on screen (L21 §9). */
export interface ChartPicture {
  title: string;
  labels: string[];
  series: (ChartSeries & { color: string })[];
  format: (value: number) => string;
}

export const PICTURE = { width: 1_200, height: 600 } as const;
const PAD = { left: 90, right: 30, top: 80, bottom: 60 } as const;
const TICKS = 4;

type Pen = Pick<
  CanvasRenderingContext2D,
  'fillRect' | 'fillText' | 'font' | 'textAlign' | 'fillStyle'
>;
export interface PictureColors {
  paper: string;
  ink: string;
  quiet: string;
}

/** Unknown amounts leave their column empty. */
export function drawPicture(pen: Pen, picture: ChartPicture, colors: PictureColors): void {
  const { title, labels, series, format } = picture;
  const wide = PICTURE.width - PAD.left - PAD.right;
  const high = PICTURE.height - PAD.top - PAD.bottom;
  const totals = labels.map((_, i) => series.reduce((sum, row) => sum + (row.values[i] ?? 0), 0));
  const top = Math.max(...totals, 0) || 1;
  const text = (value: string, x: number, y: number, align: CanvasTextAlign) => {
    pen.textAlign = align;
    pen.fillText(value, x, y);
  };
  pen.fillStyle = colors.paper;
  pen.fillRect(0, 0, PICTURE.width, PICTURE.height);
  pen.fillStyle = colors.ink;
  pen.font = '600 24px sans-serif';
  text(title, PAD.left, 38, 'left');
  pen.font = '14px sans-serif';
  let legend = PICTURE.width - PAD.right;
  for (const row of [...series].reverse()) {
    pen.fillStyle = colors.ink;
    text(row.name, legend, 62, 'right');
    legend -= row.name.length * 8 + 16;
    pen.fillStyle = row.color;
    pen.fillRect(legend, 52, 10, 10);
    legend -= 16;
  }
  pen.fillStyle = colors.quiet;
  for (let i = 0; i <= TICKS; i += 1) {
    const y = PAD.top + high - (high * i) / TICKS;
    pen.fillRect(PAD.left, y, wide, 1);
    text(format((top * i) / TICKS), PAD.left - 10, y + 5, 'right');
  }
  const slot = wide / Math.max(1, labels.length);
  const every = Math.ceil(labels.length / 10);
  labels.forEach((label, i) => {
    const x = PAD.left + slot * i;
    pen.fillStyle = colors.quiet;
    if (i % every === 0) text(label, x + slot / 2, PICTURE.height - PAD.bottom + 24, 'center');
    let y = PAD.top + high;
    for (const row of series) {
      const size = (high * (row.values[i] ?? 0)) / top;
      y -= size;
      pen.fillStyle = row.color;
      pen.fillRect(x + slot * 0.15, y, slot * 0.7, size);
    }
  });
}

/** The colours of the theme on screen. */
function themeColors(): PictureColors {
  const style = getComputedStyle(document.documentElement);
  const token = (name: string) => style.getPropertyValue(name).trim();
  return { paper: token('--bg-surface'), ink: token('--fg'), quiet: token('--fg-muted') };
}

export async function pictureBlob(picture: ChartPicture): Promise<Blob> {
  const canvas = document.createElement('canvas');
  canvas.width = PICTURE.width;
  canvas.height = PICTURE.height;
  const pen = canvas.getContext('2d');
  if (!pen) throw new Error('no canvas');
  drawPicture(pen, picture, themeColors());
  return new Promise((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('no picture'))), 'image/png'),
  );
}
