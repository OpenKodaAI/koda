import type * as z from 'zod';
import type { SshConfigAliasSchema } from '@koda/contracts/entities/hosts';
import { aliasNames, readConfig, resolveAlias, type ResolveContext } from '../ssh-config';

type Alias = z.infer<typeof SshConfigAliasSchema>;

/** What the "Add host" dialog can take from the user's file. Nothing of it is run (L24b §5.2). */
export async function configAliases(home: string, ctx: ResolveContext): Promise<Alias[]> {
  const items = await readConfig(home);
  return aliasNames(items).map((alias): Alias => {
    const { hostName, user, port, proxyJump, proxyCommand, unsupported } = resolveAlias(
      items,
      alias,
      ctx,
    );
    return {
      alias,
      hostName,
      ...(user === undefined ? {} : { user }),
      ...(port === undefined ? {} : { port }),
      ...(proxyJump ? { proxyJump: proxyJump.join(',') } : {}),
      ...(proxyCommand === undefined ? {} : { proxyCommand }),
      unsupported,
    };
  });
}
