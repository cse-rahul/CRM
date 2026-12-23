import { Injectable, Logger } from '@nestjs/common';

export interface Point { lat: number; lng: number }
export interface Leg { km: number; source: 'ROAD' | 'ESTIMATE' }

/** Great-circle distance in metres. */
export function haversineMeters(a: Point, b: Point): number {
  const R = 6_371_000;
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Roads are longer than the straight line: about 1.3× in Indian cities. Used only when routing is unavailable. */
export const ROAD_FACTOR = 1.3;
const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * Road distance on OpenStreetMap through OSRM. ROUTING_URL points at an OSRM server (self-hosted for production;
 * the public demo server by default, which is for light use only); "off" turns routing off. Only coordinates are
 * sent, never names. When routing fails each leg falls back to the straight line × ROAD_FACTOR, marked ESTIMATE.
 */
@Injectable()
export class RoutingService {
  private readonly log = new Logger('Routing');

  private base(): string | null {
    const url = process.env.ROUTING_URL ?? (process.env.NODE_ENV === 'test' ? 'off' : 'https://router.project-osrm.org');
    return url === 'off' ? null : url.replace(/\/$/, '');
  }

  estimate(points: Point[]): Leg[] {
    return points.slice(1).map((p, i) => ({ km: round2((haversineMeters(points[i]!, p) / 1000) * ROAD_FACTOR), source: 'ESTIMATE' as const }));
  }

  /** One leg per consecutive pair of points. */
  async legs(points: Point[]): Promise<Leg[]> {
    if (points.length < 2) return [];
    const base = this.base();
    if (!base) return this.estimate(points);
    const coords = points.map((p) => `${p.lng.toFixed(6)},${p.lat.toFixed(6)}`).join(';');
    try {
      const res = await fetch(`${base}/route/v1/driving/${coords}?overview=false&alternatives=false&steps=false`, {
        signal: AbortSignal.timeout(5000), headers: { 'User-Agent': 'crm-routing/1.0' },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const body = (await res.json()) as { code?: string; routes?: { legs?: { distance: number }[] }[] };
      const legs = body.routes?.[0]?.legs;
      if (body.code !== 'Ok' || !legs || legs.length !== points.length - 1) throw new Error(body.code ?? 'no route');
      return legs.map((l) => ({ km: round2(l.distance / 1000), source: 'ROAD' as const }));
    } catch (e) {
      this.log.warn(`Road distance unavailable, using estimates: ${e instanceof Error ? e.message : String(e)}`);
      return this.estimate(points);
    }
  }
}
