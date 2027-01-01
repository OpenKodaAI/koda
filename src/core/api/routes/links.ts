import type { KodaInputs, KodaOutputs } from '@koda/contracts/rpc';
import { notImplemented, type Implementer } from './shared';

export interface LinksFacade {
  preview(
    input: KodaInputs['links']['preview'],
    signal?: AbortSignal,
  ): Promise<KodaOutputs['links']['preview']>;
}

export function linksRoutes(os: Implementer, links?: LinksFacade) {
  return {
    links: {
      preview: os.links.preview.handler(
        links
          ? ({ input, signal }) => links.preview(input, signal)
          : notImplemented('links.preview'),
      ),
    },
  };
}
