import type { Download, Frame } from 'playwright-core';
import { documentsOf, type Begin } from '../browser/document-start';
import { addressOf, domainOf } from './target';

/**
 * Whose download comes after a click (R5232). Any frame of the page can start one in the same moment,
 * so the browser has to say that it began in the site of the element that was clicked. A download in a
 * new tab is told by nobody: then a window of that site opened, and none of another one.
 */
export interface ClickDownload {
  gives(download: Download): boolean;
  end(): void;
}

export function watchClick(frame: Frame): ClickDownload {
  const site = domainOf(addressOf(frame));
  // A frame can go to another address after the click. What counts is whose it was before.
  const sites = new Map(
    frame
      .page()
      .frames()
      .map((one) => [one, domainOf(addressOf(one))]),
  );
  const begun: Begin[] = [];
  const end = documentsOf(frame.page())?.onBegin((begin) => void begun.push(begin));
  const own = ({ root }: Begin) => site !== undefined && sites.get(root) === site;
  return {
    gives(download) {
      const url = download.url();
      const told = begun.filter((one) => one.kind === 'download' && one.url === url);
      const from = told.length > 0 ? told : begun.filter(({ kind }) => kind === 'window');
      return from.length > 0 && from.every(own);
    },
    end: () => end?.(),
  };
}
