// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { eloAfter, MatchDemo, tierName } from './ui/landing/MatchDemo';

afterEach(cleanup);

describe('landing match demo', () => {
  it('computes Elo like the server formula with K = 24', () => {
    expect(eloAfter(1000, 1040, true)).toEqual([1013, 1027]);
    expect(eloAfter(1000, 1040, false)).toEqual([989, 1051]);
    expect(eloAfter(100, 1500, false)).toEqual([100, 1500]);
    expect(tierName(1000)).toBe('Phong trào');
    expect(tierName(1124)).toBe('Khá');
  });

  it('ends the race at 5, updates Elo and starts a new game', async () => {
    render(<MatchDemo />);
    const you = screen.getByRole('button', { name: 'Ghi một điểm cho Bạn' });
    for (let i = 0; i < 5; i++) fireEvent.click(you);
    expect((you as HTMLButtonElement).disabled).toBe(true);
    expect(await screen.findByText(/Elo của bạn \+13, đối thủ -13/)).toBeTruthy();
    expect(screen.getByText('Elo 1013')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Ván mới' }));
    expect((screen.getByRole('button', { name: 'Ghi một điểm cho Bạn' }) as HTMLButtonElement).disabled).toBe(false);
    expect(screen.getByText('Elo 1013')).toBeTruthy();
  });
});
