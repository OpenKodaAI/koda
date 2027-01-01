import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Field, Input } from '@/design-system/primitives';
import { FolderBrowser } from '../dialogs/FolderBrowser';

export interface HostFolderFieldProps {
  label: string;
  hint?: string;
  error?: string;
  placeholder?: string;
  value: string;
  onValueChange: (path: string) => void;
  /** The host to look in. Without one, or while it is away, the path is only typed. */
  host: { id: string; status?: string } | undefined;
  required?: boolean;
  disabled?: boolean;
}

/** A folder of a host: typed, or found one level at a time while the host is connected. */
export function HostFolderField({
  value,
  onValueChange,
  host,
  label,
  hint,
  error,
  ...input
}: HostFolderFieldProps) {
  const { t } = useTranslation('hosts');
  const [browsing, setBrowsing] = useState(false);
  const online = host?.status === 'online';
  return (
    <div className="flex flex-col gap-2">
      <Field label={label} hint={hint} error={error}>
        <Input
          autoComplete="off"
          spellCheck={false}
          className="font-mono text-xs"
          maxLength={4096}
          {...input}
          value={value}
          onChange={(event) => onValueChange(event.target.value)}
        />
      </Field>
      {online ? (
        <Button
          type="button"
          size="sm"
          variant="secondary"
          className="self-start"
          aria-expanded={browsing}
          disabled={input.disabled}
          onClick={() => setBrowsing(!browsing)}
        >
          {t(browsing ? 'browse.close' : 'browse.open')}
        </Button>
      ) : null}
      {browsing && online ? (
        <FolderBrowser
          key={host.id}
          hostId={host.id}
          start={value}
          onPick={(path) => {
            onValueChange(path);
            setBrowsing(false);
          }}
        />
      ) : null}
    </div>
  );
}
