/**
 * Pure helpers for the rig board's map (ZX70 build): route line parsing, distances, display text,
 * camera bounds and when to ask the server for a fresh route. No React or native code here.
 */

export type LngLat = [number, number];

export interface RouteOrigin {
  callId: string;
  latitude: number;
  longitude: number;
  requestedAt: number;
}

/** Ask for a new route at most this often while the rig is moving... */
export const ROUTE_REFRESH_MS = 60 * 1000;
/** ...and only once it has moved this far from where the current route started. */
export const ROUTE_REFRESH_METERS = 150;
/** After a failed request, wait this long before trying again. */
export const ROUTE_RETRY_MS = 30 * 1000;

const EARTH_RADIUS_METERS = 6371008.8;
const METERS_PER_MILE = 1609.344;

const toRadians = (degrees: number): number => (degrees * Math.PI) / 180;

export const isValidLatLng = (latitude: number | null | undefined, longitude: number | null | undefined): boolean =>
  typeof latitude === 'number' &&
  typeof longitude === 'number' &&
  Number.isFinite(latitude) &&
  Number.isFinite(longitude) &&
  Math.abs(latitude) <= 90 &&
  Math.abs(longitude) <= 180 &&
  !(latitude === 0 && longitude === 0);

/** Great-circle distance in meters. */
export const distanceMeters = (fromLat: number, fromLng: number, toLat: number, toLng: number): number => {
  const dLat = toRadians(toLat - fromLat);
  const dLng = toRadians(toLng - fromLng);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRadians(fromLat)) * Math.cos(toRadians(toLat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_METERS * Math.asin(Math.min(1, Math.sqrt(a)));
};

/** The coordinates of the server's GeoJSON LineString (a string or an object), or null if unusable. */
export const parseRouteLine = (geometry: unknown): LngLat[] | null => {
  let value: unknown = geometry;
  if (typeof value === 'string') {
    if (!value.trim()) return null;
    try {
      value = JSON.parse(value);
    } catch {
      return null;
    }
  }
  if (!value || typeof value !== 'object') return null;
  const shape = value as { type?: string; coordinates?: unknown; geometry?: unknown };
  if (shape.type === 'Feature') return parseRouteLine(shape.geometry);
  if (shape.type !== 'LineString' || !Array.isArray(shape.coordinates)) return null;
  const points: LngLat[] = [];
  for (const point of shape.coordinates) {
    if (Array.isArray(point) && point.length >= 2 && isValidLatLng(Number(point[1]), Number(point[0]))) {
      points.push([Number(point[0]), Number(point[1])]);
    }
  }
  return points.length >= 2 ? points : null;
};

/** "0.3 mi", "2.4 mi", "12 mi"; short hops in feet. */
export const formatDistance = (meters: number): string => {
  if (!Number.isFinite(meters) || meters < 0) return '';
  const miles = meters / METERS_PER_MILE;
  if (miles < 0.1) return `${Math.max(50, Math.round((meters * 3.28084) / 50) * 50)} ft`;
  if (miles < 10) return `${(Math.round(miles * 10) / 10).toFixed(1)} mi`;
  return `${Math.round(miles)} mi`;
};

/** "1 min", "14 min", "1 h 5 min" (rounded up so the rig is never later than shown). */
export const formatDuration = (seconds: number): string => {
  if (!Number.isFinite(seconds) || seconds < 0) return '';
  const minutes = Math.max(1, Math.ceil(seconds / 60));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `${hours} h ${rest} min` : `${hours} h`;
};

/** 24-hour clock time of arrival, e.g. "14:07". */
export const formatArrival = (nowMs: number, seconds: number): string => {
  if (!Number.isFinite(seconds) || seconds < 0) return '';
  const at = new Date(nowMs + seconds * 1000);
  return `${at.getHours().toString().padStart(2, '0')}:${at.getMinutes().toString().padStart(2, '0')}`;
};

/** North-east and south-west corners around every point, or null for fewer than two distinct points. */
export const boundsOf = (points: LngLat[]): { ne: LngLat; sw: LngLat } | null => {
  if (points.length < 2) return null;
  let minLng = Infinity;
  let minLat = Infinity;
  let maxLng = -Infinity;
  let maxLat = -Infinity;
  for (const [lng, lat] of points) {
    if (lng < minLng) minLng = lng;
    if (lng > maxLng) maxLng = lng;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
  }
  if (maxLng - minLng < 1e-6 && maxLat - minLat < 1e-6) return null;
  return { ne: [maxLng, maxLat], sw: [minLng, minLat] };
};

/**
 * Whether to ask the server for a route now: for a new call, after a failure once the retry wait has
 * passed, or once the rig has driven far enough from where the current route started. A parked rig
 * never asks again.
 */
export const shouldRequestRoute = (args: {
  callId: string | null;
  latitude: number | null;
  longitude: number | null;
  nowMs: number;
  current: RouteOrigin | null;
  lastFailureAt: number | null;
  inFlight: boolean;
}): boolean => {
  const { callId, latitude, longitude, nowMs, current, lastFailureAt, inFlight } = args;
  if (inFlight || !callId || !isValidLatLng(latitude, longitude)) return false;
  if (lastFailureAt !== null && nowMs - lastFailureAt < ROUTE_RETRY_MS) return false;
  if (!current || current.callId !== callId) return true;
  if (nowMs - current.requestedAt < ROUTE_REFRESH_MS) return false;
  return distanceMeters(current.latitude, current.longitude, latitude as number, longitude as number) >= ROUTE_REFRESH_METERS;
};
