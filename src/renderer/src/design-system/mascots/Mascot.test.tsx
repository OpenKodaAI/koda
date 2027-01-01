import { act, render, screen } from '@testing-library/react';
import type { MascotSpec } from '@/domain';
import { useAgentLiveStore } from '@/shared/agents';
import { usePreferences } from '@/shared/preferences';
import { AgentAvatar, statusMetrics } from './AgentAvatar';
import { AgentMention } from './AgentMention';
import { AgentStack } from './AgentStack';
import { mascotAccessories } from './catalog';
import { Mascot } from './Mascot';
import { MascotLoader } from './MascotLoader';
import { mascotMoods } from './performances';
import { mascotShapes } from './shapes';

const spec: MascotSpec = { seed: 's', shape: 'circle', hue: 'sky', accessory: 'none' };

afterEach(() => {
  act(() => usePreferences.setState({ reduceMotion: false }));
  act(() => useAgentLiveStore.getState().reset());
});

/** jsdom has no Web Animations: record what the mascot asks to animate. */
function mockAnimate() {
  const animate = vi.fn(() => ({ cancel: vi.fn() }) as unknown as Animation);
  Object.defineProperty(Element.prototype, 'animate', { value: animate, configurable: true });
  return {
    animate,
    restore: () => {
      delete (Element.prototype as Partial<Element>).animate;
    },
  };
}

describe('Mascot reactions', () => {
  it('plays a gesture whenever the key changes, then returns to the mood', () => {
    vi.useFakeTimers();
    const { animate, restore } = mockAnimate();
    const { container, rerender } = render(
      <Mascot spec={spec} mood="working" size="xl" reaction={{ kind: 'happy', key: 0 }} />,
    );
    const svg = container.querySelector('svg')!;
    // Not on the first render.
    expect(svg.dataset['reaction']).toBeUndefined();
    const before = animate.mock.calls.length;

    rerender(<Mascot spec={spec} mood="working" size="xl" reaction={{ kind: 'happy', key: 1 }} />);
    expect(svg.dataset['reaction']).toBe('happy');
    expect(animate.mock.calls.length).toBe(before + 2);
    act(() => vi.advanceTimersByTime(900));
    expect(svg.dataset['reaction']).toBeUndefined();
    expect(svg).toHaveAttribute('data-mood', 'working');

    // Same key: nothing. New key: plays again.
    rerender(<Mascot spec={spec} mood="working" size="xl" reaction={{ kind: 'oops', key: 1 }} />);
    expect(svg.dataset['reaction']).toBeUndefined();
    rerender(<Mascot spec={spec} mood="working" size="xl" reaction={{ kind: 'oops', key: 2 }} />);
    expect(svg.dataset['reaction']).toBe('oops');
    restore();
    vi.useRealTimers();
  });

  it('does nothing under reduced motion or when not animated', () => {
    const { animate, restore } = mockAnimate();
    act(() => usePreferences.setState({ reduceMotion: true }));
    const { container, rerender } = render(
      <Mascot spec={spec} size="xl" reaction={{ kind: 'nod', key: 0 }} />,
    );
    rerender(<Mascot spec={spec} size="xl" reaction={{ kind: 'nod', key: 1 }} />);
    expect(container.querySelector('svg')!.dataset['reaction']).toBeUndefined();
    act(() => usePreferences.setState({ reduceMotion: false }));
    rerender(<Mascot spec={spec} size="xl" animated={false} reaction={{ kind: 'nod', key: 2 }} />);
    expect(container.querySelector('svg')!.dataset['reaction']).toBeUndefined();
    expect(animate).not.toHaveBeenCalled();
    restore();
  });

  it('glides between moods when it can animate', () => {
    const { restore } = mockAnimate();
    const { container, rerender } = render(<Mascot spec={spec} mood="idle" size="xl" />);
    rerender(<Mascot spec={spec} mood="speaking" size="xl" />);
    const svg = container.querySelector('svg')!;
    expect(svg).toHaveAttribute('data-mood', 'speaking');
    expect(svg.style.getPropertyValue('--km-settle')).toBe('420ms');
    restore();
  });
});

describe('Mascot', () => {
  it.each(mascotMoods)('renders the %s mood at every size class', (mood) => {
    for (const size of [16, 28, 64, 160]) {
      const { unmount } = render(
        <Mascot spec={spec} mood={mood} size={size} label={`m-${mood}`} />,
      );
      expect(screen.getByRole('img', { name: `m-${mood}` })).toHaveAttribute('data-mood', mood);
      unmount();
    }
  });

  it.each(mascotShapes)('renders the %s shape with every accessory', (shape) => {
    for (const accessory of mascotAccessories) {
      const { container, unmount } = render(
        <Mascot spec={{ ...spec, shape, accessory }} size="xl" animated={false} />,
      );
      const drawn = container.querySelector('[data-accessory]');
      if (accessory === 'none') expect(drawn).toBeNull();
      else expect(drawn).toHaveAttribute('data-accessory', accessory);
      unmount();
    }
  });

  it('draws exactly two eyes and nothing else on the face', () => {
    const { container } = render(<Mascot spec={spec} size="xl" />);
    expect(container.querySelectorAll('.km-eyes > g')).toHaveLength(2);
  });

  it('is decorative without a label and accepts numeric sizes', () => {
    const { container } = render(<Mascot spec={spec} size={50} />);
    const svg = container.querySelector('svg')!;
    expect(svg).toHaveAttribute('aria-hidden', 'true');
    expect(svg).toHaveAttribute('width', '50');
  });

  it('uses unique gradient ids per instance', () => {
    const { container } = render(
      <>
        <Mascot spec={spec} size="xl" />
        <Mascot spec={spec} size="xl" />
      </>,
    );
    const ids = [...container.querySelectorAll('linearGradient, radialGradient')].map((n) => n.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('holds a static pose per mood when motion is reduced', () => {
    act(() => usePreferences.setState({ reduceMotion: true }));
    const { container, rerender } = render(<Mascot spec={spec} mood="idle" size="xl" />);
    const svg = container.querySelector('svg')!;
    expect(svg).toHaveAttribute('data-animate', 'false');
    const eye = () =>
      container.querySelector('.km-eyes > g rect:last-child')!.getAttribute('height');
    const idle = eye();
    rerender(<Mascot spec={spec} mood="sleeping" size="xl" />);
    expect(eye()).not.toBe(idle);
  });
});

describe('AgentAvatar, AgentStack and MascotLoader', () => {
  const agent = { name: 'Nova', mascot: { ...spec, seed: 'nova', shape: 'diamond' as const } };

  it('follows the live store, and an explicit mood wins', () => {
    const live = { ...agent, id: 'nova', mood: 'idle' as const };
    const { container, rerender } = render(<AgentAvatar agent={live} size="xl" />);
    const mood = () => container.querySelector('svg')!.getAttribute('data-mood');
    expect(mood()).toBe('idle');
    act(() => useAgentLiveStore.getState().setLive('nova', { mood: 'speaking' }));
    expect(mood()).toBe('speaking');
    rerender(<AgentAvatar agent={live} mood="waiting" size="xl" />);
    expect(mood()).toBe('waiting');
    rerender(<AgentAvatar agent={live} size="xl" />);
    act(() => useAgentLiveStore.getState().clearLive('nova'));
    expect(mood()).toBe('idle');
  });

  it('animates only the busy members of a stack, following the live store', () => {
    const members = ['a', 'b'].map((id) => ({ ...agent, id, name: id, mood: 'idle' as const }));
    const { container } = render(<AgentStack agents={members} size={48} />);
    const animated = () =>
      [...container.querySelectorAll('svg.km')].map((svg) => svg.getAttribute('data-animate'));
    expect(animated()).toEqual(['false', 'false']);
    act(() => useAgentLiveStore.getState().setLive('b', { mood: 'working' }));
    expect(animated()).toEqual(['false', 'true']);
  });

  it('labels the avatar with the agent name', () => {
    render(<AgentAvatar agent={{ ...agent, mood: 'waiting' }} />);
    expect(screen.getByRole('img', { name: 'Nova' })).toBeInTheDocument();
  });

  it('keeps the status mark inside the avatar box at every named size', () => {
    for (const px of [24, 34, 48, 72, 112]) {
      const { dot, flag, gap, inset, pill } = statusMetrics(px);
      const pad = pill ? Math.round(dot * 0.7) : 1;
      const width = pill ? 3 * dot + 2 * gap + 2 * pad : flag;
      // Mark plus its surface ring fits in the corner and stays below the eye line (~50%).
      expect(inset + width + 2).toBeLessThanOrEqual(px);
      expect(Math.max(flag, pill ? dot * 2.1 : flag) + inset * 2).toBeLessThanOrEqual(px * 0.5);
    }
  });

  it('shows no status mark when off, dimmed or too small for one', () => {
    const busy = { ...agent, mood: 'working' as const };
    const cases = [
      <AgentAvatar key="off" agent={busy} showStatus={false} />,
      <AgentAvatar key="dim" agent={busy} dimmed />,
      <AgentAvatar key="xs" agent={busy} size="xs" />,
    ];
    for (const node of cases) {
      const { container, unmount } = render(node);
      expect(container.querySelector('[aria-hidden].absolute')).toBeNull();
      unmount();
    }
    const { container } = render(<AgentAvatar agent={busy} size="md" />);
    expect(container.querySelector('[aria-hidden].absolute')).not.toBeNull();
  });

  it('pins the drawn size so containers that size svgs cannot shrink a mascot', () => {
    const { container } = render(<Mascot spec={spec} size="md" />);
    expect(container.querySelector('svg')!.style.getPropertyValue('--km-size')).toBe('34px');
  });

  it('collapses extra agents into +N in a row and in the grid', () => {
    const agents = Array.from({ length: 6 }, (_, i) => ({ ...agent, name: `A${i}` }));
    const { unmount } = render(<AgentStack agents={agents} max={4} />);
    expect(screen.getByText('+3')).toBeInTheDocument();
    unmount();
    render(<AgentStack agents={agents} layout="grid" size={40} />);
    expect(screen.getByText('+3')).toBeInTheDocument();
  });

  it.each(['page', 'inline', 'typing'] as const)('announces the %s loader', (variant) => {
    render(<MascotLoader variant={variant} label="Loading files" />);
    expect(screen.getByRole('status', { name: 'Loading files' })).toBeInTheDocument();
  });
});

describe('AgentMention', () => {
  it('shows the name without "@" next to a decorative, static mascot', () => {
    const { container } = render(
      <p>
        Ask <AgentMention agent={{ id: 'rune', name: 'Rune', mascot: spec }} /> first.
      </p>,
    );
    expect(container.textContent).toBe('Ask Rune first.');
    const mention = container.querySelector('p > span')!;
    expect(mention).toHaveClass('text-info');
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
    expect(mention.querySelector('svg')).toHaveAttribute('width', '18');
  });
});
