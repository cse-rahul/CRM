export interface Fix { lat: number; lng: number; accuracy: number }

/** The phone's location once, when the person presses a button (never in the background). */
export function currentFix(timeoutMs = 20_000): Promise<Fix> {
  return new Promise((resolve, reject) => {
    if (!('geolocation' in navigator)) { reject(new Error('This browser cannot share its location')); return; }
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy: Math.round(p.coords.accuracy) }),
      (e) => reject(new Error(
        e.code === e.PERMISSION_DENIED ? 'Location is blocked for this site. Allow it in the browser settings and try again.'
          : e.code === e.TIMEOUT ? 'Could not get a location in time. Try again, outdoors if you can.'
            : 'Could not get your location',
      )),
      { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: 0 },
    );
  });
}

export const osmLink = (lat: number, lng: number) => `https://www.openstreetmap.org/?mlat=${lat.toFixed(6)}&mlon=${lng.toFixed(6)}#map=17/${lat.toFixed(6)}/${lng.toFixed(6)}`;
