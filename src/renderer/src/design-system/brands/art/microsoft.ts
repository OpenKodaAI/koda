/*
 * Microsoft's symbol as its branding guide publishes it for apps (`ms-symbollockup_mssymbol_19.svg`,
 * learn.microsoft.com/entra/identity-platform/howto-add-branding-in-apps): four squares of 9 with a
 * gap of 1. The guide asks not to alter it, so only the empty pixel around it is cut off.
 */
import type { LogoArt } from './parse';

const viewBox = '1 1 19 19';

export const microsoft: LogoArt = {
  viewBox,
  body: '<path d="M1 1h9v9H1zM11 1h9v9h-9zM1 11h9v9H1zM11 11h9v9h-9z"/>',
};

export const microsoftColor: LogoArt = {
  viewBox,
  body:
    '<path fill="#F25022" d="M1 1h9v9H1z"/><path fill="#7FBA00" d="M11 1h9v9h-9z"/>' +
    '<path fill="#00A4EF" d="M1 11h9v9H1z"/><path fill="#FFB900" d="M11 11h9v9h-9z"/>',
};
