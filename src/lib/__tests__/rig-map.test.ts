import { boundsOf, distanceMeters, formatArrival, formatDistance, formatDuration, isValidLatLng, parseRouteLine, ROUTE_REFRESH_MS, ROUTE_RETRY_MS, shouldRequestRoute } from '@/lib/rig-map';

describe('rig map helpers', () => {
  it('parses the server route line from a string or an object and drops bad points', () => {
    const line = { type: 'LineString', coordinates: [[-88.9, 41.3], [-88.85, 41.32], ['x', 1], [-88.8, 41.35]] };
    expect(parseRouteLine(JSON.stringify(line))).toEqual([[-88.9, 41.3], [-88.85, 41.32], [-88.8, 41.35]]);
    expect(parseRouteLine(line)).toHaveLength(3);
    expect(parseRouteLine({ type: 'Feature', geometry: line })).toHaveLength(3);
    expect(parseRouteLine('not json')).toBeNull();
    expect(parseRouteLine({ type: 'Point', coordinates: [-88.9, 41.3] })).toBeNull();
    expect(parseRouteLine({ type: 'LineString', coordinates: [[-88.9, 41.3]] })).toBeNull();
    expect(parseRouteLine(null)).toBeNull();
  });

  it('measures distance and rejects empty coordinates', () => {
    // About 1 degree of latitude
    expect(distanceMeters(41, -88, 42, -88)).toBeGreaterThan(111000);
    expect(distanceMeters(41, -88, 42, -88)).toBeLessThan(111400);
    expect(isValidLatLng(0, 0)).toBe(false);
    expect(isValidLatLng(null, -88)).toBe(false);
    expect(isValidLatLng(41.3, -88.9)).toBe(true);
  });

  it('formats distance, drive time and arrival for the board', () => {
    expect(formatDistance(30)).toBe('100 ft');
    expect(formatDistance(3862)).toBe('2.4 mi');
    expect(formatDistance(19312)).toBe('12 mi');
    expect(formatDuration(20)).toBe('1 min');
    expect(formatDuration(361)).toBe('7 min');
    expect(formatDuration(3900)).toBe('1 h 5 min');
    expect(formatDuration(7200)).toBe('2 h');
    const noon = new Date(2026, 11, 3, 12, 0, 0).getTime();
    expect(formatArrival(noon, 420)).toBe('12:07');
  });

  it('bounds a set of points and ignores a single spot', () => {
    expect(boundsOf([[-88.9, 41.3], [-88.8, 41.35], [-88.85, 41.2]])).toEqual({ ne: [-88.8, 41.35], sw: [-88.9, 41.2] });
    expect(boundsOf([[-88.9, 41.3]])).toBeNull();
    expect(boundsOf([[-88.9, 41.3], [-88.9, 41.3]])).toBeNull();
  });

  it('asks for a route for a new call, after driving away, and not while parked', () => {
    const base = { callId: '53', latitude: 41.3, longitude: -88.9, nowMs: 1_000_000, lastFailureAt: null, inFlight: false };
    expect(shouldRequestRoute({ ...base, current: null })).toBe(true);
    expect(shouldRequestRoute({ ...base, current: null, inFlight: true })).toBe(false);
    expect(shouldRequestRoute({ ...base, callId: null, current: null })).toBe(false);
    expect(shouldRequestRoute({ ...base, latitude: null, current: null })).toBe(false);
    const current = { callId: '53', latitude: 41.3, longitude: -88.9, requestedAt: base.nowMs };
    expect(shouldRequestRoute({ ...base, current: { ...current, callId: '54' } })).toBe(true);
    // Parked: time passes, no movement
    expect(shouldRequestRoute({ ...base, nowMs: base.nowMs + ROUTE_REFRESH_MS * 5, current })).toBe(false);
    // Moved ~550 m but too soon
    expect(shouldRequestRoute({ ...base, latitude: 41.305, current })).toBe(false);
    // Moved ~550 m and a minute has passed
    expect(shouldRequestRoute({ ...base, latitude: 41.305, nowMs: base.nowMs + ROUTE_REFRESH_MS, current })).toBe(true);
    // A recent failure waits before retrying
    expect(shouldRequestRoute({ ...base, current: null, lastFailureAt: base.nowMs - ROUTE_RETRY_MS + 1000 })).toBe(false);
    expect(shouldRequestRoute({ ...base, current: null, lastFailureAt: base.nowMs - ROUTE_RETRY_MS })).toBe(true);
  });
});
