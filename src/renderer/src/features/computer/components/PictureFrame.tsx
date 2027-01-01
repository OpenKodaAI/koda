import type { ReactNode } from 'react';
import type { Picture } from '../lib/picture';

/** The box of a picture. It keeps the shape of the page, so a point in it is a point of the page. */
export function PictureFrame({
  picture,
  alt,
  empty,
  children,
}: {
  picture: Picture | undefined;
  alt: string;
  /** Shown while there is no picture. */
  empty: ReactNode;
  children?: ReactNode;
}) {
  const ratio = picture ? `${picture.widthPx} / ${picture.heightPx}` : '16 / 10';
  return (
    <div
      className="relative w-full overflow-hidden rounded-md border border-line bg-inset"
      style={{ aspectRatio: ratio }}
    >
      {picture?.jpeg ? (
        <img
          src={`data:image/jpeg;base64,${picture.jpeg}`}
          alt={alt}
          draggable={false}
          className="absolute inset-0 size-full select-none"
        />
      ) : (
        <p className="absolute inset-0 flex items-center justify-center p-4 text-center text-sm text-fg-muted">
          {empty}
        </p>
      )}
      {children}
    </div>
  );
}
