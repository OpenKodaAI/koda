import { fireEvent, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { KodaError } from '@koda/contracts/errors';
import { AddAcpAgent } from './AddAcpAgent';
import { result, runtimeScreen } from './runtime-test';

const agent = {
  id: 'acp_example',
  connectionId: 'prv_example',
  name: 'Reader',
  command: '/opt/reader',
  args: ['arg one', 'second'],
  env: ['GEMINI_API_KEY'],
  trusted: false,
  reviewHash: 'b'.repeat(64),
};
const form = 'sfm_fixture';
const fill = (additional = false) => {
  fireEvent.click(screen.getByRole('button', { name: 'Add ACP agent' }));
  const field = (name: string | RegExp, value: string) =>
    fireEvent.change(screen.getByLabelText(name), { target: { value } });
  field('Name', 'Reader');
  field('Executable', 'reader');
  field(/Arguments/, 'arg one\nsecond');
  field(
    /Environment variable names/,
    additional ? 'GEMINI_API_KEY SECOND THIRD' : 'GEMINI_API_KEY',
  );
  field('GEMINI_API_KEY', 'synthetic-value');
  if (additional) {
    field('SECOND', 'synthetic-second');
    field('THIRD', 'synthetic-third');
  }
  fireEvent.click(screen.getByRole('button', { name: 'Review command' }));
};
it('L05 AC 12, 17: secrets use one Secure Form each and only the reviewed definition can be trusted', async () => {
  const add = vi.fn(() => result(agent));
  const trust = vi.fn(() => result({ ...agent, trusted: true }));
  const detect = vi.fn(() => result([]));
  const h = runtimeScreen({
    'runtimes.addAcpAgent': add,
    'runtimes.trustAcpAgent': trust,
    'runtimes.detect': detect,
    'secrets.createForm': () => result({ requestId: form }),
    'secrets.submitRequested': () => result({ ok: true }),
  });
  h.show(<AddAcpAgent onChanged={vi.fn()} />);
  fill();
  expect(await screen.findByText(JSON.stringify(agent.command))).toBeVisible();
  expect(screen.getByText(JSON.stringify(agent.args))).toBeVisible();
  expect(screen.getByText(agent.reviewHash)).toBeVisible();
  expect(add).toHaveBeenCalledWith(
    expect.objectContaining({
      command: 'reader',
      args: agent.args,
      env: [{ key: 'GEMINI_API_KEY', secretFormId: form }],
    }),
  );
  expect(JSON.stringify(add.mock.calls)).not.toContain('synthetic-value');
  expect(trust).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Trust and check' }));
  await waitFor(() =>
    expect(detect).toHaveBeenCalledWith(expect.objectContaining({ kind: 'acp:acp_example' })),
  );
  expect(trust).toHaveBeenCalledWith(
    expect.objectContaining({ id: agent.id, reviewHash: agent.reviewHash }),
  );
});
it('L05 AC 17: a refused definition cancels the outstanding form and never starts the agent', async () => {
  const cancel = vi.fn(() => result({ ok: true }));
  const changed = vi.fn();
  const h = runtimeScreen({
    'runtimes.addAcpAgent': () => {
      throw new KodaError('runtime.blocked_by_policy');
    },
    'secrets.createForm': () => result({ requestId: form }),
    'secrets.submitRequested': () => result({ ok: true }),
    'secrets.cancelRequested': cancel,
  });
  h.show(<AddAcpAgent onChanged={changed} />);
  fill();
  await waitFor(() =>
    expect(cancel).toHaveBeenCalledWith(expect.objectContaining({ requestId: form })),
  );
  expect(changed).not.toHaveBeenCalled();
  expect(screen.getByLabelText('GEMINI_API_KEY')).toHaveValue('');
});

it('L05 AC 17: partial Secure Form failure clears remaining fields, releases the accepted form and sends no definition', async () => {
  const cancel = vi.fn(() => result({ ok: true }));
  const add = vi.fn();
  const h = runtimeScreen({
    'runtimes.addAcpAgent': add,
    'secrets.createForm': vi
      .fn()
      .mockReturnValueOnce(result({ requestId: form }))
      .mockRejectedValue(new KodaError('runtime.blocked_by_policy')),
    'secrets.submitRequested': () => result({ ok: true }),
    'secrets.cancelRequested': cancel,
  });
  h.show(<AddAcpAgent onChanged={vi.fn()} />);
  fill(true);
  await waitFor(() =>
    expect(cancel).toHaveBeenCalledWith(expect.objectContaining({ requestId: form })),
  );
  for (const label of ['GEMINI_API_KEY', 'SECOND', 'THIRD'])
    expect(screen.getByLabelText(label)).toHaveValue('');
  expect(add).not.toHaveBeenCalled();
});
