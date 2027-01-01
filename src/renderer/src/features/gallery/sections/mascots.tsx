import { MascotCatalog } from '../components/mascots/MascotCatalog';
import { MascotComposites } from '../components/mascots/MascotComposites';
import { MascotLiveStates } from '../components/mascots/MascotLiveStates';
import { MascotReactions } from '../components/mascots/MascotReactions';
import { MascotStates } from '../components/mascots/MascotStates';
import type { GallerySection } from '../section';

function Mascots() {
  return (
    <div className="flex flex-col gap-6">
      <MascotCatalog />
      <MascotStates />
      <MascotLiveStates />
      <MascotReactions />
      <MascotComposites />
    </div>
  );
}

export const section: GallerySection = {
  id: 'mascots',
  title: 'Mascots',
  order: 5,
  Component: Mascots,
};
