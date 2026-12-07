// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { CountUp } from './ui/CountUp';
import { floatText, lively, starBurst } from './ui/motion';

afterEach(cleanup);

describe('motion helpers & CountUp', () => {
  it('returns false for lively() in jsdom without matchMedia', () => {
    expect(lively()).toBe(false);
  });

  it('does not append child elements in floatText and starBurst when lively() is false', () => {
    const div = document.createElement('div');
    floatText(div, '+5 XP');
    starBurst(div);
    expect(div.children.length).toBe(0);
  });

  it('renders the final formatted number immediately in CountUp', () => {
    render(<CountUp value={120000} />);
    expect(screen.getByText('120.000')).toBeTruthy();
  });
});
