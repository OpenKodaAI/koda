import { useCallback, useSyncExternalStore } from 'react';
import type { Approval } from '@koda/contracts/entities/approval';
import { useConnection, useDataLayer, useQuery } from '../data/hooks';
import { answerAccess, type AnswerAccess } from './answer-access';
import { phoneRuntime } from './runtime';
import type { PhoneState } from './store';

const NOWHERE: PhoneState = { view: { at: 'app' }, own: undefined };
const IDLE = () => () => {};
/** The guard compares the define itself, so the other builds drop the phone's code. */
const store = () => (__KODA_TARGET__ === 'pwa' ? phoneRuntime().store : undefined);

/** The state of the phone's own screens. On every other target it says "in the app". */
export function usePhone(): PhoneState {
  const subscribe = useCallback(
    (listener: () => void) => store()?.subscribe(listener) ?? IDLE(),
    [],
  );
  return useSyncExternalStore(subscribe, () => store()?.get() ?? NOWHERE);
}

export function useAnswerAccess(approval: Approval | undefined): AnswerAccess {
  const { own } = usePhone();
  const { state } = useConnection();
  const { target } = useDataLayer();
  return answerAccess(approval, { target, own, state });
}

export type AnsweredBy = { at: 'here' | 'computer' } | { at: 'device'; name?: string };

/** Who gave the answer (L24 §9). A phone does not know the names of the others. */
export function useAnsweredBy(approval: Pick<Approval, 'answeredBy'> | undefined) {
  const { own } = usePhone();
  const { target } = useDataLayer();
  const by = approval?.answeredBy ?? undefined;
  const id = by?.startsWith('device:') ? by.slice('device:'.length) : undefined;
  const devices = useQuery(
    'remote.devices.list',
    {},
    { enabled: id !== undefined && target === 'desktop' },
  );
  if (id === undefined) {
    // On the computer itself its own answer is nothing to mention.
    return by === 'local-desktop' && target === 'pwa'
      ? ({ at: 'computer' } satisfies AnsweredBy)
      : undefined;
  }
  if (id === own?.id) return { at: 'here' } satisfies AnsweredBy;
  const name = devices.data?.find((device) => device.id === id)?.name;
  return { at: 'device', ...(name ? { name } : {}) } satisfies AnsweredBy;
}
