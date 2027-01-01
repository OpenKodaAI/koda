import type { ComponentType } from 'react';

/** One block of the design system gallery. Files in ./sections export `section`. */
export interface GallerySection {
  id: string;
  title: string;
  /** Lower comes first. */
  order: number;
  Component: ComponentType;
}
