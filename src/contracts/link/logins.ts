import * as z from 'zod';
import { PermissionModeSchema } from '../entities/common';
import { CliRuntimeSchema, CredentialIdSchema } from '../entities/provider';
import {
  InstallKindSchema,
  RuntimeAckIdSchema,
  RuntimeAckRowsSchema,
} from '../entities/runtime-access';

/**
 * The login of an agent program on the host of a run (L05 §5.14.3). The host uses the login of its
 * own user, or the one in `configDir`. Nothing of a login travels: neither a token nor a file of it
 * (ADR 0003).
 */
export const BundleLoginSchema = z
  .strictObject({
    credentialId: CredentialIdSchema,
    kind: CliRuntimeSchema,
    /** Whose program it is. An own ACP agent was reviewed on this desktop only, so none goes. */
    installation: InstallKindSchema.refine((kind) => !kind.startsWith('acp:')),
    /** Null: the login of the user of the host. */
    configDir: z
      .string()
      .min(1)
      .max(4_096)
      .refine((path) => !path.includes('\0'))
      .nullable(),
    /** What the person read before the program was switched on. */
    disclosureVersion: z.int().positive(),
    /** The highest mode. The host lowers it when it guarantees less than this desktop expected. */
    permissionMode: PermissionModeSchema,
    ackVersion: z.int().positive(),
    /** What the person accepted for this host. Only a run with full access has it. */
    fullAccessAckId: RuntimeAckIdSchema.optional(),
    ackRows: RuntimeAckRowsSchema.min(1).optional(),
  })
  .refine(({ permissionMode, fullAccessAckId, ackRows }) =>
    fullAccessAckId === undefined
      ? ackRows === undefined
      : permissionMode === 'full-access' && ackRows !== undefined,
  );
export type BundleLogin = z.infer<typeof BundleLoginSchema>;

interface Chain {
  agent: { runtime: string };
  models: {
    profile: { runtime: string };
    loginId?: string | undefined;
    credentialRef?: string | undefined;
  }[];
  logins: { credentialId: string; kind: string }[];
}
/** A model that runs in an agent program names its login there, and a native one has none. */
export function hasLogins({ agent, models, logins }: Chain): boolean {
  const kinds = new Map(logins.map(({ credentialId, kind }) => [credentialId, kind]));
  return (
    kinds.size === logins.length &&
    agent.runtime === models[0]?.profile.runtime &&
    models.every(({ profile: { runtime }, loginId, credentialRef }) =>
      runtime === 'native'
        ? loginId === undefined
        : loginId !== undefined && kinds.get(loginId) === runtime && credentialRef === undefined,
    )
  );
}
