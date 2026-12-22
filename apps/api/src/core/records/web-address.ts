/**
 * Web addresses as people type them: "www.example.com", "example.com/pricing" or "https://example.com".
 * A bare domain is stored with https:// so it opens as a link everywhere.
 */
const BARE = /^(www\.)?[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*\.[a-z][a-z0-9-]*[a-z0-9](:\d{1,5})?([/?#]\S*)?$/i;

export const WEB_ADDRESS_MESSAGE = 'Enter a web address like www.example.com';

export function withScheme(raw: string): string {
  const s = raw.trim();
  return !/^[a-z][a-z0-9+.-]*:\/\//i.test(s) && BARE.test(s) ? `https://${s}` : s;
}

export function isWebAddress(s: string): boolean {
  if (/\s/.test(s)) return false;
  try {
    const u = new URL(s);
    return (u.protocol === 'http:' || u.protocol === 'https:') && (u.hostname === 'localhost' || /\.[a-z][a-z0-9-]*[a-z0-9]$/i.test(u.hostname) || /^\d{1,3}(\.\d{1,3}){3}$/.test(u.hostname));
  } catch {
    return false;
  }
}
