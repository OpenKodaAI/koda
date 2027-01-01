import type { DriverPoint, MainToDriver } from '@koda/contracts/computer-driver';
import { DriverRefusal } from './device';

type Windows = Extract<MainToDriver, { type: 'computer.windows' }>;

/** A window at a fraction of a unit covers the pixel it touches. */
const EDGE = 1;

/** The windows of Koda, which the agent may neither click nor type into (L23 §5.7, R54). */
export class OwnWindows {
  /** Nothing is allowed before main said where they are. */
  private windows: Windows | undefined;

  update(windows: Windows): void {
    this.windows = windows;
  }

  checkPoint({ x, y }: DriverPoint): void {
    const { bounds } = this.known();
    const inside = bounds?.some(
      (b) =>
        x >= b.x - EDGE && x < b.x + b.width + EDGE && y >= b.y - EDGE && y < b.y + b.height + EDGE,
    );
    if (inside) throw new DriverRefusal('computer.self_target');
  }

  checkFocus(): void {
    if (this.known().focused) throw new DriverRefusal('computer.self_target');
  }

  private known(): Windows {
    if (!this.windows) throw new DriverRefusal('computer.driver_failed');
    return this.windows;
  }
}
