import { fireEvent, screen, waitFor } from '@testing-library/react';
import { it, vi, expect } from 'vitest';
import { CredentialPlan } from './CredentialPlan';
import { login, result, runtimeScreen } from './runtime-test';

it('L04 §9.11: monthly cost is stored only on explicit confirmation and clear means unknown', async () => {
  const update = vi.fn(() => result({ ok: true }));
  const h = runtimeScreen({ 'providers.updateCredential': update });
  h.show(
    <CredentialPlan
      brand="anthropic"
      credential={{
        ...login,
        connectionId: 'prv_example',
        kind: 'cli',
        rotateOnLimit: false,
        isDefault: true,
        plan: { name: 'Account', nameSource: 'runtime', monthlyUsd: null },
      }}
    />,
  );
  fireEvent.click(screen.getByRole('button', { name: /Work/ }));
  const input = screen.getByRole('spinbutton');
  expect(input).toHaveValue(null);
  fireEvent.change(input, { target: { value: '10001' } });
  expect(screen.getByRole('button', { name: /Save/ })).toBeDisabled();
  fireEvent.change(input, { target: { value: '30' } });
  expect(update).not.toHaveBeenCalled();
  fireEvent.change(input, { target: { value: '' } });
  fireEvent.click(screen.getByRole('button', { name: /Save/ }));
  await waitFor(() =>
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({ id: login.id, plan: { name: 'Account', monthlyUsd: null } }),
    ),
  );
});
