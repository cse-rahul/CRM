import { decryptSecret, encryptSecret, hashPassword, sha256, verifyPassword } from './crypto';
import { base32Decode, base32Encode, hotp, totp, verifyTotp } from './totp';
import { ipInCidr, isValidCidr, normaliseIp } from '../net/ip';

describe('passwords', () => {
  it('hashes with a salt and verifies', async () => {
    const a = await hashPassword('Str0ng-Passw0rd!');
    const b = await hashPassword('Str0ng-Passw0rd!');
    expect(a).not.toBe(b);
    expect(a.startsWith('scrypt$')).toBe(true);
    expect(await verifyPassword('Str0ng-Passw0rd!', a)).toBe(true);
    expect(await verifyPassword('wrong', a)).toBe(false);
    expect(await verifyPassword('x', 'bcrypt$whatever')).toBe(false);
  });
});

describe('secrets at rest', () => {
  it('round-trips and detects tampering', () => {
    const sealed = encryptSecret('JBSWY3DPEHPK3PXP');
    expect(sealed).not.toContain('JBSWY3DPEHPK3PXP');
    expect(decryptSecret(sealed)).toBe('JBSWY3DPEHPK3PXP');
    const parts = sealed.split('.');
    parts[3] = Buffer.from('tampered').toString('base64url');
    expect(() => decryptSecret(parts.join('.'))).toThrow();
    expect(() => decryptSecret('v0.a.b.c')).toThrow('Unknown secret format');
  });
  it('sha256', () => {
    expect(sha256('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
});

describe('TOTP (RFC 4226 / 6238 test vectors)', () => {
  const secret = Buffer.from('12345678901234567890');
  it('HOTP matches RFC 4226 appendix D', () => {
    expect([0, 1, 2, 9].map((c) => hotp(secret, c))).toEqual(['755224', '287082', '359152', '520489']);
  });
  it('TOTP matches RFC 6238 appendix B (SHA-1, 8 digits)', () => {
    const b32 = base32Encode(secret);
    expect(totp(b32, 59_000, 8)).toBe('94287082');
    expect(totp(b32, 1_111_111_109_000, 8)).toBe('07081804');
    expect(totp(b32, 20_000_000_000_000, 8)).toBe('65353130');
  });
  it('accepts one step of drift, no more', () => {
    const b32 = base32Encode(secret);
    const now = 1_111_111_109_000;
    expect(verifyTotp(b32, totp(b32, now), now)).toBe(true);
    expect(verifyTotp(b32, totp(b32, now - 30_000), now)).toBe(true);
    expect(verifyTotp(b32, totp(b32, now - 90_000), now)).toBe(false);
    expect(verifyTotp(b32, 'abcdef', now)).toBe(false);
  });
  it('base32 round-trips', () => {
    expect(base32Decode(base32Encode(Buffer.from('hello world'))).toString()).toBe('hello world');
    expect(() => base32Decode('!!')).toThrow();
  });
});

describe('IP allow-list matching', () => {
  it('matches IPv4 and IPv6 ranges', () => {
    expect(ipInCidr('10.20.3.4', '10.20.0.0/16')).toBe(true);
    expect(ipInCidr('10.21.3.4', '10.20.0.0/16')).toBe(false);
    expect(ipInCidr('::ffff:127.0.0.1', '127.0.0.1')).toBe(true);
    expect(ipInCidr('1.2.3.4', '0.0.0.0/0')).toBe(true);
    expect(ipInCidr('2001:db8::1', '2001:db8::/32')).toBe(true);
    expect(ipInCidr('2001:db9::1', '2001:db8::/32')).toBe(false);
    expect(ipInCidr('10.0.0.1', '2001:db8::/32')).toBe(false);
  });
  it('validates CIDR text', () => {
    expect(isValidCidr('10.0.0.0/8')).toBe(true);
    expect(isValidCidr('10.0.0.0/33')).toBe(false);
    expect(isValidCidr('2001:db8::/48')).toBe(true);
    expect(isValidCidr('nope')).toBe(false);
    expect(normaliseIp(undefined)).toBeUndefined();
  });
});
