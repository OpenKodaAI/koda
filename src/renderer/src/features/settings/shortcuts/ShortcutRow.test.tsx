import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { shortcutSpec } from '@koda/contracts/shortcuts';
import { TooltipProvider } from '@/design-system/primitives';
import { initI18n } from '@/shared/i18n';
import en from '../i18n/en.json';
import ptBR from '../i18n/pt-BR.json';
import { shortcutView } from '../lib/use-shortcuts';
import { ShortcutRow } from './ShortcutRow';

initI18n({ settings: { en, 'pt-BR': ptBR } }, 'en');

function show(problem?: 'taken') {
  const spec = shortcutSpec('kill-switch');
  if (!spec) throw new Error('no spec');
  const { mac, other } = spec.defaultKeys;
  const row = { ...spec, defaultKeys: { mac: [...mac], other: [...other] }, keys: null };
  const shortcut = shortcutView({ ...row, ...(problem ? { problem } : {}) });
  render(
    <TooltipProvider>
      <ShortcutRow
        shortcut={shortcut}
        label="Kill switch"
        query=""
        all={[shortcut]}
        recording={false}
        overridden={false}
        onRecord={() => undefined}
        onAssign={() => undefined}
        onReset={() => undefined}
        conflictLabel={() => ''}
      />
    </TooltipProvider>,
  );
}

describe('ShortcutRow (L26 §5.4)', () => {
  it('R4732: says that another app holds the keys', () => {
    show('taken');
    expect(screen.getByText('Used by another app. Choose other keys.')).toBeVisible();
  });

  it('says nothing without a refusal', () => {
    show();
    expect(screen.queryByText(/another app/)).not.toBeInTheDocument();
  });
});
