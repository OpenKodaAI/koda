import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Textarea } from './Textarea';

const classes = () => screen.getByRole('textbox').className.split(/\s+/);

describe('Textarea', () => {
  it('has a fill that answers the pointer when it stands on its own', () => {
    render(<Textarea aria-label="Notes" />);
    expect(classes()).toContain('bg-control');
    expect(classes()).toContain('hover:bg-control-hover');
  });

  it('draws nothing of its own inside a box that is already one field', () => {
    render(<Textarea aria-label="Message" variant="plain" />);
    // No fill, edge or ring in any state: each of them would be a second box in the first.
    expect(classes().filter((name) => /(^|:)(bg-(?!transparent)|border|ring)/.test(name))).toEqual(
      [],
    );
    expect(classes()).toContain('bg-transparent');
  });

  it('still says that a plain field is invalid', () => {
    render(<Textarea aria-label="Message" variant="plain" invalid />);
    expect(screen.getByRole('textbox').getAttribute('aria-invalid')).toBe('true');
  });
});
