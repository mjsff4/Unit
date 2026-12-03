/**
 * Rig board map (ZX70 build).
 *
 * A dark, north-up map beside the status tiles: the rig, the active call and the road route between
 * them, with distance, time to go and arrival time. It frames the rig and the call together and keeps
 * them framed as the rig moves, until someone pans or zooms it; RECENTER brings the framing back.
 *
 * The route comes from the Resgrid server's own routing (GET /Routing/GetCallRoute), asked again only
 * after the rig has driven a fair way, never while it is parked. With no road route (no signal, or a
 * call without a map location) it shows a dashed straight line and the straight-line distance.
 */
import type { MapboxCameraRef } from '@/components/maps/mapbox';
import { Crosshair } from 'lucide-react-native';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { getCallRoute } from '@/api/routing/routing';
import Mapbox from '@/components/maps/mapbox';
import { logger } from '@/lib/logging';
import { boundsOf, distanceMeters, formatArrival, formatDistance, formatDuration, isValidLatLng, type LngLat, parseRouteLine, type RouteOrigin, shouldRequestRoute } from '@/lib/rig-map';
import { useLocationStore } from '@/stores/app/location-store';

interface RigMapProps {
  callId: string | null;
  callLatitude: number | null;
  callLongitude: number | null;
  unitId: string | null;
}

interface RouteState extends RouteOrigin {
  line: LngLat[] | null;
  distanceMeters: number;
  durationSeconds: number | null;
  isEstimate: boolean;
  attribution: string | null;
}

interface CameraChange {
  properties: { isUserInteraction: boolean };
}

const PANEL_BACKGROUND = 'rgba(11, 18, 32, 0.9)';
const PANEL_BORDER = '#24324d';
const MUTED_TEXT = '#9fb0c8';
const ROUTE_COLOR = '#60a5fa';
const RIG_COLOR = '#2563eb';
const CALL_COLOR = '#dc2626';
// top, right, bottom, left: room at the bottom for the distance card
const FIT_PADDING: number[] = [60, 50, 120, 50];
const SINGLE_POINT_ZOOM = 14;
const REFIT_MS = 15 * 1000;
const REFIT_METERS = 80;
const TICK_MS = 15 * 1000;
// Before the first GPS fix or call: Illinois, roughly
const FALLBACK_CENTER: LngLat = [-89.2, 40.0];

export const RigMap: React.FC<RigMapProps> = ({ callId, callLatitude, callLongitude, unitId }) => {
  const { t } = useTranslation();
  const cameraRef = useRef<MapboxCameraRef>(null);
  const latitude = useLocationStore((state) => state.latitude);
  const longitude = useLocationStore((state) => state.longitude);
  const heading = useLocationStore((state) => state.heading);

  const [isMapReady, setIsMapReady] = useState(false);
  const [autoFit, setAutoFit] = useState(true);
  const [route, setRoute] = useState<RouteState | null>(null);
  // Why there is no road route: no answer at all (no signal), or the server answered without one.
  const [routeProblem, setRouteProblem] = useState<'offline' | 'unavailable' | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const mounted = useRef(true);
  const inFlight = useRef(false);
  const lastFailureAt = useRef<number | null>(null);
  const currentCallId = useRef<string | null>(callId);
  const lastFit = useRef<{ at: number; key: string; lat: number; lng: number } | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const hasRig = isValidLatLng(latitude, longitude);
  const hasCall = !!callId && isValidLatLng(callLatitude, callLongitude);
  const rigPoint = useMemo<LngLat | null>(() => (hasRig ? [longitude as number, latitude as number] : null), [hasRig, latitude, longitude]);
  const callPoint = useMemo<LngLat | null>(() => (hasCall ? [callLongitude as number, callLatitude as number] : null), [hasCall, callLatitude, callLongitude]);

  useEffect(() => {
    mounted.current = true;
    const timer = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => {
      mounted.current = false;
      clearInterval(timer);
      abortRef.current?.abort();
    };
  }, []);

  // A different call (or none) drops the old route and any request still out for it.
  useEffect(() => {
    currentCallId.current = callId;
    abortRef.current?.abort();
    abortRef.current = null;
    inFlight.current = false;
    lastFailureAt.current = null;
    setRouteProblem(null);
    setRoute((current) => (current && current.callId !== callId ? null : current));
  }, [callId]);

  // Ask the server for the road route when there is a call, and again once the rig has moved on.
  useEffect(() => {
    const nowMs = Date.now();
    if (!hasCall || !shouldRequestRoute({ callId, latitude, longitude, nowMs, current: route, lastFailureAt: lastFailureAt.current, inFlight: inFlight.current })) {
      return;
    }
    const origin: RouteOrigin = { callId: callId as string, latitude: latitude as number, longitude: longitude as number, requestedAt: nowMs };
    const controller = new AbortController();
    abortRef.current = controller;
    inFlight.current = true;
    getCallRoute({ callId: origin.callId, latitude: origin.latitude, longitude: origin.longitude, heading, unitId }, controller.signal)
      .then((result) => {
        const data = result?.Data;
        const line = parseRouteLine(data?.Geometry);
        if (!data || (!line && !(data.DistanceMeters > 0))) {
          throw new Error('The server returned no route');
        }
        if (!mounted.current || currentCallId.current !== origin.callId) return;
        lastFailureAt.current = null;
        setRouteProblem(null);
        setRoute({
          ...origin,
          line,
          distanceMeters: data.DistanceMeters,
          durationSeconds: Number.isFinite(data.DurationSeconds) && data.DurationSeconds > 0 ? data.DurationSeconds : null,
          isEstimate: data.IsEstimate === true,
          attribution: data.Attribution || null,
        });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted || !mounted.current) return;
        const status = (error as { response?: { status?: number } } | null)?.response?.status;
        const answered = typeof status === 'number';
        // No signal: try again in 30 s. The server answered without a route: wait 5 minutes instead.
        lastFailureAt.current = Date.now() + (answered ? 270 * 1000 : 0);
        setRouteProblem(answered ? 'unavailable' : 'offline');
        logger.warn({ message: 'Rig map: could not get the route to the call', context: { error } });
      })
      .finally(() => {
        if (abortRef.current === controller) {
          abortRef.current = null;
          inFlight.current = false;
        }
      });
    // `now` ticks every 15 s so a failed request is retried even while the rig sits still.
  }, [callId, hasCall, latitude, longitude, heading, unitId, route, now]);

  // Everything the framing should show: the rig, the call and the whole route.
  const fitPoints = useMemo<LngLat[]>(() => {
    const points: LngLat[] = [];
    if (rigPoint) points.push(rigPoint);
    if (callPoint) points.push(callPoint);
    if (route?.line) points.push(...route.line);
    return points;
  }, [rigPoint, callPoint, route]);

  const frame = useCallback(
    (key: string) => {
      const camera = cameraRef.current;
      if (!camera) return;
      const bounds = boundsOf(fitPoints);
      if (bounds) {
        camera.fitBounds(bounds.ne, bounds.sw, FIT_PADDING, 800);
      } else {
        const single = rigPoint ?? callPoint;
        if (!single) return;
        camera.setCamera({ centerCoordinate: single, zoomLevel: SINGLE_POINT_ZOOM, animationDuration: 800, animationMode: 'easeTo' });
      }
      lastFit.current = { at: Date.now(), key, lat: latitude ?? 0, lng: longitude ?? 0 };
    },
    [fitPoints, rigPoint, callPoint, latitude, longitude]
  );

  // Re-frame for a new call or route at once, and as the rig moves (at most every 15 s or 80 m).
  const framingKey = `${callId ?? ''}|${route?.requestedAt ?? 0}|${hasRig ? 1 : 0}|${hasCall ? 1 : 0}`;
  useEffect(() => {
    if (!isMapReady || !autoFit) return;
    const last = lastFit.current;
    const moved = last && hasRig ? distanceMeters(last.lat, last.lng, latitude as number, longitude as number) : 0;
    if (!last || last.key !== framingKey || Date.now() - last.at >= REFIT_MS || moved >= REFIT_METERS) {
      frame(framingKey);
    }
  }, [isMapReady, autoFit, framingKey, hasRig, latitude, longitude, frame]);

  const handleMapReady = useCallback(() => setIsMapReady(true), []);

  const handleCameraChanged = useCallback((state: CameraChange) => {
    if (state?.properties?.isUserInteraction) setAutoFit(false);
  }, []);

  const handleRecenter = useCallback(() => {
    lastFit.current = null;
    setAutoFit(true);
  }, []);

  // Route line: the road route, or a dashed straight line when there isn't one.
  const roadLine = route?.line && !route.isEstimate ? route.line : null;
  const straightLine = !roadLine && rigPoint && callPoint ? (route?.line ?? [rigPoint, callPoint]) : null;
  const roadShape = useMemo<GeoJSON.Feature<GeoJSON.LineString> | null>(
    () => (roadLine ? { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: roadLine } } : null),
    [roadLine]
  );
  const straightShape = useMemo<GeoJSON.Feature<GeoJSON.LineString> | null>(
    () => (straightLine ? { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: straightLine } } : null),
    [straightLine]
  );
  const rigShape = useMemo<GeoJSON.Feature<GeoJSON.Point> | null>(() => (rigPoint ? { type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: rigPoint } } : null), [rigPoint]);
  const callShape = useMemo<GeoJSON.Feature<GeoJSON.Point> | null>(() => (callPoint ? { type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: callPoint } } : null), [callPoint]);

  // The card in the corner.
  let title = '';
  let detail = '';
  if (!callId) {
    title = t('rig.no_call', 'No active call');
  } else if (!hasCall) {
    title = t('rig.no_call_location', 'Call has no map location');
    detail = t('rig.use_navigate', 'NAVIGATE can still look up the address');
  } else if (!hasRig) {
    title = t('rig.waiting_gps', 'Waiting for GPS');
  } else if (route && !route.isEstimate) {
    const elapsed = (now - route.requestedAt) / 1000;
    const remaining = route.durationSeconds !== null ? Math.max(0, route.durationSeconds - elapsed) : null;
    title = remaining !== null ? `${formatDistance(route.distanceMeters)} · ${formatDuration(remaining)}` : formatDistance(route.distanceMeters);
    detail = route.durationSeconds !== null ? t('rig.arrive', 'Arrive {{time}}', { time: formatArrival(route.requestedAt, route.durationSeconds) }) : '';
  } else {
    const straight = distanceMeters(latitude as number, longitude as number, callLatitude as number, callLongitude as number);
    title = t('rig.straight_line', '{{distance}} straight line', { distance: formatDistance(straight) });
    detail =
      route?.isEstimate || routeProblem === 'unavailable'
        ? t('rig.no_road_route', 'No road route available')
        : routeProblem === 'offline'
          ? t('rig.route_offline', 'No route right now (no signal?)')
          : t('rig.getting_route', 'Getting route…');
  }
  const source = route?.attribution && !route.isEstimate ? t('rig.route_by', 'Route: {{source}}', { source: route.attribution }) : '';

  const initialCenter = rigPoint ?? callPoint ?? FALLBACK_CENTER;
  const initialZoom = rigPoint || callPoint ? SINGLE_POINT_ZOOM : 6;

  return (
    <View style={styles.container}>
      <Mapbox.MapView
        style={styles.map}
        styleURL={Mapbox.StyleURL.Dark}
        rotateEnabled={false}
        pitchEnabled={false}
        compassEnabled={false}
        attributionPosition={{ top: 8, left: 8 }}
        onDidFinishLoadingMap={handleMapReady}
        onCameraChanged={handleCameraChanged}
      >
        <Mapbox.Camera ref={cameraRef} defaultSettings={{ centerCoordinate: initialCenter, zoomLevel: initialZoom }} />

        {roadShape ? (
          <Mapbox.ShapeSource id="rig-route" shape={roadShape}>
            <Mapbox.LineLayer id="rig-route-casing" style={{ lineColor: '#0b1220', lineWidth: 10, lineCap: 'round', lineJoin: 'round' }} />
            <Mapbox.LineLayer id="rig-route-line" style={{ lineColor: ROUTE_COLOR, lineWidth: 6, lineCap: 'round', lineJoin: 'round' }} />
          </Mapbox.ShapeSource>
        ) : null}

        {straightShape ? (
          <Mapbox.ShapeSource id="rig-straight" shape={straightShape}>
            <Mapbox.LineLayer id="rig-straight-line" style={{ lineColor: '#94a3b8', lineWidth: 3, lineDasharray: [2, 2] }} />
          </Mapbox.ShapeSource>
        ) : null}

        {callShape ? (
          <Mapbox.ShapeSource id="rig-call" shape={callShape}>
            <Mapbox.CircleLayer id="rig-call-dot" style={{ circleRadius: 11, circleColor: CALL_COLOR, circleStrokeColor: '#ffffff', circleStrokeWidth: 3 }} />
          </Mapbox.ShapeSource>
        ) : null}

        {rigShape ? (
          <Mapbox.ShapeSource id="rig-truck" shape={rigShape}>
            <Mapbox.CircleLayer id="rig-truck-halo" style={{ circleRadius: 16, circleColor: RIG_COLOR, circleOpacity: 0.25 }} />
            <Mapbox.CircleLayer id="rig-truck-dot" style={{ circleRadius: 9, circleColor: RIG_COLOR, circleStrokeColor: '#ffffff', circleStrokeWidth: 3 }} />
          </Mapbox.ShapeSource>
        ) : null}
      </Mapbox.MapView>

      {/* Distance / time card */}
      <View style={styles.card} pointerEvents="none">
        <Text style={styles.cardTitle} numberOfLines={1}>
          {title}
        </Text>
        {detail ? (
          <Text style={styles.cardDetail} numberOfLines={1}>
            {detail}
          </Text>
        ) : null}
        {source ? (
          <Text style={styles.cardSource} numberOfLines={1}>
            {source}
          </Text>
        ) : null}
      </View>

      {/* Key */}
      <View style={styles.legend} pointerEvents="none">
        <View style={[styles.legendDot, { backgroundColor: RIG_COLOR }]} />
        <Text style={styles.legendText}>{t('rig.legend_rig', 'Rig')}</Text>
        <View style={[styles.legendDot, { backgroundColor: CALL_COLOR }]} />
        <Text style={styles.legendText}>{t('rig.legend_call', 'Call')}</Text>
      </View>

      {!autoFit ? (
        <Pressable style={styles.recenter} onPress={handleRecenter} accessibilityRole="button" testID="rig-map-recenter">
          <Crosshair size={22} color="#ffffff" />
          <Text style={styles.recenterText}>{t('rig.recenter', 'RECENTER')}</Text>
        </Pressable>
      ) : null}
    </View>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0b1220' },
  map: { flex: 1 },
  card: {
    position: 'absolute',
    left: 10,
    bottom: 10,
    right: 110,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 12,
    backgroundColor: PANEL_BACKGROUND,
    borderWidth: 1,
    borderColor: PANEL_BORDER,
  },
  cardTitle: { color: '#ffffff', fontSize: 26, fontWeight: '800' },
  cardDetail: { color: '#ffffff', fontSize: 17, fontWeight: '600', marginTop: 2 },
  cardSource: { color: MUTED_TEXT, fontSize: 12, marginTop: 4 },
  legend: {
    position: 'absolute',
    right: 10,
    bottom: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 10,
    backgroundColor: PANEL_BACKGROUND,
  },
  legendDot: { width: 12, height: 12, borderRadius: 6, borderWidth: 2, borderColor: '#ffffff' },
  legendText: { color: '#ffffff', fontSize: 13, fontWeight: '700', marginRight: 4 },
  recenter: {
    position: 'absolute',
    right: 10,
    top: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    height: 52,
    paddingHorizontal: 18,
    borderRadius: 12,
    backgroundColor: '#1e3a8a',
  },
  recenterText: { color: '#ffffff', fontSize: 17, fontWeight: '800' },
});
