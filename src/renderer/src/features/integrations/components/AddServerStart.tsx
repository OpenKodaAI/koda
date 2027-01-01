import { ArrowRight, ChevronRight, FolderInput, Library, PencilLine } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { IconButton, Input } from '@/design-system/primitives';
import { BrandIcon } from '@/design-system/brands';
import { readServer } from '../lib/mcp-paste';
import type { McpDraft } from '../lib/mcp';

export type OtherWay = 'registry' | 'import' | 'manual';

const ways = [
  { id: 'registry', icon: Library },
  { id: 'import', icon: FolderInput },
  { id: 'manual', icon: PencilLine },
] as const;

export interface AddServerStartProps {
  onRead: (draft: McpDraft) => void;
  onPick: (way: OtherWay) => void;
}

/** One field for whatever the server's page says to copy, and the other ways under it (L15 §9). */
export function AddServerStart({ onRead, onPick }: AddServerStartProps) {
  const { t } = useTranslation('integrations');
  const [text, setText] = useState('');
  const [failed, setFailed] = useState(false);
  const read = (value: string) => {
    const draft = readServer(value);
    setFailed(!draft);
    if (draft) onRead(draft);
  };
  return (
    <div className="flex flex-col gap-6">
      <form
        className="flex flex-col gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          read(text);
        }}
      >
        <Input
          autoFocus
          size="lg"
          value={text}
          spellCheck={false}
          invalid={failed}
          aria-label={t('mcpAdd.field')}
          placeholder={t('mcpAdd.placeholder')}
          onChange={(event) => {
            setText(event.target.value);
            setFailed(false);
          }}
          onPaste={(event) => {
            // What is pasted whole needs no second press; the JSON of another app has many lines.
            const pasted = event.clipboardData.getData('text');
            if (text || !readServer(pasted)) return;
            event.preventDefault();
            read(pasted);
          }}
          leading={<BrandIcon brand="mcp" size={18} label={null} color />}
          trailing={
            text.trim() ? (
              <IconButton type="submit" variant="primary" size="sm" label={t('mcpAdd.read')}>
                <ArrowRight strokeWidth={1.75} />
              </IconButton>
            ) : null
          }
        />
        {failed ? (
          <p role="alert" className="text-sm text-danger">
            {t('mcpAdd.unread')}
          </p>
        ) : null}
      </form>
      <ul className="-mx-3 flex flex-col">
        {ways.map(({ id, icon: Icon }) => (
          <li key={id}>
            <button
              type="button"
              onClick={() => onPick(id)}
              className="group/way flex h-13 w-full items-center gap-3.5 rounded-xl px-3 text-left text-base text-fg transition-colors duration-(--duration-fast) hover:bg-hover"
            >
              <Icon aria-hidden strokeWidth={1.75} className="size-4.5 text-fg-muted" />
              <span className="flex-1">{t(`mcpAdd.${id}`)}</span>
              <ChevronRight
                aria-hidden
                strokeWidth={1.75}
                className="size-4 text-fg-faint group-hover/way:text-fg-muted"
              />
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
