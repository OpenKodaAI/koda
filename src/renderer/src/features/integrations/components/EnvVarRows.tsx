import { Plus, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button, IconButton, Input } from '@/design-system/primitives';
import type { SecretRow } from '../lib/mcp';
import { McpSecret } from './mcp/McpSecret';

export interface EnvVarRowsProps {
  rows: SecretRow[];
  onChange: (rows: SecretRow[]) => void;
  kind?: 'env' | 'headers';
}
export function EnvVarRows({ rows, onChange, kind = 'env' }: EnvVarRowsProps) {
  const { t } = useTranslation('integrations');
  const header = kind === 'headers';
  const update = (id: number, patch: Partial<SecretRow>) =>
    onChange(rows.map((row) => (row.id === id ? { ...row, ...patch } : row)));
  return (
    <div className="flex flex-col gap-2">
      {rows.map((row, index) => (
        <div key={row.id} className="flex items-center gap-2">
          <Input
            aria-label={t(header ? 'mcpManage.header' : 'mcpDialog.envKey', { index: index + 1 })}
            placeholder={header ? 'X-Token' : 'API_TOKEN'}
            disabled={row.set}
            spellCheck={false}
            value={row.key}
            onChange={(e) => update(row.id, { key: e.target.value })}
            containerClassName="w-2/5"
            className="font-mono"
          />
          <McpSecret
            name={kind + row.id}
            set={row.set}
            required={!!row.key}
            label={t(header ? 'mcpManage.value' : 'mcpDialog.envValue', { index: index + 1 })}
            onReplace={() => update(row.id, { set: false })}
          />
          <IconButton
            label={t(header ? 'common:actions.remove' : 'mcpDialog.removeVar')}
            onClick={() => onChange(rows.filter((r) => r.id !== row.id))}
          >
            <X />
          </IconButton>
        </div>
      ))}
      <Button
        size="sm"
        variant="ghost"
        className="self-start"
        icon={<Plus />}
        onClick={() =>
          onChange([...rows, { id: (rows.at(-1)?.id ?? -1) + 1, key: '', set: false }])
        }
      >
        {t(header ? 'mcpManage.addHeader' : 'mcpDialog.addVar')}
      </Button>
    </div>
  );
}
