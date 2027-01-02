import type { ServiceCards } from '../ports';
import { under } from '../answer';
import { business } from './business';
import { code } from './code';
import { creative } from './creative';
import { messages } from './messages';
import { microsoft } from './microsoft';
import { office } from './office';
import { work } from './work';

const SERVICES: ReadonlyMap<string, ServiceCards> = new Map(
  Object.entries({ microsoft, ...messages, ...office, ...work, ...code, ...business, ...creative }),
);

export const serviceCards = (integrationId: string) => SERVICES.get(integrationId);

/** Whether Koda loads this picture of a service without a click (L03 §5.10). */
export function picturesOf(integrationId: string): (host: string) => boolean {
  const hosts = SERVICES.get(integrationId)?.pictures ?? [];
  return (host) => under(host, hosts);
}
