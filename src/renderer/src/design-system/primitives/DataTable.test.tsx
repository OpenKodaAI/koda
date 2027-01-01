import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { DataTable, type DataTableColumn } from './DataTable';

interface Row {
  id: string;
  name: string;
  cost: number;
}

const rows: Row[] = [
  { id: 'a', name: 'Beta', cost: 3 },
  { id: 'b', name: 'alpha', cost: 10 },
  { id: 'c', name: 'Gamma', cost: 1 },
];

const columns: DataTableColumn<Row>[] = [
  { id: 'name', header: 'Name', cell: (row) => row.name, sortValue: (row) => row.name },
  {
    id: 'cost',
    header: 'Cost',
    cell: (row) => row.cost,
    numeric: true,
    sortValue: (row) => row.cost,
  },
];

const firstColumn = () =>
  screen
    .getAllByRole('row')
    .slice(1)
    .map((row) => within(row).getAllByRole('cell')[0]?.textContent);

describe('DataTable', () => {
  it('keeps the given order until a header is clicked', () => {
    render(<DataTable columns={columns} rows={rows} getRowId={(row) => row.id} />);
    expect(firstColumn()).toEqual(['Beta', 'alpha', 'Gamma']);
  });

  it('cycles ascending, descending, then unsorted', async () => {
    const user = userEvent.setup();
    render(<DataTable columns={columns} rows={rows} getRowId={(row) => row.id} />);
    const header = screen.getByRole('button', { name: 'Name' });

    await user.click(header);
    expect(firstColumn()).toEqual(['alpha', 'Beta', 'Gamma']);
    expect(screen.getByRole('columnheader', { name: 'Name' })).toHaveAttribute(
      'aria-sort',
      'ascending',
    );

    await user.click(header);
    expect(firstColumn()).toEqual(['Gamma', 'Beta', 'alpha']);

    await user.click(header);
    expect(firstColumn()).toEqual(['Beta', 'alpha', 'Gamma']);
  });

  it('sorts numbers numerically', async () => {
    const user = userEvent.setup();
    render(
      <DataTable
        columns={columns}
        rows={rows}
        getRowId={(row) => row.id}
        defaultSort={{ id: 'cost', direction: 'desc' }}
      />,
    );
    expect(firstColumn()).toEqual(['alpha', 'Beta', 'Gamma']);
    await user.click(screen.getByRole('button', { name: 'Name' }));
    expect(firstColumn()).toEqual(['alpha', 'Beta', 'Gamma']);
  });

  it('calls onRowClick with the row, also from the keyboard', async () => {
    const user = userEvent.setup();
    const onRowClick = vi.fn();
    render(
      <DataTable
        columns={columns}
        rows={rows}
        getRowId={(row) => row.id}
        onRowClick={onRowClick}
      />,
    );
    await user.click(screen.getByText('Gamma'));
    expect(onRowClick).toHaveBeenLastCalledWith(rows[2]);
    screen.getAllByRole('row')[1]?.focus();
    await user.keyboard('{Enter}');
    expect(onRowClick).toHaveBeenLastCalledWith(rows[0]);
  });
});
