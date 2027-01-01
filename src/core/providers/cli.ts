import type { KodaInputs } from '@koda/contracts/rpc';
import type { Principal } from '@koda/contracts/principal';
import { KodaError } from '../kernel';
import { requireConnection } from './connections';
import { requireCredential } from './credentials';
import type { ProvidersContext } from './context';
import type { ProvidersModuleFacade } from './facade';
import type { CliAccess } from './ports';
import { syncCli } from './sync';
import { credentialView, providerView } from './views';

type Caller = { principal: Principal; clientId?: string };
export function attachCli(ctx: ProvidersContext, facade: ProvidersModuleFacade, cli: CliAccess) {
  ctx.cli = cli;
  cli.bind((connection, id, models) => {
    const row = requireConnection(ctx, connection);
    if (row.enabled && row.default_credential_id === id) syncCli(ctx, row, id, models, 'system');
  });
  return {
    async addCredential(input: KodaInputs['providers']['addCredential'], caller: Caller) {
      if (input.kind !== 'cli') return facade.addCredential(input, caller);
      if (input.secretFormId) throw new KodaError('provider.subscription_unsupported');
      const out = await cli.login(input.connectionId, input.label);
      const row = requireCredential(ctx, out.value.credentialId);
      return {
        value: credentialView(
          ctx,
          row,
          requireConnection(ctx, row.connection_id).default_credential_id,
        ),
        changeSeq: out.changeSeq,
      };
    },
    async addConnection(input: KodaInputs['providers']['addConnection'], caller: Caller) {
      if (input.kind !== 'acp') return facade.addConnection(input, caller);
      if (!input.acp || input.baseUrl || (input.brand && input.brand !== 'acp'))
        throw new KodaError('rpc.invalid_input');
      const out = await cli.addAgent(input.name, input.acp.command, input.acp.args ?? []);
      return {
        value: providerView(ctx, requireConnection(ctx, out.value.connectionId)),
        changeSeq: out.changeSeq,
      };
    },
  };
}
