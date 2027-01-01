import { test as base } from '@playwright/test';
import { freePort } from '../../test/fixtures/m10-remote-phone';
import { createHome, type Home } from './core';
import { tunnelFront, type Front } from './front';

export { expect } from '@playwright/test';

export interface Direct {
  home: Home;
  front: Front;
  first: Awaited<ReturnType<Home['first']>>;
}

/** A real Core behind the tunnel of a person, for each test its own. */
export const test = base.extend<{ direct: Direct }>({
  // Playwright reads the names out of the first argument.
  // eslint-disable-next-line no-empty-pattern
  direct: async ({}, use) => {
    const home = await createHome();
    const front = await tunnelFront();
    try {
      const first = await home.first();
      const port = await freePort();
      front.leadTo(port);
      const { remote } = first.client;
      await remote.configure({ reach: 'tunnel', publicOrigin: front.origin, port });
      await remote.enable({});
      await use({ home, front, first });
    } finally {
      await front.close();
      await home.close();
    }
  },
});
