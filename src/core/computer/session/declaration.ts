import type { ModelProfile } from '@koda/contracts/entities/model';
import { DEFAULT_LIMITS } from '../frames/scale';
import type { ComputerSessions } from '../ports';
import type { PictureNeeds } from './ports';

/** How each vendor gets the screen (L23 §3.2, L04 §2.6). */

/** The versions that Koda translates. A profile with another one gets the tool of Koda. */
const ANTHROPIC_TOOLS = ['computer_toolset_20260801'] as const;

/** The actions of Koda's own `computer` tool. */
export const GENERIC_ACTIONS = [
  'screenshot',
  'zoom',
  'cursor_position',
  'move',
  'click',
  'double_click',
  'right_click',
  'drag',
  'scroll',
  'type',
  'key',
  'wait',
] as const;

type Driver = Parameters<ComputerSessions['open']>[0]['driver'];

export type ComputerDeclaration = {
  driver: Exclude<Driver, 'playwright' | 'native:google'>;
} & PictureNeeds &
  (
    | { kind: 'native'; vendor: 'anthropic'; tool: { type: (typeof ANTHROPIC_TOOLS)[number] } }
    | { kind: 'native'; vendor: 'openai'; tool: { type: 'computer' } }
    | { kind: 'generic'; tool: { name: 'computer'; actions: typeof GENERIC_ACTIONS } }
  );

type Declared = Pick<ModelProfile, 'computerUse' | 'computerUseTool' | 'computerUseScreenshot'>;

/**
 * The tool of a model. Google counts as none until its request shape is recorded (L04 §2.6), so its
 * models use the tool of Koda like every other one.
 */
export function declareComputer(profile: Declared | undefined): ComputerDeclaration {
  const shot = profile?.computerUseScreenshot;
  const limits = shot
    ? { maxWidth: shot.maxW, maxHeight: shot.maxH, maxPixels: shot.maxPixels }
    : DEFAULT_LIMITS;
  // Every vendor takes PNG, and text stays sharp in it.
  const needs = { limits, modelFormat: 'png' as const };
  if (profile?.computerUse === 'anthropic') {
    const type = ANTHROPIC_TOOLS.find(
      (known) => known === (profile.computerUseTool ?? ANTHROPIC_TOOLS[0]),
    );
    if (type)
      return {
        ...needs,
        kind: 'native',
        vendor: 'anthropic',
        driver: 'native:anthropic',
        tool: { type },
      };
  }
  if (profile?.computerUse === 'openai')
    return {
      ...needs,
      kind: 'native',
      vendor: 'openai',
      driver: 'native:openai',
      tool: { type: 'computer' },
    };
  return {
    ...needs,
    kind: 'generic',
    driver: 'generic',
    tool: { name: 'computer', actions: GENERIC_ACTIONS },
  };
}
