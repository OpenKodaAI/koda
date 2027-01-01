import { useState } from 'react';
import { useStream } from '@/services';
import { newestPicture, type Picture } from '../lib/picture';

/**
 * The pictures of one session while the caller is mounted. They stay in the state of the component:
 * no query, store or log gets them (L23 §5.8, AC 37).
 */
export function usePictures(
  path: 'computer.live' | 'computer.takeover.view',
  computerSessionId: string,
): { picture: Picture | undefined; ended: 'completed' | 'failed' | undefined } {
  const [picture, setPicture] = useState<Picture>();
  const [ended, setEnded] = useState<'completed' | 'failed'>();
  useStream(path, { computerSessionId: computerSessionId as `cus_${string}` }, (frame) => {
    if (frame.type === 'items') {
      const next = newestPicture(frame.items);
      if (next) setPicture(next);
    } else if (frame.type === 'end') {
      setPicture(undefined);
      setEnded(frame.reason === 'failed' ? 'failed' : 'completed');
    }
  });
  return { picture, ended };
}
