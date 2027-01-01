import { CircleDot, GitPullRequest, Link2, MessageSquare, Plus, X } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import type { Task } from '@/domain';
import { Button, Input } from '@/design-system/primitives';
import { isOpenableExternalUrl, type InputOf } from '@/services';
import { useHold } from '@/shared/hooks/use-hold';
import { onTask } from '../store/task-commands';

export interface TaskLinksProps {
  taskId: string;
  links: Task['links'];
}

const icons = {
  'pull-request': GitPullRequest,
  conversation: MessageSquare,
  issue: CircleDot,
  url: Link2,
} as const;

type TaskLink = Task['links'][number];
type LinkId = InputOf<'tasks.removeLink'>['linkId'];

const target =
  'inline-flex min-w-0 items-center gap-1.5 rounded-md px-2 outline-none hover:text-fg focus-visible:outline-2 focus-visible:outline-ring';

/** A place in Koda opens here, a web address in the browser; anything else is only text. */
function LinkTarget({ link }: { link: TaskLink }) {
  const { t } = useTranslation('tasks');
  const Icon = icons[link.kind];
  const body = (
    <>
      <Icon strokeWidth={1.75} className="size-3.5 shrink-0 text-fg-muted" aria-hidden />
      <span className="sr-only">{t(`links.${link.kind}`)}: </span>
      <span className="truncate">{link.label}</span>
    </>
  );
  if (link.href.startsWith('/') && !link.href.startsWith('//'))
    return (
      <Link to={link.href} className={target}>
        {body}
      </Link>
    );
  if (isOpenableExternalUrl(link.href, 'link'))
    return (
      <a href={link.href} target="_blank" rel="noreferrer" className={target}>
        {body}
      </a>
    );
  return <span className={target}>{body}</span>;
}

/** Pull request / conversation / issue / web chips that jump to the linked place. */
export function TaskLinks({ taskId, links }: TaskLinksProps) {
  const { t } = useTranslation('tasks');
  const [adding, setAdding] = useState(false);
  return (
    <div className="flex flex-col gap-2">
      <ul className="flex flex-wrap gap-1.5">
        {links.map((link) => (
          <li
            key={link.id ?? `${link.kind}:${link.href}`}
            className="inline-flex h-control-sm max-w-full items-center rounded-md bg-hover text-xs text-fg-secondary"
          >
            <LinkTarget link={link} />
            {link.id ? (
              <button
                type="button"
                aria-label={t('links.remove', { name: link.label })}
                onClick={() =>
                  void onTask(taskId, 'tasks.removeLink', { linkId: link.id as LinkId })
                }
                className="mr-1 inline-flex size-4 shrink-0 items-center justify-center rounded-xs text-fg-muted outline-none hover:text-fg focus-visible:outline-2 focus-visible:outline-ring"
              >
                <X strokeWidth={1.75} className="size-3" aria-hidden />
              </button>
            ) : null}
          </li>
        ))}
        {links.length === 0 && !adding ? (
          <li className="text-sm text-fg-muted">{t('drawer.noLinks')}</li>
        ) : null}
      </ul>
      {adding ? (
        <AddLink taskId={taskId} onClose={() => setAdding(false)} />
      ) : (
        <Button
          size="xs"
          variant="ghost"
          className="self-start"
          icon={<Plus strokeWidth={1.75} />}
          onClick={() => setAdding(true)}
        >
          {t('links.add')}
        </Button>
      )}
    </div>
  );
}

function AddLink({ taskId, onClose }: { taskId: string; onClose: () => void }) {
  const { t } = useTranslation('tasks');
  const [href, setHref] = useState('');
  const [label, setLabel] = useState('');
  const [invalid, setInvalid] = useState(false);
  const [busy, setBusy] = useState(false);
  const form = useHold<HTMLFormElement>(busy);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const address = href.trim();
    if (!isOpenableExternalUrl(address, 'link')) {
      setInvalid(true);
      return;
    }
    setBusy(true);
    const added = await onTask(taskId, 'tasks.addLink', {
      kind: 'url',
      href: address,
      label: label.trim() || new URL(address).hostname,
    });
    if (added) onClose();
    else setBusy(false);
  };
  return (
    <form ref={form} onSubmit={(event) => void submit(event)} className="flex flex-col gap-1.5">
      <div className="flex gap-1.5">
        <Input
          autoFocus
          size="sm"
          value={href}
          invalid={invalid}
          onChange={(event) => {
            setHref(event.target.value);
            setInvalid(false);
          }}
          placeholder="https://"
          aria-label={t('links.address')}
          containerClassName="flex-1"
        />
        <Input
          size="sm"
          value={label}
          maxLength={200}
          onChange={(event) => setLabel(event.target.value)}
          placeholder={t('links.name')}
          aria-label={t('links.name')}
          containerClassName="w-32"
        />
      </div>
      {invalid ? (
        <p role="alert" className="text-xs text-danger">
          {t('errors:tasks.bad_link')}
        </p>
      ) : null}
      <div className="flex gap-1.5">
        <Button size="xs" type="submit">
          {t('common:actions.add')}
        </Button>
        <Button size="xs" variant="ghost" onClick={onClose}>
          {t('common:actions.cancel')}
        </Button>
      </div>
    </form>
  );
}
