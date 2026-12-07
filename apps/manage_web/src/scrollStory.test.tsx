// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ScrollStory } from './ui/LandingParts';
import type { Item } from './ui/LandingParts';

const ITEMS: Item[] = [
  ['clock', 'Một', 'a'],
  ['ledger', 'Hai', 'b'],
  ['watch', 'Ba', 'c'],
];

afterEach(cleanup);

describe('ScrollStory', () => {
  it('switches items with the list and the prev/next buttons, not with page scroll', () => {
    const onDone = vi.fn();
    render(<ScrollStory id="t" listLabel="Danh sách" items={ITEMS} onDone={onDone} doneLabel="Xong" />);
    const shown = () => screen.getByRole('heading', { level: 3 }).textContent;
    expect(shown()).toBe('Một');
    expect(screen.getByRole('button', { name: 'Mục trước' }).hasAttribute('disabled')).toBe(true);

    window.dispatchEvent(new Event('scroll'));
    expect(shown()).toBe('Một');

    fireEvent.click(screen.getByRole('button', { name: 'Tiếp →' }));
    expect(shown()).toBe('Hai');
    fireEvent.click(screen.getByRole('tab', { name: 'Ba' }));
    expect(shown()).toBe('Ba');
    fireEvent.click(screen.getByRole('button', { name: 'Xong' }));
    expect(onDone).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Mục trước' }));
    expect(shown()).toBe('Hai');
  });
});
