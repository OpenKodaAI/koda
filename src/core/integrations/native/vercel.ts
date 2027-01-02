import * as z from 'zod';
import { KodaError } from '../../kernel';
import { SecureFormIdSchema } from '@koda/contracts/entities/vault';
import { parse, label } from './identity';
import { extra, page } from './validation';
import { slug, operation } from './operation';
import { post } from './request';
import { unavailable, invalid } from './auth';
const team = { teamId: slug };
const project = { ...team, projectId: slug };
const deployment = { ...team, deploymentId: slug };
const target = { ...deployment, projectId: slug };
const name = z.object({ key: label });
const runtime = z.object({
  level: label,
  message: z.string().max(262144),
  messageTruncated: z.boolean().optional(),
});
const log = z.object({
  type: label,
  text: z.string().max(262144).optional(),
  created: z.number().optional(),
});
function query(id: string) {
  return '?teamId=' + id;
}
export const projects = {
  list_projects: operation(
    z.strictObject({ ...team, until: z.int().nonnegative().optional() }),
    z.object({
      projects: z.array(z.object({ id: slug, name: label })),
      pagination: z.object({ next: z.int().nullable() }).optional(),
    }),
    async (c, a) =>
      (
        await c.json(
          '/v9/projects' + query(a.teamId) + (a.until === undefined ? '' : '&until=' + a.until),
        )
      ).data,
  ),
  get_deployment: operation(
    z.strictObject(deployment),
    z.object({
      id: slug,
      name: label,
      readyState: label,
      projectId: extra(label),
      target: extra(label),
      createdAt: extra(z.int()),
      inspectorUrl: extra(page),
    }),
    async (c, a) => (await c.json('/v13/deployments/' + a.deploymentId + query(a.teamId))).data,
  ),
  get_build_logs: operation(
    z.strictObject(deployment),
    z.array(log),
    async (c, a) =>
      (
        await c.json(
          '/v3/deployments/' + a.deploymentId + '/events' + query(a.teamId) + '&follow=0',
        )
      ).data,
  ),
  get_runtime_logs: operation(z.strictObject(target), z.array(runtime), async (c, a) => {
    const response = await c.send(
      '/v1/projects/' +
        a.projectId +
        '/deployments/' +
        a.deploymentId +
        '/runtime-logs' +
        query(a.teamId),
    );
    try {
      return response.bytes
        .toString()
        .split('\n')
        .filter(Boolean)
        .map((line): unknown => JSON.parse(line));
    } catch {
      return invalid();
    }
  }),
  list_env_names: operation(
    z.strictObject(project),
    z.object({ envs: z.array(name) }).transform((d) => d.envs.map((v) => v.key)),
    async (c, a) =>
      (await c.json('/v9/projects/' + a.projectId + '/env' + query(a.teamId) + '&decrypt=false'))
        .data,
  ),
  promote: operation(
    z.strictObject(target),
    z.object({ accepted: z.literal(true) }),
    async (c, a) => {
      const result = await c.json(
        '/v10/projects/' + a.projectId + '/promote/' + a.deploymentId + query(a.teamId),
        { method: 'POST' },
      );
      parse(z.strictObject({}), result.data);
      return { accepted: true };
    },
  ),
  set_env: operation(
    z.strictObject({
      ...project,
      key: z.string().regex(/^[a-zA-Z_][a-zA-Z0-9_]{0,254}$/),
      target: z.enum(['production', 'preview']),
      formId: SecureFormIdSchema.optional(),
    }),
    name,
    async (c, a) => {
      if (!c.environmentValue) return unavailable();
      c.clean(a);
      const value = await c.environmentValue({
        ...a,
        origin: c.origin,
        accountId: c.accountId,
        signal: c.signal,
      });
      if (!value || value.trimStart().startsWith('secret://')) return invalid();
      c.clean(value);
      const reply = await c.json('/v10/projects/' + a.projectId + '/env' + query(a.teamId), {
        ...post({ key: a.key, target: [a.target], type: 'sensitive', value }),
        singleAttempt: true,
      });
      const result = z
        .object({
          created: z.object({ key: z.literal(a.key) }),
          failed: z.array(z.unknown()).max(0).optional(),
        })
        .safeParse(reply.data);
      if (!result.success) throw new KodaError('run.outcome_unknown');
      return result.data.created;
    },
  ),
};
