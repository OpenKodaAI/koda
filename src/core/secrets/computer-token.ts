import type { SecretRef } from '@koda/contracts/entities/vault';
import type { Principal } from '@koda/contracts/principal';
import type { Db } from '../db';
import { refOf } from './secret-rows';
import type { SetInput } from './secret-store';

/** Tokens that Koda makes itself: for each OS service of this computer and for each host (L03 §5.3). */
export function computerTokens(
  db: Db,
  set: (input: SetInput, principal: Principal) => { value: { ref: SecretRef } },
) {
  const ids = db.conn
    .prepare<[string], string>(
      `select id from secrets where owner_kind = 'computer' and owner_id = ? and kind = 'token'`,
    )
    .pluck();

  function computerToken(ownerId: string): SecretRef | undefined {
    const id = ids.get(ownerId);
    return id === undefined ? undefined : refOf(id);
  }

  /** The new value takes the place of the old one in one write. */
  function setComputerToken(ownerId: string, value: string): SecretRef {
    const id = ids.get(ownerId);
    const input: SetInput = {
      ...(id === undefined ? {} : { id }),
      kind: 'token',
      label: ownerId,
      value,
      ownerKind: 'computer',
      ownerId,
    };
    return set(input, 'system').value.ref;
  }

  /** The one that a host Core and this desktop share (L24b §5.13). The row of the host names it. */
  function setLinkToken(
    host: { id: string; name: string; token: string | null },
    value: string,
  ): SecretRef {
    const input: SetInput = {
      ...(host.token === null ? {} : { id: host.token }),
      ...{ kind: 'token', label: host.name, value, ownerKind: 'host', ownerId: host.id },
    };
    return set(input, 'system').value.ref;
  }

  return { computerToken, setComputerToken, setLinkToken };
}
