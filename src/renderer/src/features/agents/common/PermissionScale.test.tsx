import { fireEvent, render, screen } from '@testing-library/react';
import { beforeAll, expect, it, vi } from 'vitest';
import type { PermissionMode } from '@/domain';
import { initI18n } from '@/shared/i18n';
import en from '../i18n/en.json';
import ptBR from '../i18n/pt-BR.json';
import { PermissionScale } from './PermissionScale';

beforeAll(() => initI18n({ agents: { en, 'pt-BR': ptBR } }, 'en'));

const show = (
  value: PermissionMode,
  reasonOf: (mode: PermissionMode) => string | undefined = () => undefined,
) => {
  const change = vi.fn();
  render(<PermissionScale value={value} onValueChange={change} reasonOf={reasonOf} />);
  return change;
};

it('runs from the mode that only looks to the one that works alone', () => {
  const change = show('ask');
  const stops = screen.getAllByRole('radio');
  const labels = en.permissions.modes;
  expect(stops.map((stop) => stop.textContent)).toEqual([
    labels.plan.label,
    labels.ask.label,
    labels['auto-edit'].label,
    labels['full-access'].label,
  ]);
  expect(stops[1]).toBeChecked();
  expect(screen.getByText(labels.ask.description)).toBeInTheDocument();
  fireEvent.click(stops[2]!);
  expect(change).toHaveBeenCalledWith('auto-edit');
});

it('keeps the risk of full access in sight while it is chosen', () => {
  show('full-access');
  expect(screen.getByText(en.permissions.fullAccessWarning)).toBeInTheDocument();
});

it('says why a stop is not on offer, and does not let it be chosen', () => {
  const change = show('ask', (mode) => (mode === 'plan' ? 'This runtime cannot plan.' : undefined));
  expect(screen.getByText(/This runtime cannot plan/)).toBeInTheDocument();
  const [plan] = screen.getAllByRole('radio');
  expect(plan).toBeDisabled();
  fireEvent.click(plan!);
  expect(change).not.toHaveBeenCalled();
});
