import { Plus } from 'lucide-react';
import { motion } from 'motion/react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import type { AgentTemplate } from '@/domain';
import { Button, ConfirmDialog, EmptyState, Skeleton, toast } from '@/design-system/primitives';
import { Mascot } from '@/design-system/mascots';
import { listItem, stagger, useVariants } from '@/design-system/motion';
import { useModelViews } from '@/services';
import { deleteTemplate, renameTemplate, restoreTemplate } from '../store/templates-store';
import { useTemplates } from '../store/use-templates';
import { TemplateCard } from './TemplateCard';
import { TemplateNameDialog } from './TemplateNameDialog';

const grid = 'grid grid-cols-[repeat(auto-fill,minmax(400px,1fr))] gap-3';
const gridStagger = stagger();

/** The Templates tab of /agents: the user's saved templates, newest first. */
export function TemplateGallery() {
  const { t } = useTranslation('agents');
  const templates = useTemplates();
  const models = useModelViews();
  // The target outlives `open` so dialogs keep their text while they animate out.
  const [target, setTarget] = useState<AgentTemplate | null>(null);
  const [dialog, setDialog] = useState<'rename' | 'delete' | null>(null);
  const openDialog = (kind: 'rename' | 'delete', template: AgentTemplate) => {
    setTarget(template);
    setDialog(kind);
  };
  const [now] = useState(() => new Date());
  const container = useVariants(gridStagger);
  const item = useVariants(listItem);

  if (templates.status !== 'ready') {
    return (
      <div className={grid}>
        {Array.from({ length: 2 }, (_, i) => (
          <Skeleton key={i} className="h-24 rounded-xl" />
        ))}
      </div>
    );
  }

  const confirmDelete = () => {
    if (!target) return;
    const removed = target;
    const undo = () => void restoreTemplate(removed.id).catch(() => undefined);
    const done = () =>
      toast({
        tone: 'success',
        title: t('templates.deleted', { name: removed.name }),
        action: { label: t('common:actions.undo'), onClick: undo },
      });
    void deleteTemplate(removed.id).then(done, () => undefined);
  };

  const modelName = (id: string | undefined) =>
    id ? models.data?.find((model) => model.id === id)?.name : undefined;

  return (
    <>
      {templates.data.length === 0 ? (
        <EmptyState
          icon={
            <Mascot
              spec={{ seed: 'empty-templates', shape: 'capsule', hue: 'lagoon', accessory: 'none' }}
              mood="idle"
              size="2xl"
            />
          }
          title={t('templates.emptyTitle')}
          description={t('templates.emptyHint')}
          action={
            <Button asChild variant="primary" icon={<Plus strokeWidth={1.75} />}>
              <Link to="/agents/new">{t('templates.emptyAction')}</Link>
            </Button>
          }
        />
      ) : (
        <motion.ul
          aria-label={t('templates.listLabel')}
          className={grid}
          variants={container}
          initial="hidden"
          animate="visible"
        >
          {templates.data.map((template) => (
            <motion.li key={template.id} variants={item} layout="position">
              <TemplateCard
                template={template}
                modelName={modelName(template.modelId)}
                now={now}
                onRename={() => openDialog('rename', template)}
                onDelete={() => openDialog('delete', template)}
              />
            </motion.li>
          ))}
        </motion.ul>
      )}
      <TemplateNameDialog
        open={dialog === 'rename'}
        onOpenChange={(open) => !open && setDialog(null)}
        title={t('templates.renameTitle')}
        initialName={target?.name ?? ''}
        ignoreId={target?.id}
        confirmLabel={t('common:actions.rename')}
        onSubmit={(name) => {
          if (target) void renameTemplate(target.id, name).catch(() => undefined);
        }}
      />
      <ConfirmDialog
        open={dialog === 'delete'}
        onOpenChange={(open) => !open && setDialog(null)}
        title={t('templates.deleteTitle', { name: target?.name ?? '' })}
        description={t('templates.deleteHint')}
        confirmLabel={t('common:actions.delete')}
        cancelLabel={t('common:actions.cancel')}
        closeLabel={t('common:actions.close')}
        onConfirm={confirmDelete}
      />
    </>
  );
}
