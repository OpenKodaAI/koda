import type { TFunction } from 'i18next';
import {
  Folder,
  FolderGit2,
  GitPullRequest,
  GitPullRequestDraft,
  GitMerge,
  Settings2,
  Workflow,
} from 'lucide-react';
import type { AgentStatus } from '@/design-system/primitives';
import type {
  Agent,
  Conversation,
  Provider,
  PullRequest,
  Repo,
  SearchHit,
  Task,
  TaskStatus,
} from '@/domain';
import { legacyEntityId, type CoreAutomation } from '@/services';
import { hasGit, projectName } from '@/services/code';
import type { RegisteredCommand } from '../store';
import { SETTINGS_SECTIONS } from './built-in-commands';
import type { SearchItem } from './results';
import { roleLabel } from '@/shared/lib/role-label';

export interface SearchData {
  agents: Agent[];
  conversations: Conversation[];
  tasks: Task[];
  automations: CoreAutomation[];
  repos: (Pick<Repo, 'id' | 'name' | 'owner' | 'git'> & {
    worktrees: Pick<Repo['worktrees'][number], 'name' | 'branch'>[];
  })[];
  pullRequests: Pick<
    PullRequest,
    'repoId' | 'number' | 'title' | 'sourceBranch' | 'state' | 'author'
  >[];
  providers: Provider[];
  /** `search.home`: what waits for the person, most urgent first. */
  needsYou: SearchHit[];
  /** The lead of the team; none when nobody was chosen or it stopped working. */
  lead?: Agent | undefined;
}

const taskStatus: Record<TaskStatus, AgentStatus> = {
  backlog: 'idle',
  'needs-you': 'needs-you',
  planned: 'queued',
  'in-progress': 'working',
  'in-review': 'queued',
  done: 'done',
  cancelled: 'idle',
};

const prIcon = {
  open: GitPullRequest,
  draft: GitPullRequestDraft,
  merged: GitMerge,
  closed: GitPullRequest,
};

/** Registered commands win over built-ins with the same id or the same translated title. */
export function mergeCommands(
  registered: RegisteredCommand[],
  builtIns: RegisteredCommand[],
  t: TFunction,
): RegisteredCommand[] {
  const title = (command: RegisteredCommand) => t(command.titleKey, { ns: command.namespace });
  const ids = new Set(registered.map((command) => command.id));
  const titles = new Set(registered.map((command) => title(command).toLowerCase()));
  return [
    ...registered,
    ...builtIns.filter(
      (command) => !ids.has(command.id) && !titles.has(title(command).toLowerCase()),
    ),
  ];
}

export function commandItem(command: RegisteredCommand, t: TFunction): SearchItem {
  return {
    id: `command:${command.id}`,
    group: 'commands',
    title: t(command.titleKey, { ns: command.namespace }),
    subtitle: t(`commandGroups.${command.group}`, { ns: 'search' }),
    keywords: command.keywords,
    meta: command.shortcut ? { kind: 'shortcut', keys: command.shortcut } : undefined,
    leading: { kind: 'icon', icon: command.icon },
    run: command.run,
  };
}

/** Flattens everything searchable into one list of items. */
export function buildIndex(
  data: SearchData,
  commands: RegisteredCommand[],
  t: TFunction,
): SearchItem[] {
  const agentById = new Map(data.agents.map((agent) => [agent.id, agent]));
  const items: SearchItem[] = [];

  for (const agent of data.agents) {
    items.push({
      id: `agent:${agent.id}`,
      group: 'agents',
      title: agent.name,
      subtitle: agent.activity ?? roleLabel(agent.role),
      keywords: [agent.role, roleLabel(agent.role)],
      meta: agent.activity ? { kind: 'text', text: roleLabel(agent.role) } : undefined,
      leading: { kind: 'agent', agent },
      href: `/agents/${agent.id}`,
    });
  }

  for (const conversation of data.conversations) {
    const members = conversation.agentIds.flatMap((id) => agentById.get(id) ?? []);
    const channel = conversation.kind === 'channel';
    items.push({
      id: `conversation:${conversation.id}`,
      group: 'conversations',
      title: channel ? `#${conversation.title}` : conversation.title,
      subtitle: conversation.preview,
      keywords: [conversation.tag ?? '', ...members.map((agent) => agent.name)],
      meta: { kind: 'time', at: conversation.updatedAt },
      leading:
        channel || !members[0]
          ? { kind: 'channel', agents: members }
          : { kind: 'agent', agent: members[0] },
      href: `/chat/${conversation.id}`,
      channel,
    });
  }

  for (const task of data.tasks) {
    const assignee = task.assigneeAgentId ? agentById.get(task.assigneeAgentId) : undefined;
    items.push({
      id: `task:${task.id}`,
      group: 'tasks',
      title: task.title,
      subtitle: [task.key, assignee?.name].filter(Boolean).join(' · '),
      keywords: [task.key, ...task.labels],
      meta: { kind: 'time', at: task.updatedAt },
      leading: { kind: 'status', status: taskStatus[task.status] },
      href: `/tasks/${task.id}`,
    });
  }

  for (const automation of data.automations) {
    items.push({
      id: `automation:${automation.id}`,
      group: 'automations',
      title: automation.name,
      subtitle: agentById.get(legacyEntityId(automation.agentId ?? ''))?.name,
      keywords: [automation.description],
      leading: { kind: 'icon', icon: Workflow },
      href: `/automations/${automation.id}`,
    });
  }

  for (const repo of data.repos) {
    items.push({
      id: `repo:${repo.id}`,
      group: 'projects',
      title: projectName(repo),
      subtitle: hasGit(repo)
        ? repo.worktrees.map((worktree) => worktree.branch).join(' · ')
        : undefined,
      keywords: hasGit(repo) ? repo.worktrees.map((worktree) => worktree.name) : [],
      leading: { kind: 'icon', icon: hasGit(repo) ? FolderGit2 : Folder },
      href: `/code/${repo.id}`,
    });
  }

  for (const pr of data.pullRequests) {
    const repo = data.repos.find((entry) => entry.id === pr.repoId);
    items.push({
      id: `pr:${pr.repoId}:${pr.number}`,
      group: 'projects',
      title: pr.title,
      subtitle: [repo ? `${repo.owner}/${repo.name}` : pr.repoId, pr.sourceBranch].join(' · '),
      keywords: [`#${pr.number}`, String(pr.number), pr.author.name],
      meta: { kind: 'text', text: `#${pr.number}` },
      leading: { kind: 'icon', icon: prIcon[pr.state] },
      href: `/code/${pr.repoId}/pulls/${pr.number}`,
    });
  }

  for (const command of commands) items.push(commandItem(command, t));

  // "Configure <agent>" for each agent the data layer lists, with its real id (never a fixture).
  for (const agent of data.agents) {
    items.push({
      id: `command:agents.configure.${agent.id}`,
      group: 'commands',
      title: t('commands.configureAgent', { ns: 'search', name: agent.name }),
      subtitle: t('commandGroups.actions', { ns: 'search' }),
      keywords: [agent.name, 'agent', 'settings', 'configure'],
      leading: { kind: 'icon', icon: Settings2 },
      href: `/agents/${agent.id}`,
    });
  }

  for (const section of SETTINGS_SECTIONS) {
    items.push({
      id: `settings:${section.slug}`,
      group: 'settings',
      title: t(`settings.${section.slug}`, { ns: 'search' }),
      subtitle: t('settingsSubtitle', { ns: 'search' }),
      keywords: [section.slug, 'settings', 'preferences'],
      leading: { kind: 'icon', icon: section.icon },
      href: `/settings/${section.slug}`,
    });
  }

  for (const provider of data.providers) {
    items.push({
      id: `provider:${provider.id}`,
      group: 'settings',
      title: provider.name,
      subtitle: t(`providerStatus.${provider.status}`, { ns: 'search' }),
      keywords: ['provider', 'model', ...provider.models.map((model) => model.name)],
      leading: { kind: 'provider', brand: provider.brand },
      href: '/providers',
    });
  }

  return items;
}

/** Resolves remembered paths to items; falls back to the latest conversations to fill up. */
export function recentItems(
  recents: string[],
  index: SearchItem[],
  data: SearchData,
  count = 6,
): SearchItem[] {
  const byHref = new Map<string, SearchItem>();
  for (const item of index) if (item.href && !byHref.has(item.href)) byHref.set(item.href, item);
  const out: SearchItem[] = [];
  const seen = new Set<string>();
  const add = (item: SearchItem | undefined) => {
    if (!item || seen.has(item.id) || out.length >= count) return;
    seen.add(item.id);
    out.push(item);
  };
  for (const path of recents) add(byHref.get(path));
  const latest = [...data.conversations].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  for (const conversation of latest) add(byHref.get(`/chat/${conversation.id}`));
  return out;
}
