import { describe, expect, it } from 'vitest';
import type { SessionView } from './api';
import { shortName, tileState } from './ui/TableMap';

const s = (amount_vnd: number, prepaid?: number) => ({ session: { amount_vnd, prepaid } as SessionView });

describe('table map tiles', () => {
  it('colors a tile by session and prepaid deposit', () => {
    expect(tileState({ session: null })).toBe('free');
    expect(tileState(s(30000))).toBe('playing');
    expect(tileState(s(30000, 0))).toBe('playing');
    expect(tileState(s(30000, 50000))).toBe('prepaid');
    expect(tileState(s(50000, 50000))).toBe('prepaid-over');
    expect(tileState(s(70000, 50000))).toBe('prepaid-over');
  });

  it('shortens numbered table names', () => {
    expect(shortName('Bàn 1')).toBe('01');
    expect(shortName('Bàn 12')).toBe('12');
    expect(shortName('VIP')).toBe('VIP');
  });
});
