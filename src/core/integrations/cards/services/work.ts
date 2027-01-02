import type { ActionRule, CardRule, ServiceCards } from '../ports';

/** Boards, tickets and pages. */

const linear: CardRule = {
  kind: 'issue',
  list: ['issues', 'issues.nodes'],
  paths: {
    ref: ['identifier', 'id'],
    key: ['identifier', 'id'],
    state: ['status', 'state.name'],
    priority: ['priority.name', 'priorityLabel'],
  },
};

const jira: CardRule = {
  kind: 'issue',
  list: ['issues', 'issues.nodes'],
  paths: { ref: ['key', 'id'], url: ['webUrl'] },
  data: { cloudId: ['args.cloudId'] },
};

const comment = (tool: string, args: ActionRule['args']): ActionRule => ({
  action: 'comment',
  tool,
  args,
});

const notion: CardRule = {
  kind: 'page',
  list: ['results', 'pages'],
  paths: {
    title: ['title', 'properties.title', 'properties.Name'],
    text: ['highlight', 'text'],
    at: ['timestamp', 'last_edited_time'],
  },
};

const confluence: CardRule = {
  kind: 'page',
  list: ['results', 'content.nodes'],
  paths: { place: ['space.name', 'spaceName'], url: ['webUrl', 'url'] },
  data: { cloudId: ['args.cloudId'] },
};

const asana: CardRule = {
  kind: 'issue',
  paths: {
    ref: ['gid'],
    title: ['name'],
    place: ['projects[].name', 'memberships[].project.name'],
    text: ['notes'],
    url: ['permalink_url'],
  },
};

const clickup: CardRule = {
  kind: 'issue',
  list: ['tasks', 'results'],
  paths: {
    key: ['custom_id'],
    assignee: ['assignees[].username'],
    place: ['list.name', 'hierarchy.project.name'],
    at: ['date_updated'],
    dueAt: ['due_date'],
  },
};

const trello: CardRule = {
  kind: 'issue',
  paths: { text: ['desc'], url: ['shortUrl'], at: ['dateLastActivity'], state: [] },
};

export const work: Readonly<Record<string, ServiceCards>> = {
  linear: {
    pages: ['linear.app'],
    tools: {
      list_issues: linear,
      search_issues: linear,
      get_issue: linear,
      create_issue: { ...linear, outcome: 'created' },
      update_issue: { ...linear, outcome: 'changed' },
      save_issue: { ...linear, outcome: 'changed' },
      list_projects: { kind: 'resource', list: ['projects', 'projects.nodes'] },
      list_cycles: {
        kind: 'resource',
        list: ['cycles', 'cycles.nodes'],
        paths: { title: ['name', 'number'] },
      },
    },
    actions: {
      issue: [
        comment('create_comment', ({ ref }, body) => ({ issueId: ref, body })),
        {
          action: 'complete',
          tool: 'update_issue',
          args: ({ ref }) => ({ id: ref, state: 'Done' }),
        },
        { action: 'complete', tool: 'save_issue', args: ({ ref }) => ({ id: ref, state: 'Done' }) },
      ],
    },
  },
  jira: {
    pages: ['.atlassian.net'],
    tools: {
      searchJiraIssuesUsingJql: jira,
      getJiraIssue: jira,
      createJiraIssue: { ...jira, outcome: 'created' },
      editJiraIssue: { ...jira, outcome: 'changed' },
      listJiraProjects: { kind: 'resource', list: ['values', 'projects'], paths: { key: ['key'] } },
    },
    actions: {
      issue: [
        comment('addOrEditJiraIssueComment', ({ ref, data }, body) =>
          data['cloudId']
            ? { cloudId: data['cloudId'], issueIdOrKey: ref, commentBody: body }
            : null,
        ),
        comment('addOrEditJiraIssueComment', ({ ref, data }, body) =>
          data['cloudId'] ? { cloudId: data['cloudId'], issueIdOrKey: ref, body } : null,
        ),
      ],
    },
  },
  asana: {
    pages: ['app.asana.com'],
    tools: {
      asana_search_tasks: asana,
      asana_get_task: asana,
      asana_get_project: { kind: 'resource', paths: { ref: ['gid'], text: ['notes'] } },
      asana_create_task: { ...asana, outcome: 'created' },
      asana_update_task: { ...asana, outcome: 'changed' },
    },
    actions: {
      issue: [
        {
          action: 'complete',
          tool: 'asana_update_task',
          args: ({ ref }) => ({ task_id: ref, completed: true }),
        },
      ],
    },
  },
  trello: {
    tools: {
      list_boards: { kind: 'resource', paths: { url: ['shortUrl'], text: ['desc'] } },
      list_cards: trello,
      search: { ...trello, list: ['cards'] },
      create_card: { ...trello, outcome: 'created' },
      move_card: { ...trello, outcome: 'changed' },
      update_card: { ...trello, outcome: 'changed' },
      archive_card: { ...trello, outcome: 'changed' },
    },
    actions: {
      issue: [
        comment('comment', ({ ref }, text) => ({ issueId: ref, text })),
        { action: 'archive', tool: 'archive_card', args: ({ ref }) => ({ issueId: ref }) },
      ],
    },
  },
  clickup: {
    pages: ['app.clickup.com'],
    tools: {
      clickup_search: clickup,
      clickup_get_task: clickup,
      clickup_get_document: { kind: 'page' },
      clickup_create_task: { ...clickup, outcome: 'created' },
      clickup_update_task: { ...clickup, outcome: 'changed' },
    },
  },
  notion: {
    pages: ['.notion.so', '.notion.com'],
    tools: {
      'notion-search': notion,
      'notion-fetch': notion,
      'notion-create-pages': { ...notion, outcome: 'created' },
      'notion-update-page': { ...notion, outcome: 'changed' },
    },
    actions: {
      page: [
        comment('notion-create-comment', ({ ref }, content) => ({
          page_id: ref,
          rich_text: [{ text: { content } }],
        })),
        comment('notion-create-comment', ({ ref }, content) => ({
          parent: { page_id: ref },
          rich_text: [{ text: { content } }],
        })),
      ],
    },
  },
  confluence: {
    pages: ['.atlassian.net'],
    tools: {
      searchConfluence: confluence,
      getConfluenceContent: confluence,
      listConfluenceContent: confluence,
      listConfluenceSpaces: { kind: 'resource', paths: { key: ['key'] } },
      createConfluenceContent: { ...confluence, outcome: 'created' },
      updateConfluenceContent: { ...confluence, outcome: 'changed' },
    },
    actions: {
      page: [
        comment('createConfluenceComment', ({ ref, data }, body) =>
          data['cloudId'] ? { cloudId: data['cloudId'], contentId: ref, body } : null,
        ),
        comment('createConfluenceComment', ({ ref, data }, body) =>
          data['cloudId'] ? { cloudId: data['cloudId'], pageId: ref, body } : null,
        ),
      ],
    },
  },
};
