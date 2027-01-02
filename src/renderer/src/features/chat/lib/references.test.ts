import { expect, it } from 'vitest';
import { linkMentions } from './mentions';
import { chatReferences, type ReferenceSources } from './references';

const gmail = {
  ...{ id: 'gmail', name: 'Gmail', brand: 'gmail', kind: 'native', status: 'connected' },
  ...{ agentIds: ['nova'], accounts: [{ name: 'ana@acme.dev' }, { name: 'time@acme.dev' }] },
};
const notion = {
  ...{ id: 'notion', name: 'Notion', brand: 'notion', kind: 'remote-mcp', status: 'available' },
  ...{ agentIds: [], accounts: [] },
};
const sources: ReferenceSources = {
  integrations: [gmail, notion, { ...notion, id: 'webhook', name: 'Webhooks', kind: 'link' }],
  servers: [
    { id: 'mcp_1', name: 'docs', enabled: true, origin: 'manual' },
    { id: 'mcp_2', name: 'notion-server', enabled: true, origin: 'integration' },
    { id: 'mcp_4', name: 'gmail', enabled: true, origin: 'manual' },
    { id: 'mcp_3', name: 'antigo', enabled: false, origin: 'manual' },
  ],
  knowledge: [{ id: 'kno_2', name: 'plano.md', status: 'indexing' }],
  tasks: [{ id: 'tsk_1', key: 'KODA-1', title: 'Corrigir o login' }],
};
const list = (agentId?: string) => chatReferences(sources, agentId, (id) => `/i/${id}`);

it('L19 AC 41: names the connections, servers, sources and tasks, each with its place', () => {
  expect(list('nova')).toEqual([
    {
      ...{ id: 'integration:gmail', name: 'Gmail', brand: 'gmail', reference: 'integration' },
      ...{ detail: 'ana@acme.dev, time@acme.dev', href: '/i/gmail', offered: true },
    },
    {
      ...{ id: 'integration:notion', name: 'Notion', brand: 'notion', reference: 'integration' },
      ...{ href: '/i/notion', offered: false, blocked: true },
    },
    {
      ...{ id: 'server:mcp_1', name: 'docs', reference: 'server' },
      ...{ href: '/integrations', offered: true },
    },
    {
      ...{ id: 'server:mcp_3', name: 'antigo', reference: 'server' },
      ...{ href: '/integrations', offered: false },
    },
    {
      ...{ id: 'knowledge:kno_2', name: 'kno_2', label: 'plano.md', reference: 'knowledge' },
      ...{ href: '/agents/nova?section=knowledge', offered: false },
    },
    {
      ...{ id: 'task:tsk_1', name: 'KODA-1', detail: 'Corrigir o login', reference: 'task' },
      ...{ href: '/tasks/tsk_1', offered: true },
    },
  ]);
});

it('R385: a message names a source by its identifier, and only the person sees its title', () => {
  const [source] = list('nova').filter(({ reference }) => reference === 'knowledge');
  expect(linkMentions('veja @kno_2', [source!])).toBe('veja [@kno\\_2](#mention:knowledge:kno_2)');
});

it('L19 AC 41: says which connection the agent has no access to yet', () => {
  expect(list('juno').find(({ name }) => name === 'Gmail')).toMatchObject({ blocked: true });
});

it('has nothing to name while nothing has answered', () => {
  expect(chatReferences({}, undefined, String)).toEqual([]);
});
