/**
 * Serial numbers from pasted text: a column copied from Excel, a comma or space separated list, one per line, or a mix.
 * Serial numbers never contain spaces, so any whitespace, comma or semicolon separates them.
 */
export function parseSerials(text: string): string[] {
  return text.split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean);
}

/** The serial numbers that appear more than once (each listed once). */
export function duplicates(list: string[]): Set<string> {
  const seen = new Set<string>();
  const dup = new Set<string>();
  for (const s of list) (seen.has(s) ? dup : seen).add(s);
  return dup;
}

/** Add pasted serials to a list, keeping the order and skipping ones already in it. */
export function addSerials(list: string[], text: string): string[] {
  const out = [...list];
  for (const s of parseSerials(text)) if (!out.includes(s)) out.push(s);
  return out;
}

/**
 * A run of serial numbers from a first and last one that differ only in a trailing number:
 * SN0098 to SN0102 → SN0098, SN0099, SN0100, SN0101, SN0102 (zero padding kept). Null when they do not form a run.
 */
export function serialRange(first: string, last: string, max = 5000): string[] | null {
  const a = /^(.*?)(\d+)$/.exec(first.trim());
  const b = /^(.*?)(\d+)$/.exec(last.trim());
  if (!a || !b || a[1] !== b[1]) return null;
  const from = BigInt(a[2]!);
  const to = BigInt(b[2]!);
  if (to < from || to - from >= BigInt(max)) return null;
  const width = a[2]!.length;
  const out: string[] = [];
  for (let n = from; n <= to; n++) out.push(`${a[1]}${n.toString().padStart(width, '0')}`);
  return out;
}
