import type { IntegrationEntry } from '@koda/contracts/integration-catalogue';
import { policies } from '../policy/classify';

/** Where the answer of an MCP tool names the item it created (L16 §5.9). */
export const createdIdPath = (entry: IntegrationEntry, tool: string): string | undefined =>
  policies(entry, tool).find((policy) => policy.createdIdPath !== undefined)?.createdIdPath;
