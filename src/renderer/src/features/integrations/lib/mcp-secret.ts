import { runCommand } from '@/services';

export async function submitMcpValue(input: HTMLInputElement, id?: string) {
  const purposeKey = 'integrations.mcpManage.secret';
  const { requestId } = await runCommand('secrets.createForm', {
    purposeKey,
    fields: [
      {
        name: 'value',
        label: 'MCP',
        labelKey: purposeKey,
        kind: 'secret',
        secretKind: 'generic',
        required: true,
      },
    ],
    target: id ? { kind: 'mcp', id } : { kind: 'mcp' },
  });
  try {
    if (!input.isConnected || !input.value) {
      await runCommand('secrets.cancelRequested', { requestId });
      return;
    }
    const submitted = runCommand('secrets.submitRequested', { requestId, value: input.value });
    input.value = '';
    await submitted;
    return requestId;
  } catch (error) {
    await runCommand('secrets.cancelRequested', { requestId }).catch(() => {});
    throw error;
  }
}

// The DOM input identifies the slot, so removing a row cannot transfer a form to a sibling.
export async function collectForms(
  form: HTMLFormElement,
  submitted: WeakMap<HTMLInputElement, string>,
  id?: string,
) {
  const result: Record<string, string> = {};
  for (const field of form.querySelectorAll<HTMLInputElement>('input[type=password]')) {
    if (!field.required && field.value) return;
    if (field.value) {
      const formId = await submitMcpValue(field, id);
      if (!formId) return;
      submitted.set(field, formId);
    }
    const formId = submitted.get(field);
    if (formId) result[field.name] = formId;
    else if (field.required) return;
  }
  return result;
}
