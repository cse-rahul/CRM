/** Where an item sits on the layout: its column (0 left, 1 right) and place, as /meta serves them. */
export interface Placed { column?: number; position?: number }

/**
 * A section's fields in their two columns, top to bottom, standard and custom fields together. Fields without a
 * column (the app's own sections) fill left, right, left… in their order.
 */
export function sectionColumns<T>(items: { item: T; at: Placed }[]): [T[], T[]] {
  const sorted = [...items].sort((a, b) => (a.at.position ?? Number.MAX_SAFE_INTEGER) - (b.at.position ?? Number.MAX_SAFE_INTEGER));
  const columns: [T[], T[]] = [[], []];
  for (const { item, at } of sorted) {
    const c = at.column === 0 || at.column === 1 ? at.column : columns[0].length <= columns[1].length ? 0 : 1;
    columns[c].push(item);
  }
  return columns;
}
