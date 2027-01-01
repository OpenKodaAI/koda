import { beforeEach, describe, expect, it } from 'vitest';
import { resetInboxStore, useInboxStore } from './store';

const store = () => useInboxStore.getState();

describe('inbox store', () => {
  beforeEach(resetInboxStore);

  it('clears the selection and shows read items again when the filter changes', () => {
    store().select('m');
    store().setShowRead(false);
    store().setFilter('failed');
    expect(store()).toMatchObject({ filter: 'failed', selectedId: undefined, showRead: true });
  });
});
