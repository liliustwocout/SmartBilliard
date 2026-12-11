// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import indexHtml from '../index.html?raw';
import manifestText from '../public/manifest.webmanifest?raw';
import icon180 from '../public/apple-touch-icon.png?inline';
import icon192 from '../public/icon-192.png?inline';
import icon512 from '../public/icon-512.png?inline';
import maskable512 from '../public/icon-maskable-512.png?inline';
import { InstallGuide } from './ui/InstallGuide';

/** Kích thước thật của PNG: chiều rộng và cao nằm ở byte 16–23 của tệp. */
function pngSize(dataUrl: string): string {
  const bytes = Uint8Array.from(atob(dataUrl.split(',')[1]), c => c.charCodeAt(0));
  const view = new DataView(bytes.buffer);
  return `${view.getUint32(16)}x${view.getUint32(20)}`;
}

const files: Record<string, string> = { '/icon-192.png': icon192, '/icon-512.png': icon512, '/icon-maskable-512.png': maskable512 };

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('installable web app', () => {
  it('manifest declares a standalone app with icons that match their declared size', () => {
    const manifest = JSON.parse(manifestText);
    expect(manifest.name).toBeTruthy();
    expect(manifest.short_name).toBe('SmartBilliard');
    expect(manifest.start_url).toBe('/');
    expect(manifest.display).toBe('standalone');
    for (const icon of manifest.icons) expect(pngSize(files[icon.src])).toBe(icon.sizes);
    expect(manifest.icons.map((i: { sizes: string }) => i.sizes)).toEqual(['192x192', '512x512', '512x512']);
    expect(manifest.icons.some((i: { purpose?: string }) => i.purpose === 'maskable')).toBe(true);
  });

  it('index.html links the manifest and the iPhone icon', () => {
    expect(indexHtml).toContain('rel="manifest" href="/manifest.webmanifest"');
    expect(indexHtml).toContain('rel="apple-touch-icon" href="/apple-touch-icon.png"');
    expect(pngSize(icon180)).toBe('180x180');
  });

  it('shows install steps for Android and iPhone in the browser', () => {
    render(<InstallGuide />);
    expect(screen.getByText('Cài lên màn hình chính')).toBeTruthy();
    expect(screen.getByText(/Android/)).toBeTruthy();
    expect(screen.getByText(/iPhone/)).toBeTruthy();
  });

  it('hides itself when already opened as an installed app', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('standalone') }));
    const { container } = render(<InstallGuide />);
    expect(container.textContent).toBe('');
  });
});
