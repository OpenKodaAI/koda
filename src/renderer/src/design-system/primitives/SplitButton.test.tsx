import { render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { SplitButton } from './SplitButton';

it.each(['disabled', 'loading'] as const)(
  '%s still blocks the action and menu together',
  (state) => {
    render(
      <SplitButton
        {...{ [state]: true }}
        options={[{ label: 'B', value: 'b' }]}
        onSelect={vi.fn()}
        menuLabel="Alternatives"
      >
        A
      </SplitButton>,
    );
    expect(screen.getByRole('button', { name: 'A' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Alternatives' })).toBeDisabled();
  },
);
