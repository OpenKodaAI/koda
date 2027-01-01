import { MAX_TOASTS, toast, useToasts } from './toast-store';

describe('toast store', () => {
  beforeEach(() => useToasts.setState({ toasts: [] }));

  it('adds a toast with defaults', () => {
    const id = toast({ title: 'Saved' });
    expect(useToasts.getState().toasts).toEqual([
      expect.objectContaining({ id, title: 'Saved', tone: 'neutral', duration: 5000 }),
    ]);
  });

  it('dismisses one toast or all of them', () => {
    const first = toast({ title: 'One' });
    toast({ title: 'Two' });
    toast.dismiss(first);
    expect(useToasts.getState().toasts.map((t) => t.title)).toEqual(['Two']);
    toast.dismiss();
    expect(useToasts.getState().toasts).toHaveLength(0);
  });

  it(`keeps at most ${MAX_TOASTS}, dropping the oldest`, () => {
    for (let i = 1; i <= MAX_TOASTS + 2; i++) toast({ title: `T${i}` });
    const titles = useToasts.getState().toasts.map((t) => t.title);
    expect(titles).toEqual(['T3', 'T4', 'T5', 'T6']);
  });

  it('replaces a toast that reuses an id', () => {
    toast({ id: 'sync', title: 'Syncing…' });
    toast({ id: 'sync', title: 'Synced', tone: 'success' });
    expect(useToasts.getState().toasts).toEqual([
      expect.objectContaining({ id: 'sync', title: 'Synced', tone: 'success' }),
    ]);
  });
});
