import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { TooltipProvider } from '@/design-system/primitives';
import { initI18n } from '@/shared/i18n';
import { UNDO_WINDOW_MS, flushHeldAnswers, resetAnswers } from '@/shared/lib/deferred-answers';
import type { FormBlockData } from '../types';
import { FormBlock } from './FormBlock';

const here = vi.hoisted(() => ({ value: true }));
vi.mock('@/services', async (original) => {
  const all = await original<object>();
  return Object.defineProperty({ ...all }, 'ON_THIS_COMPUTER', { get: () => here.value });
});

initI18n({}, 'en');

const block: FormBlockData = {
  type: 'form',
  id: 'f1',
  title: 'Launch details',
  submitLabel: 'Send',
  fields: [
    { id: 'headline', kind: 'text', label: 'Headline', required: true },
    { id: 'notes', kind: 'textarea', label: 'Notes' },
    { id: 'banner', kind: 'toggle', label: 'Banner', defaultValue: true },
  ],
};

const renderForm = (onChange?: (next: FormBlockData) => void) =>
  render(
    <TooltipProvider>
      <FormBlock block={block} onChange={onChange} />
    </TooltipProvider>,
  );

describe('FormBlock', () => {
  it('blocks submit until required fields are filled, then shows a summary', () => {
    renderForm();
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(screen.getByText('This field is required.')).toBeInTheDocument();
    expect(screen.getByLabelText('Headline')).toHaveFocus();

    fireEvent.change(screen.getByLabelText('Headline'), { target: { value: 'Simple pricing' } });
    expect(screen.queryByText('This field is required.')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));

    expect(screen.getByText('Simple pricing')).toBeInTheDocument();
    expect(screen.getByText('Yes')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Edit/ }));
    expect(screen.getByLabelText('Headline')).toHaveValue('Simple pricing');
  });

  it('reports submit to the parent when controlled', () => {
    const onChange = vi.fn();
    renderForm(onChange);
    fireEvent.change(screen.getByLabelText('Headline'), { target: { value: 'Hi' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(onChange).toHaveBeenCalledWith({ ...block, submitted: true });
  });
});

describe('FormBlock answered through the Core (L06 §5.11.1, L03 §5.4)', () => {
  afterEach(() => void (here.value = true));
  const secretForm: FormBlockData = {
    type: 'form',
    id: 'sfm_01',
    title: 'Deploy key',
    submitLabel: 'Send key',
    targetOrigin: 'https://api.example.com',
    requestingAgentId: 'agt_x',
    fields: [{ id: 'key', kind: 'secret', label: 'API key', required: true }],
  };
  const renderSecret = (
    onSubmit: (values: Record<string, unknown>) => Promise<boolean>,
    props = {},
  ) =>
    render(
      <TooltipProvider>
        <FormBlock block={secretForm} onSubmit={onSubmit as never} {...props} />
      </TooltipProvider>,
    );

  it.each([
    ['en', /^Enter this in Koda on your computer/, 'Cancel'],
    ['pt-BR', /^Digite isto no Koda do seu computador/, 'Cancelar'],
  ] as const)(
    'L03 §4.2, R5676: a paired device shows where the secret goes and offers only Cancel (%s)',
    async (locale, notice, cancel) => {
      here.value = false;
      initI18n({}, locale);
      try {
        const onSubmit = vi.fn();
        const onCancel = vi.fn().mockResolvedValue(true);
        renderSecret(onSubmit, { onCancel });
        expect(screen.getByText(notice)).toBeInTheDocument();
        expect(screen.queryByLabelText('API key')).toBeNull();
        expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual([cancel]);
        fireEvent.submit(screen.getByRole('form', { name: 'Deploy key' }));
        await userEvent.click(screen.getByRole('button', { name: cancel }));
        expect(onCancel).toHaveBeenCalledOnce();
        expect(onSubmit).not.toHaveBeenCalled();
      } finally {
        initI18n({}, 'en');
      }
    },
  );

  it('L03 §4.2: a cancel that the Core refused leaves the form to be filled in', async () => {
    const onCancel = vi.fn().mockResolvedValue(false);
    renderSecret(vi.fn(), { onCancel });
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send key' })).toBeEnabled());
    expect(screen.getByLabelText('API key')).toBeInTheDocument();
  });

  it('shows where a secret goes before anything is typed, and masks the input', () => {
    renderSecret(vi.fn());
    expect(screen.getByText('https://api.example.com')).toBeInTheDocument();
    expect(screen.getByLabelText(/API key/)).toHaveAttribute('type', 'password');
  });

  it('hands the values to the Core once, then shows only that a secret was sent', async () => {
    const onSubmit = vi.fn().mockResolvedValue(true);
    renderSecret(onSubmit);
    fireEvent.change(screen.getByLabelText(/API key/), { target: { value: 'sk-live-123' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send key' }));
    expect(onSubmit).toHaveBeenCalledWith({ key: 'sk-live-123' });
    await waitFor(() => expect(screen.getByText('Sent securely')).toBeInTheDocument());
    expect(document.body.textContent).not.toContain('sk-live-123');
    // An answer the Core took is final: no Edit.
    expect(screen.queryByRole('button', { name: /Edit/ })).toBeNull();
  });

  it('keeps the form, and what was typed, when the Core refuses', async () => {
    const onSubmit = vi.fn().mockResolvedValue(false);
    renderSecret(onSubmit);
    fireEvent.change(screen.getByLabelText(/API key/), { target: { value: 'sk-live-123' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send key' }));
    await act(() => Promise.resolve());
    expect(screen.getByLabelText(/API key/)).toHaveValue('sk-live-123');
    expect(screen.queryByText('Sent securely')).toBeNull();
  });

  it('does not submit a request the Core cannot take an answer for yet', () => {
    const onSubmit = vi.fn();
    renderSecret(onSubmit, { unavailable: true });
    fireEvent.change(screen.getByLabelText(/API key/), { target: { value: 'x' } });
    expect(screen.getByRole('button', { name: 'Send key' })).toBeDisabled();
    expect(onSubmit).not.toHaveBeenCalled();
  });
});

describe('FormBlock answer held for the undo window (L06 §5.11.1)', () => {
  const plain: FormBlockData = {
    type: 'form',
    id: 'frm_01',
    title: 'Launch details',
    submitLabel: 'Send',
    fields: [{ id: 'headline', kind: 'text', label: 'Headline', required: true }],
  };
  const renderPlain = (onSubmit: () => Promise<boolean>, props = {}) =>
    render(
      <TooltipProvider>
        <FormBlock block={plain} onSubmit={onSubmit as never} undoable {...props} />
      </TooltipProvider>,
    );

  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    resetAnswers();
  });

  it.each([
    ['', 'Send'],
    ['  ', 'Send'],
    ['Choose a project', 'Choose a project'],
  ])(
    'names the submit button for label %j and accepts a keyboard submit',
    async (submitLabel, name) => {
      vi.useRealTimers();
      const onSubmit = vi.fn().mockResolvedValue(true);
      renderPlain(onSubmit, { block: { ...plain, submitLabel } });
      fireEvent.change(screen.getByLabelText('Headline'), { target: { value: 'News' } });
      const button = screen.getByRole('button', { name });
      expect(button).toBeVisible();
      expect(button).toHaveAttribute('type', 'submit');
      button.focus();
      const user = userEvent.setup();
      await user.keyboard('{Enter}');
      await act(async () => {
        await flushHeldAnswers();
      });
      expect(onSubmit).toHaveBeenCalledExactlyOnceWith({ headline: 'News' });
    },
  );

  it('shows the answer with Edit at once and sends it when the window closes', async () => {
    const onSubmit = vi.fn().mockResolvedValue(true);
    renderPlain(onSubmit);
    fireEvent.change(screen.getByLabelText('Headline'), { target: { value: 'Simple' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(screen.getByText('Simple')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Edit/ })).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(UNDO_WINDOW_MS + 50));
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith({ headline: 'Simple' });
    // Sent: final, no more Edit.
    expect(screen.queryByRole('button', { name: /Edit/ })).toBeNull();
  });

  it('reads the deadline of an ask_user block without any approval facts', async () => {
    const onSubmit = vi.fn().mockResolvedValue(true);
    renderPlain(onSubmit, {
      block: { ...plain, id: 'frm_1', expiresAt: new Date(Date.now() + 2_500).toISOString() },
    });
    fireEvent.change(screen.getByLabelText('Headline'), { target: { value: 'Just in time' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith({ headline: 'Just in time' });
  });

  it('sends at once when the request expires within the margin (ask_user, adv-m3 round 2 #3)', async () => {
    const onSubmit = vi.fn().mockResolvedValue(true);
    renderPlain(onSubmit, { expiresAt: () => new Date(Date.now() + 2_500).toISOString() });
    fireEvent.change(screen.getByLabelText('Headline'), { target: { value: 'Late' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith({ headline: 'Late' });
  });

  it('clamps the window to what is left of the request', async () => {
    const onSubmit = vi.fn().mockResolvedValue(true);
    renderPlain(onSubmit, { expiresAt: () => new Date(Date.now() + 5_000).toISOString() });
    fireEvent.change(screen.getByLabelText('Headline'), { target: { value: 'Soon' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await act(() => vi.advanceTimersByTimeAsync(2_900));
    expect(onSubmit).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('Edit inside the window cancels the send and reopens the form with what was typed', async () => {
    const onSubmit = vi.fn().mockResolvedValue(true);
    renderPlain(onSubmit);
    fireEvent.change(screen.getByLabelText('Headline'), { target: { value: 'Simple' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    fireEvent.click(screen.getByRole('button', { name: /Edit/ }));
    expect(screen.getByLabelText('Headline')).toHaveValue('Simple');
    await act(() => vi.advanceTimersByTimeAsync(UNDO_WINDOW_MS * 2));
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('sends on flush', async () => {
    const onSubmit = vi.fn().mockResolvedValue(true);
    renderPlain(onSubmit);
    fireEvent.change(screen.getByLabelText('Headline'), { target: { value: 'Simple' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    await act(() => flushHeldAnswers());
    expect(onSubmit).toHaveBeenCalledExactlyOnceWith({ headline: 'Simple' });
  });

  it('never holds a form with a secret field: it goes at once, with no Edit', async () => {
    const onSubmit = vi.fn().mockResolvedValue(true);
    render(
      <TooltipProvider>
        <FormBlock
          block={{
            ...plain,
            fields: [{ id: 'key', kind: 'secret', label: 'API key', required: true }],
          }}
          onSubmit={onSubmit as never}
          undoable
        />
      </TooltipProvider>,
    );
    fireEvent.change(screen.getByLabelText(/API key/), { target: { value: 'sk-1' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(onSubmit).toHaveBeenCalledWith({ key: 'sk-1' });
    await act(() => Promise.resolve());
    expect(screen.queryByRole('button', { name: /Edit/ })).toBeNull();
  });

  it('drops the held answer when the Core resolved the form meanwhile', async () => {
    const onSubmit = vi.fn().mockResolvedValue(true);
    const view = renderPlain(onSubmit);
    fireEvent.change(screen.getByLabelText('Headline'), { target: { value: 'Simple' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    view.rerender(
      <TooltipProvider>
        <FormBlock block={{ ...plain, submitted: true }} onSubmit={onSubmit as never} undoable />
      </TooltipProvider>,
    );
    await act(() => vi.advanceTimersByTimeAsync(UNDO_WINDOW_MS * 2));
    expect(onSubmit).not.toHaveBeenCalled();
  });
});

it('L15 AC 16: discards the answer after accepting a form without an undo window', async () => {
  const onSubmit = vi.fn(async () => true);
  render(<FormBlock block={{ ...block, id: 'eli_1' }} onSubmit={onSubmit} />);
  fireEvent.change(screen.getByLabelText('Headline'), { target: { value: 'Private' } });
  fireEvent.submit(screen.getByRole('form'));
  await waitFor(() => expect(screen.queryByRole('form')).toBeNull());
  expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ headline: 'Private' }));
  expect(screen.queryByText('Private')).toBeNull();
});

it('L15 AC 16: collects a local time and sends an unambiguous timestamp', async () => {
  const onSubmit = vi.fn(async () => true);
  const at = '2030-04-12T08:15';
  render(
    <FormBlock
      block={{
        ...block,
        id: 'eli_1',
        fields: [{ id: 'when', label: 'When', kind: 'date', dateTime: true, required: true }],
      }}
      onSubmit={onSubmit}
    />,
  );
  const input = screen.getByLabelText('When');
  expect(input).toHaveAttribute('type', 'datetime-local');
  fireEvent.change(input, { target: { value: at } });
  fireEvent.submit(screen.getByRole('form'));
  await waitFor(() => expect(onSubmit).toHaveBeenCalledWith({ when: new Date(at).toISOString() }));
});

it('L15 AC 16: an untouched optional multi-select is absent from elicitation answers', async () => {
  const onSubmit = vi.fn(async () => true);
  render(
    <FormBlock
      block={{
        ...block,
        id: 'eli_optional',
        fields: [
          {
            id: 'ports',
            kind: 'checkbox',
            label: 'Ports',
            required: false,
            options: [{ label: 'Central', value: 'central' }],
          },
        ],
      }}
      onSubmit={onSubmit}
    />,
  );
  fireEvent.submit(screen.getByRole('form'));
  await waitFor(() => expect(onSubmit).toHaveBeenCalledOnce());
  expect(onSubmit).toHaveBeenCalledWith({});
});
