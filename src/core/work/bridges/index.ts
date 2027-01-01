/** `core/work/bridges`: agents in Telegram, Discord and WhatsApp (L18 §5.14). */
export { createBridges, type Bridges } from './create';
export { VENDORS as BRIDGE_VENDORS } from './ports';
export type * from './ports';
export { whatsappChats } from './facts';
