import {
  Mascot,
  mascotAccessories,
  mascotHues,
  mascotShapes,
  expressionNames,
} from '@/design-system/mascots';
import { Specimen } from '../Specimen';
import { Caption } from './Caption';

const accessoryShapes = mascotShapes;
const accessoryHues = ['tangerine', 'sky', 'moss', 'orchid', 'honey', 'iris', 'coral'] as const;

/** Every shape in every fur, every accessory and every expression, as still drawings. */
export function MascotCatalog() {
  return (
    <>
      <Specimen
        title="Shapes × furs"
        description="Eight silhouettes in the eleven named furs. Still drawings at 56px."
        column
      >
        <div className="grid grid-cols-[auto_repeat(11,minmax(0,1fr))] items-center gap-x-1 gap-y-2">
          <span />
          {mascotHues.map((hue) => (
            <span key={hue} className="text-center">
              <Caption>{hue}</Caption>
            </span>
          ))}
          {mascotShapes.map((shape) => (
            <div key={shape} className="contents">
              <Caption>{shape}</Caption>
              {mascotHues.map((hue) => (
                <Mascot
                  key={hue}
                  spec={{ seed: `${shape}-${hue}`, shape, hue, accessory: 'none' }}
                  size={56}
                  animated={false}
                  className="justify-self-center"
                />
              ))}
            </div>
          ))}
        </div>
      </Specimen>

      <Specimen
        title="Accessories"
        description="One accessory per mascot, anchored to each silhouette. 96px, then 32px."
        column
      >
        <div className="grid grid-cols-7 gap-4">
          {mascotAccessories.map((accessory, i) => (
            <div key={accessory} className="flex flex-col items-center gap-1">
              <Mascot
                spec={{
                  seed: accessory,
                  shape: accessoryShapes[i % accessoryShapes.length]!,
                  hue: accessoryHues[i % accessoryHues.length]!,
                  accessory,
                }}
                size="2xl"
                animated={false}
              />
              <Caption>{accessory}</Caption>
            </div>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-3 border-t border-line pt-3">
          {mascotAccessories.map((accessory, i) => (
            <Mascot
              key={accessory}
              spec={{
                seed: accessory,
                shape: accessoryShapes[(i + 3) % accessoryShapes.length]!,
                hue: accessoryHues[(i + 2) % accessoryHues.length]!,
                accessory,
              }}
              size={32}
              animated={false}
              label={accessory}
            />
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-3 border-t border-line pt-3">
          {mascotShapes.map((shape) =>
            (['tophat', 'cap', 'glasses', 'bowtie'] as const).map((accessory) => (
              <Mascot
                key={`${shape}-${accessory}`}
                spec={{ seed: shape, shape, hue: 'lagoon', accessory }}
                size={48}
                animated={false}
              />
            )),
          )}
        </div>
      </Specimen>

      <Specimen
        title="Expressions"
        description="The face is two felt pills. Every expression is numbers, so any one morphs into any other."
      >
        <div className="grid w-full grid-cols-6 gap-4">
          {expressionNames.map((expression, i) => (
            <div key={expression} className="flex flex-col items-center gap-1">
              <Mascot
                spec={{
                  seed: expression,
                  shape: mascotShapes[i % mascotShapes.length]!,
                  hue: mascotHues[i % mascotHues.length]!,
                  accessory: 'none',
                }}
                expression={expression}
                size="2xl"
              />
              <Caption>{expression}</Caption>
            </div>
          ))}
        </div>
      </Specimen>
    </>
  );
}
