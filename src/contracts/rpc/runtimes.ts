import { oc } from '@orpc/contract';
import * as z from 'zod';
import {
  AcpAgentInputSchema,
  CliRuntimeSchema,
  CredentialIdSchema,
  CredentialLabelSchema,
} from '../entities/provider';
import { RuntimeCapabilitiesSchema } from '../entities/runtime';
import {
  AcpAgentIdSchema,
  AcpAgentSchema,
  EnvNameSchema,
  InstallKindSchema as kind,
  RuntimeAckIdSchema,
  RuntimeAckRowsSchema,
  RuntimeEntrySchema,
  RuntimeFlagSchema,
  RuntimeProbeSchema,
} from '../entities/runtime-access';
import { SecureFormIdSchema } from '../entities/vault';
import { idSchema } from '../schemas/ids';
import { PathGrantSchema } from '../schemas/path-grant';
import { commandInput, commandResult, OkResultSchema } from './common';
const hostId = idSchema('hst').optional();
const credential = { credentialId: CredentialIdSchema };
const list = z.array(RuntimeEntrySchema).max(500);
const entry = commandResult(RuntimeEntrySchema);
const terminal = commandResult(z.strictObject({ terminalId: idSchema('trm') }));
const agentId = idSchema('agt');
const agent = z.strictObject({ agentId, hostId });
const session = z.strictObject({ sessionId: idSchema('ses'), agentId: agentId.optional() });
const version = z.int().positive();
const acp = commandResult(AcpAgentSchema);
const { connectionId, registryId, name, reviewHash } = AcpAgentSchema.shape;
const env = z
  .array(z.strictObject({ key: EnvNameSchema, secretFormId: SecureFormIdSchema }))
  .max(64)
  .refine((pairs) => new Set(pairs.map((p) => p.key.toUpperCase())).size === pairs.length);
export const runtimesContract = {
  list: oc.input(z.strictObject({ hostId })).output(list),
  detect: oc.input(commandInput({ kind: kind.optional(), hostId })).output(commandResult(list)),
  setPath: oc.input(commandInput({ kind, path: PathGrantSchema, hostId })).output(entry),
  setFlag: oc
    .input(
      commandInput({
        kind: RuntimeFlagSchema,
        enabled: z.boolean(),
        disclosureVersion: version.optional(),
      }),
    )
    .output(entry),
  addLogin: oc
    .input(
      commandInput({
        runtime: kind,
        hostId,
        isolated: z.boolean(),
        label: CredentialLabelSchema.optional(),
      }),
    )
    .output(commandResult(z.strictObject(credential))),
  signIn: oc.input(commandInput(credential)).output(terminal),
  openInstaller: oc.input(commandInput({ kind, hostId })).output(terminal),
  probe: oc.input(commandInput(credential)).output(commandResult(RuntimeProbeSchema)),
  capabilities: oc
    .input(
      z.union([
        agent.extend({ sessionId: session.shape.sessionId.optional() }),
        z.strictObject(credential),
      ]),
    )
    .output(RuntimeCapabilitiesSchema.omit({ enforcement: true })),
  acknowledgeFullAccess: oc
    .input(
      commandInput({
        target: z.union([agent, session]),
        rows: RuntimeAckRowsSchema.min(1),
        ackVersion: version,
      }),
    )
    .output(commandResult(z.strictObject({ ackId: RuntimeAckIdSchema }))),
  revokeFullAccess: oc
    .input(commandInput({ runtime: CliRuntimeSchema, hostId }))
    .output(OkResultSchema),
  addAcpAgent: oc
    .input(
      commandInput({
        connectionId: connectionId.optional(),
        registryId,
        name,
        command: AcpAgentInputSchema.shape.command,
        args: AcpAgentInputSchema.shape.args,
        env: env.optional(),
      }),
    )
    .output(acp),
  trustAcpAgent: oc.input(commandInput({ id: AcpAgentIdSchema, reviewHash })).output(acp),
};
