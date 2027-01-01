/** What the computer of a host needs from this desktop (L23 §5.11). */
export { createHostControl } from './control';
export { openHostDesk } from './desk';
export { createHostPages } from './takeover';
export {
  createFills,
  type FillCall,
  type FillField,
  type FillOwner,
  type FillReply,
  type FillRun,
  type Fills,
} from './fill';
