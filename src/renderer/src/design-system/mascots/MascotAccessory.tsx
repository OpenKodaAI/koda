import type { ComponentType } from 'react';
import type { MascotAccessory as AccessoryId, MascotHue } from '@/domain';
import { Beanie } from './accessories/Beanie';
import { BowTie } from './accessories/BowTie';
import { Cap } from './accessories/Cap';
import { Cigar } from './accessories/Cigar';
import { Crown } from './accessories/Crown';
import { Earring } from './accessories/Earring';
import { Glasses } from './accessories/Glasses';
import { Headphones } from './accessories/Headphones';
import { Monocle } from './accessories/Monocle';
import { Moustache } from './accessories/Moustache';
import { Scarf } from './accessories/Scarf';
import { Sunglasses } from './accessories/Sunglasses';
import { TopHat } from './accessories/TopHat';
import { Tuft } from './accessories/Tuft';
import type { AccessoryProps } from './accessories/materials';
import { mascotHueDegrees } from './color';

const drawings: Record<Exclude<AccessoryId, 'none'>, ComponentType<AccessoryProps>> = {
  cap: Cap,
  beanie: Beanie,
  tophat: TopHat,
  crown: Crown,
  tuft: Tuft,
  headphones: Headphones,
  glasses: Glasses,
  sunglasses: Sunglasses,
  monocle: Monocle,
  moustache: Moustache,
  cigar: Cigar,
  earring: Earring,
  bowtie: BowTie,
  scarf: Scarf,
};

/** Fabric for hats, ties and scarves: a contrasting hue that still feels chosen, not random. */
const fabricFor: Record<MascotHue, number> = {
  coral: 245,
  tangerine: 250,
  honey: 275,
  moss: 25,
  mint: 300,
  lagoon: 30,
  sky: 55,
  iris: 85,
  orchid: 200,
  cocoa: 25,
  fog: 25,
};

export interface MascotAccessoryProps extends Omit<AccessoryProps, 'fabric'> {
  accessory: AccessoryId;
  hue: MascotHue;
}

/** Draws the one accessory a mascot wears, anchored to its silhouette. */
export function MascotAccessory({ accessory, hue, ...props }: MascotAccessoryProps) {
  if (accessory === 'none') return null;
  const Drawing = drawings[accessory];
  if (!Drawing) return null;
  return (
    <g className="km-accessory" data-accessory={accessory}>
      <Drawing {...props} fabric={fabricFor[hue] ?? mascotHueDegrees(hue) + 150} />
    </g>
  );
}

/** Accessories drawn over the eyes; they follow the face boost on small mascots. */
export const eyewear: ReadonlySet<AccessoryId> = new Set(['glasses', 'sunglasses', 'monocle']);
