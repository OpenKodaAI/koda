/** Only an address of the web becomes a link: what names a vendor never opens a program. */
export const webLink = (url: string | undefined) =>
  url !== undefined && URL.canParse(url) && new URL(url).protocol === 'https:' ? url : undefined;
