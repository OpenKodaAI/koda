import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, test } from 'vitest';
import { InfoTip } from './InfoTip';
import { Popover } from './Popover';
import { TooltipProvider } from './Tooltip';

const show = (text: string) =>
  render(
    <TooltipProvider>
      <InfoTip>{text}</InfoTip>
    </TooltipProvider>,
  );

test('the mark carries its explanation for a screen reader before it is opened', () => {
  show('Runs that wait are queued.');
  expect(screen.getByRole('button')).toHaveAccessibleDescription('Runs that wait are queued.');
  expect(screen.queryByRole('tooltip')).toBeNull();
});

test('a tap opens the explanation, and Escape closes it', async () => {
  const user = userEvent.setup();
  show('Runs that wait are queued.');
  await user.click(screen.getByRole('button'));
  expect(await screen.findByRole('tooltip')).toHaveTextContent('Runs that wait are queued.');
  await user.keyboard('{Escape}');
  expect(screen.queryByRole('tooltip')).toBeNull();
});

test('nothing is drawn without an explanation', () => {
  show('');
  expect(screen.queryByRole('button')).toBeNull();
});

test('a popover that starts with a mark opens without the explanation', async () => {
  const user = userEvent.setup();
  render(
    <TooltipProvider>
      <Popover label="Today" trigger={<button type="button">Open</button>}>
        <InfoTip>Runs that wait are queued.</InfoTip>
      </Popover>
    </TooltipProvider>,
  );
  await user.click(screen.getByRole('button', { name: 'Open' }));
  expect(await screen.findByRole('dialog')).toHaveFocus();
  expect(screen.queryByRole('tooltip')).toBeNull();
});
