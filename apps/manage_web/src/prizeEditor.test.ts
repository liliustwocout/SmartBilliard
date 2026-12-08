import { describe, expect, it } from 'vitest';
import { toPayload, type PrizeDraft } from './ui/PrizeEditor';
import { prizeText } from './pages/customer/prize';

const row = (patch: Partial<PrizeDraft>): PrizeDraft => ({ name: 'Ô', kind: 'points', value: '10', percent: '50', stock: '', days: '30', ...patch });

describe('quà tặng hiện vật', () => {
  it('gửi giá trị 0 nhưng giữ số lượng còn lại', () => {
    const { prizes, problem } = toPayload([row({ name: 'Kitkat', kind: 'gift', value: '', stock: '12' }), row({ name: 'Chúc may mắn', kind: 'nothing', stock: '5' })]);
    expect(problem).toBe('');
    expect(prizes[0]).toMatchObject({ name: 'Kitkat', kind: 'gift', value: 0, stock: 12 });
    expect(prizes[1]).toMatchObject({ kind: 'nothing', value: 0, stock: null });
  });

  it('hiện tên món quà cho khách', () => {
    expect(prizeText('gift', 0, 'Kitkat')).toBe('Quà tặng: Kitkat');
  });
});
