// "Närmast mig": the position lives in memory and sessionStorage on this device only.
// It is sent to the server with the listing request to sort by distance and is never stored there
// and never saved with the filters.
export type NearMe = { lat: number; lon: number };

const KEY = "blixtbo-near-me";
let current: NearMe | null = null;

export function getNearMe(): NearMe | null {
  if (current) return current;
  if (typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as NearMe;
    if (typeof parsed.lat === "number" && typeof parsed.lon === "number") current = parsed;
  } catch {
    return null;
  }
  return current;
}

export function setNearMe(value: NearMe | null) {
  current = value;
  if (typeof window === "undefined") return;
  try {
    if (value) window.sessionStorage.setItem(KEY, JSON.stringify(value));
    else window.sessionStorage.removeItem(KEY);
  } catch {
    // private mode: the in-memory value still works for this visit
  }
}

export type NearMeError = "unsupported" | "denied" | "unavailable";

/** Asks the browser for the position (shows the permission prompt). */
export function askNearMe(): Promise<NearMe> {
  return new Promise((resolve, reject) => {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      reject("unsupported" satisfies NearMeError);
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (position) => {
        const value = { lat: position.coords.latitude, lon: position.coords.longitude };
        setNearMe(value);
        resolve(value);
      },
      (error) => reject((error.code === 1 ? "denied" : "unavailable") satisfies NearMeError),
      { enableHighAccuracy: false, timeout: 10000, maximumAge: 300000 },
    );
  });
}
