import { ON_MOCK_CORE } from './demo';
import { KODA_TARGET } from './target';

/**
 * Whether this window acts as the person at this computer (`local-desktop`, L01 §5.4): the desktop
 * app, or the web demo over its mock. A paired device and a browser attached to a Core are not, so
 * a screen shows them why a local-only decision is missing instead of a control that is refused.
 */
export const ON_THIS_COMPUTER = KODA_TARGET === 'desktop' || ON_MOCK_CORE;
