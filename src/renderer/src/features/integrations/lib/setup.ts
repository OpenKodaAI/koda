import type { ConnectMethod } from '@/services/integrations';
import { httpsLink } from './connection';

/**
 * The address of a step. `{name}` in it stands for what the person typed in the field of that name
 * (Trello wants the key in the address where the token is made). An empty one gets the focus.
 */
export function fillPage(page: string, form: HTMLFormElement | null): string | undefined {
  let missing = false;
  const link = page.replace(/\{(\w+)\}/g, (_, name: string) => {
    const control = form?.elements.namedItem(name);
    const value = control instanceof HTMLInputElement ? control.value.trim() : '';
    if (!value && !missing && control instanceof HTMLInputElement) control.focus();
    missing ||= !value;
    return encodeURIComponent(value);
  });
  return missing ? undefined : httpsLink(link)?.href;
}

/** The field of a pasted value, when the value has its shape. */
export function recognised(method: ConnectMethod | undefined, name: string, value: string) {
  const shape = method?.fields?.find((field) => field.name === name)?.shape;
  return !!shape && new RegExp(`^(?:${shape})$`).test(value.trim());
}
