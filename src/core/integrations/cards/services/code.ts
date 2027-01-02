import type { ActionRule, CardRule, ServiceCards } from '../ports';

/** Repositories, deployments and what watches them. */

const github: CardRule = {
  kind: 'issue',
  paths: {
    ref: ['number'],
    key: ['number'],
    author: ['user.login'],
    url: ['html_url'],
  },
  data: { owner: ['args.owner'], repo: ['args.repo'] },
};
const gitlab: CardRule = {
  kind: 'issue',
  paths: { ref: ['iid'], key: ['iid'], url: ['web_url'] },
  data: { project: ['args.project'] },
};
const bitbucket: CardRule = {
  kind: 'issue',
  paths: {
    ref: ['id'],
    key: ['id'],
    url: ['links.html.href'],
    author: ['author.display_name'],
    at: ['updated_on'],
  },
  data: { workspace: ['args.workspace'], repo: ['args.repo'] },
};
const vercel: CardRule = {
  kind: 'deployment',
  paths: {
    ref: ['uid', 'id'],
    state: ['readyState', 'state'],
    place: ['target'],
    text: ['meta.githubCommitMessage'],
    at: ['createdAt', 'created'],
    url: ['inspectorUrl'],
  },
  data: {
    teamId: ['args.teamId'],
    projectId: ['projectId', 'args.projectId'],
    name: ['name'],
  },
};
const sentry: CardRule = {
  kind: 'alert',
  list: ['issues'],
  paths: {
    ref: ['shortId', 'id'],
    key: ['shortId'],
    url: ['permalink'],
    text: ['culprit', 'metadata.value'],
    priority: ['level'],
    at: ['lastSeen'],
  },
  args: { title: ['issueUrl', 'issueId'], url: ['issueUrl'] },
  data: { organizationSlug: ['args.organizationSlug'], regionUrl: ['args.regionUrl'] },
  prose: true,
};
const pagerduty: CardRule = {
  kind: 'alert',
  list: ['incidents', 'response'],
  paths: { key: ['incident_number'], url: ['html_url'], at: ['created_at'] },
};
const datadog: CardRule = {
  kind: 'alert',
  list: ['monitors'],
  paths: { state: ['overall_state', 'status'], at: ['modified'] },
  args: { title: ['name'] },
  page: ({ ref }) =>
    /^\d{1,20}$/.test(ref) ? `https://app.datadoghq.com/monitors/${ref}` : undefined,
};
const container: CardRule = {
  kind: 'resource',
  list: ['containers', 'images'],
  paths: {
    ref: ['id', 'Id', 'ID', 'name'],
    title: ['name', 'Names', 'Names[]', 'names[]', 'RepoTags[]', 'repository'],
    state: ['State', 'state'],
    text: ['image', 'Image', 'Status'],
  },
};

const resolveSentry = (args: ActionRule['args']): ActionRule => ({
  action: 'resolve',
  tool: 'update_issue',
  args,
  after: () => ({ state: { label: 'resolved', tone: 'success' } }),
});
const acknowledge = (name: string): ActionRule => ({
  action: 'acknowledge',
  tool: 'acknowledge_incident',
  args: ({ ref }) => ({ [name]: ref }),
  after: () => ({ state: { label: 'acknowledged', tone: 'warning' } }),
});

export const code: Readonly<Record<string, ServiceCards>> = {
  github: {
    tools: {
      list_repositories: {
        kind: 'resource',
        paths: { title: ['full_name'], url: ['html_url'] },
      },
      list_pull_requests: github,
      list_issues: github,
      list_workflows: { kind: 'resource', list: ['workflows'], paths: { url: ['html_url'] } },
      create_pull_request: { ...github, outcome: 'created' },
      update_pull_request: { ...github, outcome: 'changed' },
    },
    actions: {
      issue: [
        {
          action: 'comment',
          tool: 'comment_issue',
          args: ({ ref, data }, body) => ({ ...data, issue_number: Number(ref), body }),
        },
      ],
    },
  },
  gitlab: {
    tools: {
      list_repositories: { kind: 'resource', paths: { title: ['path_with_namespace'] } },
      list_merge_requests: gitlab,
      list_issues: gitlab,
      list_pipelines: {
        kind: 'deployment',
        paths: { title: ['ref', 'id'], branch: ['ref'], commit: ['sha'] },
      },
      create_merge_request: { ...gitlab, outcome: 'created' },
      update_merge_request: { ...gitlab, outcome: 'changed' },
    },
  },
  bitbucket: {
    pages: ['bitbucket.org'],
    tools: {
      list_repositories: {
        kind: 'resource',
        paths: { ref: ['uuid'], title: ['full_name'], url: ['links.html.href'] },
      },
      list_pull_requests: bitbucket,
      create_pull_request: { ...bitbucket, outcome: 'created' },
      update_pull_request: { ...bitbucket, outcome: 'changed' },
      listBitbucketRepoPullRequests: bitbucket,
      getBitbucketRepoPullRequest: bitbucket,
      listBitbucketRepositories: {
        kind: 'resource',
        paths: { ref: ['uuid'], title: ['full_name'], url: ['links.html.href'] },
      },
    },
    actions: {
      issue: [
        {
          action: 'comment',
          tool: 'comment',
          args: ({ ref, data }, body) =>
            data['workspace'] && data['repo'] ? { ...data, issueId: Number(ref), body } : null,
        },
      ],
    },
  },
  vercel: {
    pages: ['vercel.com'],
    tools: {
      list_deployments: vercel,
      get_deployment: vercel,
      list_projects: { kind: 'resource', list: ['projects'] },
      redeploy: { ...vercel, outcome: 'created', args: { title: ['name'] } },
    },
    actions: {
      deployment: [
        {
          action: 'promote',
          tool: 'promote',
          args: ({ ref, data, place }) =>
            data['teamId'] && data['projectId'] && place !== 'production'
              ? { teamId: data['teamId'], projectId: data['projectId'], deploymentId: ref }
              : null,
        },
        {
          action: 'redeploy',
          tool: 'redeploy',
          args: ({ ref, data }) =>
            data['teamId'] && data['name']
              ? { teamId: data['teamId'], deploymentId: ref, name: data['name'] }
              : null,
        },
      ],
    },
  },
  cloudflare: {
    pages: ['dash.cloudflare.com'],
    tools: {
      workers_list: { kind: 'resource', list: ['workers'], paths: { title: ['name', 'id'] } },
      workers_get_worker: { kind: 'resource', paths: { title: ['name', 'id'] } },
      workers_deploy: { kind: 'deployment', outcome: 'created' },
    },
  },
  docker: {
    tools: {
      list_containers: container,
      list_images: container,
      restart_container: {
        ...container,
        outcome: 'changed',
        args: { title: ['name', 'container', 'container_id', 'id'] },
      },
    },
    actions: {
      resource: ['name', 'container', 'container_id', 'id'].map((name) => ({
        action: 'restart' as const,
        tool: 'restart_container',
        args: ({ ref }) => ({ [name]: ref }),
      })),
    },
  },
  sentry: {
    pages: ['.sentry.io'],
    tools: {
      search_issues: sentry,
      get_issue_details: sentry,
      update_issue: { ...sentry, outcome: 'changed' },
    },
    actions: {
      alert: [
        resolveSentry(({ ref, data }) =>
          data['organizationSlug'] && !ref.startsWith('https:')
            ? { ...data, issueId: ref, status: 'resolved' }
            : null,
        ),
        resolveSentry(({ url }) =>
          url && /\/issues\//.test(url) ? { issueUrl: url, status: 'resolved' } : null,
        ),
      ],
    },
  },
  pagerduty: {
    pages: ['.pagerduty.com'],
    tools: {
      list_incidents: pagerduty,
      get_incident: pagerduty,
      acknowledge_incident: { ...pagerduty, outcome: 'changed' },
      list_oncalls: {
        kind: 'contact',
        list: ['oncalls', 'response'],
        paths: {
          ref: ['user.id'],
          title: ['user.name', 'user.summary'],
          place: ['schedule.summary', 'escalation_policy.summary'],
          at: ['start'],
          until: ['end'],
        },
      },
    },
    actions: { alert: ['incident_id', 'incidentId', 'id'].map(acknowledge) },
  },
  datadog: {
    pages: ['.datadoghq.com', '.datadoghq.eu'],
    tools: {
      get_datadog_monitor: datadog,
      create_datadog_monitor: { ...datadog, outcome: 'created' },
      update_datadog_monitor: { ...datadog, outcome: 'changed' },
    },
  },
  'hugging-face': {
    pages: ['huggingface.co'],
    tools: {
      model_search: { kind: 'resource', list: ['models'], paths: { title: ['id', 'name'] } },
      dataset_search: { kind: 'resource', list: ['datasets'], paths: { title: ['id', 'name'] } },
      hub_repo_details: { kind: 'resource', paths: { title: ['id', 'name'] } },
    },
  },
};
