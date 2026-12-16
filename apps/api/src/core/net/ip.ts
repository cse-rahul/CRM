import { isIPv4, isIPv6 } from 'node:net';

/** IPv4-mapped IPv6 (::ffff:10.0.0.1) to plain IPv4. */
export function normaliseIp(ip: string | undefined): string | undefined {
  if (!ip) return undefined;
  return ip.startsWith('::ffff:') && isIPv4(ip.slice(7)) ? ip.slice(7) : ip;
}

function ipv4ToInt(ip: string): number {
  return ip.split('.').reduce((acc, o) => (acc << 8) + Number(o), 0) >>> 0;
}

function ipv6ToBigInt(ip: string): bigint {
  const [head, tail] = ip.split('::') as [string, string | undefined];
  const h = head ? head.split(':') : [];
  const t = tail ? tail.split(':') : [];
  const groups = tail === undefined ? h : [...h, ...Array(8 - h.length - t.length).fill('0'), ...t];
  return groups.reduce((acc, g) => (acc << 16n) + BigInt(parseInt(g || '0', 16)), 0n);
}

export function isValidCidr(cidr: string): boolean {
  const [addr, bitsText] = cidr.split('/');
  if (!addr) return false;
  const max = isIPv4(addr) ? 32 : isIPv6(addr) ? 128 : -1;
  if (max < 0) return false;
  if (bitsText === undefined) return true;
  const bits = Number(bitsText);
  return /^\d+$/.test(bitsText) && bits >= 0 && bits <= max;
}

/** Does `ip` fall inside `cidr`? A bare address matches only itself. */
export function ipInCidr(ipRaw: string, cidr: string): boolean {
  const ip = normaliseIp(ipRaw)!;
  const [addr, bitsText] = cidr.split('/') as [string, string | undefined];
  if (isIPv4(ip) && isIPv4(addr)) {
    const bits = bitsText === undefined ? 32 : Number(bitsText);
    const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
    return (ipv4ToInt(ip) & mask) === (ipv4ToInt(addr) & mask);
  }
  if (isIPv6(ip) && isIPv6(addr)) {
    const bits = BigInt(bitsText === undefined ? 128 : Number(bitsText));
    const mask = bits === 0n ? 0n : ((1n << 128n) - 1n) ^ ((1n << (128n - bits)) - 1n);
    return (ipv6ToBigInt(ip) & mask) === (ipv6ToBigInt(addr) & mask);
  }
  return false;
}
