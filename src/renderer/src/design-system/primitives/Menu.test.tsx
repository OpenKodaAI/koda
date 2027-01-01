import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  Menu,
  MenuCheckboxItem,
  MenuItem,
  MenuLabel,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSub,
} from './Menu';

describe('Menu', () => {
  it('opens from its trigger and selects an item', async () => {
    const user = userEvent.setup();
    const onRename = vi.fn();
    const onChecked = vi.fn();
    render(
      <Menu trigger={<button type="button">More</button>}>
        <MenuItem onSelect={onRename}>Rename</MenuItem>
        <MenuCheckboxItem checked={false} onCheckedChange={onChecked}>
          Show done
        </MenuCheckboxItem>
      </Menu>,
    );
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'More' }));
    expect(await screen.findByRole('menu')).toBeInTheDocument();

    await user.click(screen.getByRole('menuitemcheckbox', { name: 'Show done' }));
    expect(onChecked).toHaveBeenCalledWith(true);
    // Checkbox items keep the menu open.
    expect(screen.getByRole('menu')).toBeInTheDocument();

    await user.click(screen.getByRole('menuitem', { name: 'Rename' }));
    expect(onRename).toHaveBeenCalledTimes(1);
  });
});

describe('Menu selection items', () => {
  it('starts content at the left edge and puts the check at the end', async () => {
    const user = userEvent.setup();
    render(
      <Menu trigger={<button type="button">Sort</button>}>
        <MenuLabel>Sort by</MenuLabel>
        <MenuRadioGroup value="name">
          <MenuRadioItem value="name">Name</MenuRadioItem>
          <MenuRadioItem value="date" icon={<span data-testid="glyph" />}>
            Date
          </MenuRadioItem>
        </MenuRadioGroup>
        <MenuCheckboxItem checked onCheckedChange={() => {}}>
          Show done
        </MenuCheckboxItem>
      </Menu>,
    );
    await user.click(screen.getByRole('button', { name: 'Sort' }));

    const name = await screen.findByRole('menuitemradio', { name: 'Name' });
    // No leading slot when there is no icon: the label text is the first child.
    expect(name.firstElementChild).toHaveTextContent('Name');
    // The check mark is the last thing in the row, and only on the selected option.
    expect(name.lastElementChild?.querySelector('svg')).not.toBeNull();
    const date = screen.getByRole('menuitemradio', { name: 'Date' });
    expect(date.firstElementChild?.querySelector('[data-testid="glyph"]')).not.toBeNull();
    expect(date.lastElementChild?.querySelector('svg')).toBeNull();

    const done = screen.getByRole('menuitemcheckbox', { name: 'Show done' });
    expect(done.firstElementChild).toHaveTextContent('Show done');
    expect(done.lastElementChild?.querySelector('svg')).not.toBeNull();
  });
});

describe('Menu modality', () => {
  it('leaves the rest of the page exposed to assistive technology while open', async () => {
    const user = userEvent.setup();
    render(
      <main>
        <a href="#elsewhere">Elsewhere</a>
        <Menu trigger={<button type="button">Actions</button>}>
          <MenuItem>Rename</MenuItem>
        </Menu>
      </main>,
    );
    await user.click(screen.getByRole('button', { name: 'Actions' }));
    expect(await screen.findByRole('menu')).toBeInTheDocument();
    expect(document.querySelector('[aria-hidden="true"] a, a[aria-hidden="true"]')).toBeNull();
    expect(screen.getByRole('link', { name: 'Elsewhere' })).toBeInTheDocument();
  });
});

describe('MenuSub', () => {
  const wide = window.innerWidth;
  const resize = (innerWidth: number) =>
    Object.defineProperty(window, 'innerWidth', { value: innerWidth, configurable: true });
  afterEach(() => resize(wide));

  it('opens its items in the menu itself in a narrow window', async () => {
    resize(390);
    const user = userEvent.setup();
    const onPick = vi.fn();
    render(
      <Menu trigger={<button type="button">More</button>}>
        <MenuSub label="Detail">
          <MenuItem onSelect={onPick}>Compact</MenuItem>
        </MenuSub>
      </Menu>,
    );
    await user.click(screen.getByRole('button', { name: 'More' }));
    const row = screen.getByRole('menuitem', { name: 'Detail' });
    expect(row).toHaveAttribute('aria-expanded', 'false');
    await user.click(row);
    expect(row).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getAllByRole('menu')).toHaveLength(1);
    await user.click(screen.getByRole('menuitem', { name: 'Compact' }));
    expect(onPick).toHaveBeenCalledOnce();
  });
});
