import type { DriverPoint, PointerButton } from '@koda/contracts/computer-driver';

/** One input device of the system. Every call injects events at once or throws. */
export interface Device {
  position(): DriverPoint | null;
  move(to: DriverPoint): void;
  /** Moves with the left button down. macOS wants another event for it. */
  dragTo(to: DriverPoint): void;
  button(button: PointerButton, down: boolean): void;
  /** A click that the system counts as `count` clicks. */
  click(button: PointerButton, count: 1 | 2 | 3): void;
  /** In the unit of the driver. Positive goes down and to the right. */
  scroll(dx: number, dy: number): void;
  /** Presses and releases a chord of names of `chord.ts`. */
  chord(key: string, modifiers: readonly string[]): void;
  /** The text that `character` gets one by one. */
  expect?(text: string): void;
  /**
   * One character, as the person would have typed it. A device that waits before it presses asks
   * `stopped` after the wait, and presses nothing then.
   */
  character(character: string, stopped?: () => boolean): Promise<void> | void;
  /** The system took every event until here. Absent: a call returns when it did. */
  settled?(): Promise<void>;
  /** Every button and every modifier goes up, also those another process pressed. */
  releaseAll(): void;
}

/** Why the driver refused. The code is all that leaves the process. */
export class DriverRefusal extends Error {
  constructor(
    readonly code:
      | 'computer.driver_failed'
      | 'computer.self_target'
      | 'computer.target_elevated'
      | 'computer.unsupported',
  ) {
    super(code);
  }
}
