import { render, screen } from '@testing-library/react';
import { Combobox } from './Combobox';
import { Select } from './Select';

const options = [
  {
    value: 'nova',
    label: 'Nova',
    description: 'Team lead',
    icon: <span data-testid="list-icon" />,
    triggerIcon: <span data-testid="trigger-icon" />,
  },
  { value: 'rune', label: 'Rune', icon: <span data-testid="plain-icon" /> },
];

describe('Select and Combobox trigger icons', () => {
  it('shows the trigger icon of the chosen option in a closed Select', () => {
    render(<Select aria-label="Agent" value="nova" options={options} />);
    expect(screen.getByRole('combobox', { name: 'Agent' })).toHaveTextContent('Nova');
    expect(screen.getByTestId('trigger-icon')).toBeInTheDocument();
    expect(screen.queryByTestId('list-icon')).toBeNull();
  });

  it('falls back to the list icon when no trigger icon is given', () => {
    render(<Combobox aria-label="Agent" value="rune" onValueChange={() => {}} options={options} />);
    expect(screen.getByTestId('plain-icon')).toBeInTheDocument();
  });

  it('uses the trigger icon in a closed Combobox', () => {
    render(<Combobox aria-label="Agent" value="nova" onValueChange={() => {}} options={options} />);
    expect(screen.getByTestId('trigger-icon')).toBeInTheDocument();
  });
});
