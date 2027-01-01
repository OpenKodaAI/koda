import { clsx, type ClassValue } from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';

const twMerge = extendTailwindMerge({
  extend: {
    classGroups: {
      'font-size': [{ text: ['2xs', 'xs', 'sm', 'base', 'lg', 'xl', '2xl', '3xl'] }],
      rounded: [
        { rounded: ['xs', 'sm', 'md', 'lg', 'xl', '2xl', '3xl', 'bubble', 'panel', 'full'] },
      ],
    },
  },
});

/** Merges class names, resolving Tailwind conflicts in favour of the last one. */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
