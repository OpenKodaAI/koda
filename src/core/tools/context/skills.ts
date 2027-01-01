import * as z from 'zod';
import { SkillSlugSchema } from '@koda/contracts/entities/skills';
import { loadToolNames } from '../meta/tool-search';
import { defineTool, type ToolCtx } from '../registry/spec';
import type { ContextTools } from './ports';
import { read, reading, runOf, searchView, used, write } from './run';

function send(deps: ContextTools, op: 'create_skill' | 'revise_skill') {
  return async (input: unknown, ctx: ToolCtx, askReasons?: string[]) => {
    const run = runOf(deps.db, ctx);
    const level = deps.taint.state(ctx.sessionId);
    const result = await deps.skills.write({
      agentId: ctx.agentId,
      rootRunId: run.rootRunId,
      runId: ctx.runId,
      callId: ctx.stepId,
      external: run.external,
      tainted: level === 'tainted',
      exposed: level === 'exposed',
      mode: run.mode,
      depth: run.depth,
      sources: run.sources ? z.array(z.string()).parse(JSON.parse(run.sources)) : [],
      ...(askReasons ? { askReasons } : {}),
      op,
      input,
    });
    return { output: result };
  };
}

export function skillTools(deps: ContextTools) {
  const { skills } = deps;
  const create = send(deps, 'create_skill');
  const revise = send(deps, 'revise_skill');
  const load = z.strictObject({ name: SkillSlugSchema });
  const audience = (ctx: ToolCtx) => ({ external: runOf(deps.db, ctx).external });
  return [
    defineTool({
      ...read,
      name: 'skill_search',
      group: 'skills',
      description:
        'Find skills by name, title or description. Only available skills can be loaded.',
      input: z.strictObject({ query: z.string().min(1), limit: z.int().min(1).max(10).default(5) }),
      view: searchView,
      async execute({ query, limit }, ctx) {
        return { output: { skills: skills.search(ctx.agentId, query, limit, audience(ctx)) } };
      },
    }),
    defineTool({
      ...read,
      concurrency: 'serial',
      name: 'load_skill',
      group: 'skills',
      description:
        'Load instructions and list the files of an available skill. Its permitted tools are loaded for the next model step.',
      input: load,
      view: { ...used, target: ({ name }) => name },
      async execute({ name }, ctx) {
        const skill = skills.loadInvoked(ctx.agentId, name, ctx.stepId, audience(ctx));
        loadToolNames(deps, ctx, skill.tools);
        return {
          output: {
            instructions: skill.instructions,
            files: skill.files.map(({ name, sizeBytes }) => ({ name, size: sizeBytes })),
          },
        };
      },
    }),
    defineTool({
      ...read,
      name: 'read_skill_file',
      group: 'skills',
      description:
        'Read a text file of an available skill by its relative path. This does not run scripts.',
      input: load.extend({ file: z.string().min(1).max(512) }),
      view: { ...reading, target: ({ name, file }) => name + '/' + file },
      async execute({ name, file }, ctx) {
        const content = await skills.readText(ctx.agentId, name, file, audience(ctx));
        return { output: { content } };
      },
    }),
    defineTool({
      ...write,
      name: 'create_skill',
      group: 'skills',
      persistence: 'skill',
      description:
        'Create a reusable skill for this agent, including optional plain-text files. Global skills always require approval.',
      input: skills.inputs.create_skill,
      view: used,
      execute: create,
      propose: create,
    }),
    defineTool({
      ...write,
      name: 'revise_skill',
      group: 'skills',
      persistence: 'skill',
      description:
        'Revise a skill with a required change note. Omit each field that should remain unchanged.',
      input: skills.inputs.revise_skill,
      view: used,
      execute: revise,
      propose: revise,
    }),
  ];
}
