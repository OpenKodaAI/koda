import type { MirrorResult } from './ports';

/** Ends the page. Nothing of it stays. */
export class Refused extends Error {
  constructor(
    readonly reason: NonNullable<MirrorResult['refused']>,
    detail: string,
  ) {
    super(detail);
  }
}
