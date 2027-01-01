import type { PageDialog } from '@/services';

/** One picture of a page or of the screen. It lives in the view that shows it and nowhere else. */
export interface Picture {
  /** Null for a viewer that is not the first of a take-over (R4452), and before the first picture. */
  jpeg: string | null;
  at: string;
  widthPx: number;
  heightPx: number;
  /** What the page asks in a take-over of a browser without a window (L23 §5.8). */
  dialog?: PageDialog;
  /** The page asked for a file and got none. */
  fileRefused?: boolean;
}

const size = (value: unknown): value is number => typeof value === 'number' && value > 0;

/** The newest picture of a frame of the stream, or undefined when it holds none. */
export function newestPicture(items: readonly unknown[]): Picture | undefined {
  const last = items.at(-1);
  if (typeof last !== 'object' || last === null) return undefined;
  const { jpeg, at, widthPx, heightPx, dialog, fileRefused } = last as Partial<
    Record<keyof Picture, unknown>
  >;
  if (jpeg !== null && typeof jpeg !== 'string') return undefined;
  if (typeof at !== 'string' || !size(widthPx) || !size(heightPx)) return undefined;
  return {
    jpeg,
    at,
    widthPx,
    heightPx,
    ...(isDialog(dialog) ? { dialog } : {}),
    ...(fileRefused === true ? { fileRefused } : {}),
  };
}

function isDialog(value: unknown): value is PageDialog {
  if (typeof value !== 'object' || value === null) return false;
  const { id, kind, text } = value as Partial<Record<keyof PageDialog, unknown>>;
  return typeof id === 'string' && typeof kind === 'string' && typeof text === 'string';
}
