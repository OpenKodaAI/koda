import { Shield, ShieldCheck } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { AgentToolGrant } from '@/domain';
import { BrandIcon, brandLabel } from '@/design-system/brands';
import { IconButton, Select } from '@/design-system/primitives';
import { cn } from '@/shared/lib/cn';

export interface ToolGrantRowProps {
  grant: AgentToolGrant;
  onChange: (grant: AgentToolGrant) => void;
  name?: string | undefined;
  /** BrandIcon key; defaults to the integration id. */
  brand?: string | undefined;
  account?: string | undefined;
  /** Integration needs reconnecting. */
  warning?: string | undefined;
}

/** An app, what the agent may do in it, and a shield that says whether it asks first. */
export function ToolGrantRow({
  grant,
  onChange,
  name,
  brand,
  account,
  warning,
}: ToolGrantRowProps) {
  const { t } = useTranslation('agents');
  const label = name ?? brandLabel(brand ?? grant.integrationId);
  const off = grant.access === 'off';
  const asks = grant.requiresApproval;
  return (
    <div className="flex min-h-13 items-center gap-3">
      <span
        className={cn(
          'flex size-6 shrink-0 items-center justify-center text-fg transition-opacity duration-(--duration-fast)',
          off && 'opacity-50 grayscale',
        )}
      >
        <BrandIcon brand={brand ?? grant.integrationId} size={20} label={null} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className={cn('truncate text-base', off && 'text-fg-secondary')}>{label}</span>
        {(warning ?? account) ? (
          <span className={cn('truncate text-sm', warning ? 'text-warning' : 'text-fg-muted')}>
            {warning ?? account}
          </span>
        ) : null}
      </span>
      {off ? null : (
        <IconButton
          size="sm"
          aria-pressed={asks}
          label={t('tools.askFor', { name: label })}
          title={t(asks ? 'tools.asks' : 'tools.acts')}
          onClick={() => onChange({ ...grant, requiresApproval: !asks })}
        >
          {asks ? (
            <ShieldCheck strokeWidth={1.75} className="text-fg" />
          ) : (
            <Shield strokeWidth={1.75} />
          )}
        </IconButton>
      )}
      <Select<AgentToolGrant['access']>
        variant="plain"
        size="sm"
        aria-label={t('tools.accessFor', { name: label })}
        value={grant.access}
        onValueChange={(access) => onChange({ ...grant, access })}
        options={[
          { value: 'off', label: t('tools.access.off') },
          { value: 'read', label: t('tools.access.read') },
          { value: 'write', label: t('tools.access.write') },
        ]}
      />
    </div>
  );
}
