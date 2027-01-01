import type { MascotSpec, StarterAgent } from '@/domain';

const mascot = (
  seed: string,
  shape: MascotSpec['shape'],
  hue: MascotSpec['hue'],
  accessory: MascotSpec['accessory'] = 'none',
): MascotSpec => ({ seed, shape, hue, accessory });

/** Teammates onboarding suggests for a first team (the first three come preselected). */
export const starterTeam: StarterAgent[] = [
  {
    id: 'lead',
    name: 'Team lead',
    role: 'Coordinator',
    mascot: mascot('starter-lead', 'diamond', 'tangerine', 'crown'),
  },
  {
    id: 'builder',
    name: 'Builder',
    role: 'Engineer',
    mascot: mascot('starter-builder', 'square', 'moss', 'beanie'),
  },
  {
    id: 'reviewer',
    name: 'Reviewer',
    role: 'Code review',
    mascot: mascot('starter-reviewer', 'cloud', 'iris', 'monocle'),
  },
  {
    id: 'ci',
    name: 'CI watch',
    role: 'Pipelines',
    mascot: mascot('starter-ci', 'bean', 'coral', 'headphones'),
  },
  {
    id: 'researcher',
    name: 'Researcher',
    role: 'Research',
    mascot: mascot('starter-researcher', 'drop', 'sky', 'glasses'),
  },
  {
    id: 'analyst',
    name: 'Analyst',
    role: 'Data',
    mascot: mascot('starter-analyst', 'circle', 'honey', 'sunglasses'),
  },
];
