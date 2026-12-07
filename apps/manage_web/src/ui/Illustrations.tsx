/** Hình minh hoạ của trang giới thiệu. Chỉ để trang trí: nội dung nằm ở chữ bên cạnh. */
const FILES = import.meta.glob<string>('../assets/art/*.webp', { eager: true, import: 'default' });

export type ArtName = 'clock' | 'ledger' | 'watch' | 'leave' | 'bill' | 'calendar' | 'chart' | 'gift'
  | 'table' | 'drink' | 'cash' | 'report' | 'name' | 'checkin' | 'wheel' | 'camera' | 'box' | 'hint' | 'staff' | 'qr' | 'versus' | 'rank' | 'profile';

export function Art({ name }: { name: ArtName }) {
  return <img className="art" src={FILES[`../assets/art/${name}.webp`]} alt="" width={440} height={440} loading="lazy" />;
}
