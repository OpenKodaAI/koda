import { EllipsisVertical, FolderPlus, GitBranch, Link2, Plus } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { KnowledgeItem } from '@/domain';
import { IconButton, Button, Input, Menu, MenuItem, toast } from '@/design-system/primitives';
import { pickGrants, runCommand, useDataLayer } from '@/services';
import { isRepository, linkItem, normalizeUrl } from '../lib/knowledge';

interface KnowledgeAddProps {
  agentId?: string;
  add: (items: KnowledgeItem[]) => void;
}

/**
 * One field for an address: a page is added as a link, a repository as a repository, and what was
 * recognised is what the button says. Folders and local repositories come from the menu.
 */
export function KnowledgeAdd({ agentId, add }: KnowledgeAddProps) {
  const { t } = useTranslation('agents');
  const layer = useDataLayer();
  const [address, setAddress] = useState('');
  const [ref, setRef] = useState('');
  const url = normalizeUrl(address);
  const local = layer.target !== 'pwa';
  const repository = !!agentId && local && !!url && isRepository(url);
  const clear = () => {
    setAddress('');
    setRef('');
  };

  const addLink = () => {
    if (!url) return;
    if (!agentId) {
      add([linkItem(url, new Date().toISOString())]);
      clear();
      return;
    }
    void runCommand('knowledge.addLink', { agentId, url })
      .then(clear)
      .catch(() => undefined);
  };
  const addRepository = () => {
    if (!url || !agentId) return;
    void runCommand('knowledge.addRepo', { agentId, source: { url }, ref: ref || undefined })
      .then(clear)
      .catch(() => undefined);
  };
  const submit = repository ? addRepository : addLink;

  async function pick(kind: 'folder' | 'repository') {
    if (!agentId) return;
    try {
      const [grant] = await pickGrants(layer, { kind: 'directory' });
      if (!grant) return;
      if (kind === 'repository')
        await runCommand('knowledge.addRepo', { agentId, source: { grant } });
      else await runCommand('knowledge.addFolder', { agentId, grant });
    } catch {
      toast({ tone: 'danger', title: t('indexing.warning') });
    }
  }

  return (
    <form
      className="flex flex-wrap gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <Input
        containerClassName="min-w-0 flex-1 basis-full sm:basis-48"
        leading={repository ? <GitBranch strokeWidth={1.75} /> : <Link2 strokeWidth={1.75} />}
        value={address}
        placeholder={t('knowledge.linkPlaceholder')}
        aria-label={t('knowledge.linkLabel')}
        onChange={(event) => setAddress(event.target.value)}
      />
      {repository && (
        <Input
          containerClassName="w-36 animate-fade-in"
          aria-label={t('indexing.ref')}
          value={ref}
          onChange={(event) => setRef(event.target.value)}
          placeholder={t('indexing.ref')}
        />
      )}
      {url ? (
        <Button
          type="submit"
          variant="secondary"
          className="animate-fade-in"
          icon={<Plus strokeWidth={1.75} />}
        >
          {t(repository ? 'indexing.repo' : 'knowledge.addLink')}
        </Button>
      ) : null}
      {agentId && local && (
        <Menu
          align="end"
          trigger={
            <IconButton label={t('knowledge.moreWays')}>
              <EllipsisVertical strokeWidth={1.75} />
            </IconButton>
          }
        >
          {repository && (
            <MenuItem icon={<Link2 strokeWidth={1.75} />} onSelect={addLink}>
              {t('knowledge.addLink')}
            </MenuItem>
          )}
          <MenuItem icon={<FolderPlus strokeWidth={1.75} />} onSelect={() => void pick('folder')}>
            {t('indexing.folder')}
          </MenuItem>
          <MenuItem
            icon={<GitBranch strokeWidth={1.75} />}
            onSelect={() => void pick('repository')}
          >
            {t('indexing.local')}
          </MenuItem>
        </Menu>
      )}
    </form>
  );
}
