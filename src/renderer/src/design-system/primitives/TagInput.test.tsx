import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { TagInput, type TagInputProps } from './TagInput';

function Harness(props: Partial<TagInputProps> & { initial?: string[] }) {
  const [value, setValue] = useState(props.initial ?? []);
  return (
    <>
      <TagInput aria-label="Tags" {...props} value={value} onValueChange={setValue} />
      <output data-testid="value">{value.join('|')}</output>
    </>
  );
}

const value = () => screen.getByTestId('value').textContent;

describe('TagInput', () => {
  it('adds tags on Enter and comma, trimming and skipping duplicates', async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const input = screen.getByRole('textbox', { name: 'Tags' });
    await user.type(input, ' react {Enter}');
    await user.type(input, 'ts,react,');
    expect(value()).toBe('react|ts');
    expect(input).toHaveValue('');
  });

  it('removes the last tag with Backspace on an empty input', async () => {
    const user = userEvent.setup();
    render(<Harness initial={['a', 'b']} />);
    await user.click(screen.getByRole('textbox', { name: 'Tags' }));
    await user.keyboard('{Backspace}');
    expect(value()).toBe('a');
  });

  it('removes a specific tag from its chip button', async () => {
    const user = userEvent.setup();
    render(<Harness initial={['a', 'b', 'c']} />);
    await user.click(screen.getByRole('button', { name: 'Remove b' }));
    expect(value()).toBe('a|c');
  });

  it('respects max and validate', async () => {
    const user = userEvent.setup();
    render(<Harness max={2} validate={(tag) => !tag.includes(' ')} />);
    const input = screen.getByRole('textbox', { name: 'Tags' });
    await user.type(input, 'bad tag{Enter}one{Enter}two{Enter}three{Enter}');
    expect(value()).toBe('one|two');
  });
});
