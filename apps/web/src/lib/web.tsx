import type { MouseEvent } from 'react';

/** "www.example.com" and "example.com/pricing" as people type them; a bare domain gets https:// to open as a link. */
const BARE = /^(www\.)?[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*\.[a-z][a-z0-9-]*[a-z0-9](:\d{1,5})?([/?#]\S*)?$/i;

export const WEB_ADDRESS_MESSAGE = 'Enter a web address like www.example.com';

export function withScheme(raw: string): string {
  const s = raw.trim();
  return !/^[a-z][a-z0-9+.-]*:\/\//i.test(s) && BARE.test(s) ? `https://${s}` : s;
}

export function isWebAddress(raw: string): boolean {
  const s = withScheme(raw);
  if (/\s/.test(s)) return false;
  try {
    const u = new URL(s);
    return (u.protocol === 'http:' || u.protocol === 'https:') && (u.hostname === 'localhost' || /\.[a-z][a-z0-9-]*[a-z0-9]$/i.test(u.hostname) || /^\d{1,3}(\.\d{1,3}){3}$/.test(u.hostname));
  } catch {
    return false;
  }
}

/** A link target that is safe to open: http(s) only, never javascript: or data:. */
export function webHref(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const s = withScheme(value);
  return /^https?:\/\//i.test(s) && isWebAddress(s) ? s : null;
}

/** How an address reads on screen: without the scheme and a lone trailing slash. */
export function webText(value: string): string {
  return value.trim().replace(/^https?:\/\//i, '').replace(/^([^/?#]+)\/$/, '$1');
}

export function WebLink({ value }: { value: unknown }) {
  const href = webHref(value);
  if (!href) return <>{typeof value === 'string' ? value : ''}</>;
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" title={href} onClick={(e: MouseEvent) => e.stopPropagation()}
      className="break-all text-brand-700 hover:underline">
      {webText(String(value))}
    </a>
  );
}
