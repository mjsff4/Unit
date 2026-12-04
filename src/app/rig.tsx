/**
 * Rig mode status board (ZX70 build).
 *
 * A full-screen, glove-friendly board for a vehicle-mounted tablet: every status the unit can set as
 * a big colored tile, with the unit, its current status and time in it, the active call, and GPS
 * health across the top. A dark map with the rig, the call and the route sits beside the tiles
 * (TILES ONLY hides it). Tapping a tile runs the normal status flow (the app's status sheet handles
 * destinations, notes, offline queueing and saving), so dispatch sees exactly what the regular
 * buttons send. The screen stays awake while the board is up.
 */
import { useKeepAwake } from 'expo-keep-awake';
import { Redirect, Stack, useRouter } from 'expo-router';
import { LayoutGrid, ListChecks, LogOut, Map as MapIcon, Navigation, Siren } from 'lucide-react-native';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { type LayoutChangeEvent, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { type Edge, SafeAreaView } from 'react-native-safe-area-context';

import { RigMap } from '@/components/rig/rig-map';
import { RigStatusConfirm } from '@/components/rig/rig-status-confirm';
import { useRigDispatchStore } from '@/hooks/use-rig-dispatch-watch';
import { HoldToConfirmButton } from '@/components/status/hold-to-confirm-button';
import { useAuthStore } from '@/lib/auth';
import { isFieldRedacted, ProtectedFieldIds } from '@/lib/data-protection/redacted';
import { openMapsWithDirections } from '@/lib/navigation';
import { getOfferedStatuses, resolveCurrentStatusId } from '@/lib/status-flow';
import { isRigMapHidden, setRigMapHidden, setRigModeEnabled } from '@/lib/storage/rig-mode';
import { readableColors } from '@/lib/utils';
import { type StatusesResultData } from '@/models/v4/statuses/statusesResultData';
import { useCoreStore } from '@/stores/app/core-store';
import { useLocationStore } from '@/stores/app/location-store';
import { useToastStore } from '@/stores/toast/store';

const BOARD_BACKGROUND = '#0b1220';
const PANEL_BACKGROUND = '#162033';
const PANEL_BORDER = '#24324d';
const MUTED_TEXT = '#9fb0c8';
const TICK_MS = 5000;

type GpsHealth = 'good' | 'stale' | 'none';

/** Columns for the narrower tile column beside the map (sized for the ZX70's 7-inch screen). */
const columnsBesideMap = (count: number): number => (count <= 4 ? 1 : 2);
/** More statuses than this (say, with all statuses shown) don't fit beside the map; tiles take the board. */
const MAX_TILES_BESIDE_MAP = 8;

const columnsFor = (count: number): number => {
  if (count <= 2) return Math.max(count, 1);
  if (count <= 4) return 2;
  if (count <= 6) return 3;
  if (count <= 12) return 4;
  return 5;
};

const parseTimestamp = (value?: string | null): number | null => {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
};

const formatClock = (ms: number): string => {
  const date = new Date(ms);
  const hours = date.getHours();
  const minutes = date.getMinutes().toString().padStart(2, '0');
  return `${hours.toString().padStart(2, '0')}:${minutes}`;
};

const formatElapsed = (fromMs: number, nowMs: number): string => {
  const totalMinutes = Math.max(0, Math.floor((nowMs - fromMs) / 60000));
  if (totalMinutes < 60) return `${totalMinutes} min`;
  const hours = Math.floor(totalMinutes / 60);
  return `${hours} h ${totalMinutes % 60} min`;
};

const TILE_GAP = 10;

/**
 * Font size that fits a status name on at most two lines of a tile. Computed here instead of
 * adjustsFontSizeToFit, which on Android can shrink a re-rendered tile's text to nothing.
 */
const tileFontSizeFor = (text: string, tileWidth: number, tileHeight: number): number => {
  const words = (text || '').toUpperCase().split(/\s+/).filter(Boolean);
  const longestWord = words.reduce((max, word) => Math.max(max, word.length), 1);
  const charsPerLine = Math.max(longestWord, Math.ceil((text || '').length / 2), 4);
  // Bold capitals run about 0.74 em wide; the 6 px border on each side and a little padding come off first.
  const byWidth = Math.max(0, tileWidth - 28) / (charsPerLine * 0.74);
  const byHeight = tileHeight * 0.3;
  return Math.max(16, Math.min(40, byWidth, byHeight));
};

const parseCoordinate = (value: unknown): number | null => {
  const parsed = typeof value === 'number' ? value : parseFloat(String(value ?? ''));
  return Number.isFinite(parsed) ? parsed : null;
};

const RigScreen: React.FC = () => {
  useKeepAwake();
  const { t } = useTranslation();
  const router = useRouter();
  const authStatus = useAuthStore((state) => state.status);

  const activeUnit = useCoreStore((state) => state.activeUnit);
  const activeUnitId = useCoreStore((state) => state.activeUnitId);
  const activeUnitStatus = useCoreStore((state) => state.activeUnitStatus);
  const activeStatuses = useCoreStore((state) => state.activeStatuses);
  const activeCall = useCoreStore((state) => state.activeCall);
  const showToast = useToastStore((state) => state.showToast);
  const gpsAccuracy = useLocationStore((state) => state.accuracy);
  const gpsTimestamp = useLocationStore((state) => state.timestamp);

  const [now, setNow] = useState(() => Date.now());
  // A call this unit gets dispatched to becomes the active call by itself (flagged NEW CALL for 2 min).
  // Set by the app-wide dispatch watcher (app layout) while rig mode is on.
  const dispatch = useRigDispatchStore((state) => state.latest);
  const [showAllStatuses, setShowAllStatuses] = useState(false);
  const [confirmStatus, setConfirmStatus] = useState<StatusesResultData | null>(null);
  const [gridSize, setGridSize] = useState({ width: 0, height: 0 });
  const [mapHidden, setMapHidden] = useState(() => isRigMapHidden());

  const handleGridLayout = useCallback((event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    setGridSize((current) => (Math.abs(current.width - width) < 1 && Math.abs(current.height - height) < 1 ? current : { width, height }));
  }, []);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), TICK_MS);
    return () => clearInterval(timer);
  }, []);

  const currentStatusId = useMemo(() => {
    if (!activeUnitStatus || (activeUnitId && activeUnitStatus.UnitId && String(activeUnitStatus.UnitId) !== String(activeUnitId))) {
      return null;
    }
    return resolveCurrentStatusId(activeStatuses?.Statuses, activeUnitStatus);
  }, [activeStatuses?.Statuses, activeUnitId, activeUnitStatus]);

  const offered = useMemo(() => getOfferedStatuses(activeStatuses?.Statuses, currentStatusId, showAllStatuses), [activeStatuses?.Statuses, currentStatusId, showAllStatuses]);

  // A new status brings its own next statuses; go back to the narrowed list.
  useEffect(() => {
    setShowAllStatuses(false);
  }, [currentStatusId]);

  const currentOption = useMemo(() => (activeStatuses?.Statuses ?? []).find((status) => String(status.Id) === currentStatusId) ?? null, [activeStatuses?.Statuses, currentStatusId]);
  const currentColors = readableColors(currentOption?.BColor, '#334155');
  const statusSince = parseTimestamp(activeUnitStatus?.TimestampUtc) ?? parseTimestamp(activeUnitStatus?.Timestamp);

  const gpsAgeMs = gpsTimestamp ? now - gpsTimestamp : null;
  const gpsHealth: GpsHealth = gpsAgeMs === null ? 'none' : gpsAgeMs <= 60000 && (gpsAccuracy ?? 999) <= 50 ? 'good' : gpsAgeMs <= 300000 ? 'stale' : 'none';
  const gpsColor = gpsHealth === 'good' ? '#22c55e' : gpsHealth === 'stale' ? '#f59e0b' : '#ef4444';
  const gpsLabel =
    gpsHealth === 'none'
      ? t('rig.gps_none', 'No GPS')
      : gpsHealth === 'stale'
        ? t('rig.gps_stale', 'GPS old')
        : t('rig.gps_ok', 'GPS ±{{meters}} m', { meters: Math.round(gpsAccuracy ?? 0) });

  const handleStatusPress = useCallback((status: StatusesResultData) => {
    setConfirmStatus(status);
  }, []);

  // Go back to the app that is already underneath the board. Pushing '/' stacked a whole second copy
  // of the app (with its own map) on every trip, and with ~10 maps open the ZX70's Intel graphics
  // driver stalled and Android froze the app ("not responding").
  const handleOpenApp = useCallback(() => {
    router.dismissTo('/');
  }, [router]);

  // Navigate to the active call: its coordinates, or its address when it has none (and it is not withheld).
  const isNewCall = !!dispatch && !!activeCall?.CallId && String(activeCall.CallId) === dispatch.callId && now - dispatch.at < 2 * 60 * 1000;

  const callNavigation = useMemo(() => {
    if (!activeCall?.CallId) return null;
    let latitude = parseCoordinate(activeCall.Latitude);
    let longitude = parseCoordinate(activeCall.Longitude);
    if (latitude === null || longitude === null || (latitude === 0 && longitude === 0)) {
      const parts = (activeCall.Geolocation || '').split(',');
      latitude = parts.length === 2 ? parseCoordinate(parts[0].trim()) : null;
      longitude = parts.length === 2 ? parseCoordinate(parts[1].trim()) : null;
    }
    const address = activeCall.Address && !isFieldRedacted(activeCall.RedactedFields, ProtectedFieldIds.callAddress, activeCall.Address) ? activeCall.Address.trim() : '';
    if ((latitude === null || longitude === null) && !address) return null;
    return { latitude, longitude, address, name: address || activeCall.Name };
  }, [activeCall]);

  const handleNavigate = useCallback(async () => {
    if (!callNavigation) return;
    const { latitude: userLatitude, longitude: userLongitude } = useLocationStore.getState();
    const opened = await openMapsWithDirections(callNavigation.latitude, callNavigation.longitude, callNavigation.name, userLatitude || undefined, userLongitude || undefined, callNavigation.address);
    if (!opened) {
      showToast('error', t('call_detail.failed_to_open_maps'));
    }
  }, [callNavigation, showToast, t]);

  const handleOpenCall = useCallback(() => {
    if (activeCall?.CallId) {
      router.push(`/call/${activeCall.CallId}`);
    }
  }, [activeCall?.CallId, router]);

  const handleToggleMap = useCallback(() => {
    setMapHidden((hidden) => {
      setRigMapHidden(!hidden);
      return !hidden;
    });
  }, []);

  const handleExitRigMode = useCallback(() => {
    setRigModeEnabled(false);
    showToast('info', t('rig.exited', 'Rig mode off'));
    router.dismissTo('/');
  }, [router, showToast, t]);

  if (authStatus === 'signedOut') {
    return <Redirect href="/login" />;
  }

  const statuses = offered.offered;
  const showMap = !mapHidden && !!activeUnitId && statuses.length <= MAX_TILES_BESIDE_MAP;
  const columns = showMap ? columnsBesideMap(statuses.length) : columnsFor(statuses.length);
  const rows: (typeof statuses)[] = [];
  for (let i = 0; i < statuses.length; i += columns) {
    rows.push(statuses.slice(i, i + columns));
  }
  const rowCount = Math.max(rows.length, 1);
  const tileWidth = gridSize.width > 0 ? (gridSize.width - TILE_GAP * (columns - 1)) / columns : 200;
  const tileHeight = gridSize.height > 0 ? (gridSize.height - 16 - TILE_GAP * (rowCount - 1)) / rowCount : 120;

  return (
    <SafeAreaView style={styles.screen} edges={SCREEN_EDGES}>
      <Stack.Screen options={{ headerShown: false }} />

      {/* Top bar: unit, current status, active call, GPS, clock */}
      <View style={styles.topBar}>
        <View style={[styles.panel, styles.unitPanel]}>
          <Text style={styles.unitName} numberOfLines={1}>
            {activeUnit?.Name ?? t('rig.no_unit', 'No unit selected')}
          </Text>
          <Text style={styles.mutedText} numberOfLines={1}>
            {activeUnit?.GroupName ?? ''}
          </Text>
        </View>

        <View style={[styles.panel, styles.statusPanel, { backgroundColor: currentColors.backgroundColor }]}>
          <Text style={[styles.currentStatusText, { color: currentColors.textColor }]} numberOfLines={1}>
            {(currentOption?.Text ?? activeUnitStatus?.State ?? t('rig.unknown_status', 'Unknown')).toUpperCase()}
          </Text>
          <Text style={[styles.sinceText, { color: currentColors.textColor }]} numberOfLines={1}>
            {statusSince ? t('rig.since', 'since {{time}} · {{elapsed}}', { time: formatClock(statusSince), elapsed: formatElapsed(statusSince, now) }) : ''}
          </Text>
        </View>

        <Pressable
          style={[styles.panel, styles.callPanel, isNewCall ? styles.callPanelNew : null]}
          onPress={handleOpenCall}
          disabled={!activeCall?.CallId}
          accessibilityRole="button"
        >
          <View style={styles.row}>
            <Siren size={22} color={isNewCall ? '#ffffff' : activeCall?.CallId ? '#f87171' : MUTED_TEXT} />
            {isNewCall ? <Text style={styles.newCallTag}>{t('rig.new_call', 'NEW CALL')}</Text> : null}
            <Text style={styles.callTitle} numberOfLines={1}>
              {activeCall?.CallId ? `${activeCall.Number ? `#${activeCall.Number} ` : ''}${activeCall.Name}` : t('rig.no_call', 'No active call')}
            </Text>
          </View>
          <Text style={styles.mutedText} numberOfLines={1}>
            {activeCall?.CallId ? activeCall.Address || activeCall.Nature : ''}
          </Text>
        </Pressable>

        <View style={[styles.panel, styles.gpsPanel]}>
          <View style={[styles.gpsDot, { backgroundColor: gpsColor }]} />
          <Text style={styles.gpsText} numberOfLines={1}>
            {gpsLabel}
          </Text>
          <Text style={styles.clockText}>{formatClock(now)}</Text>
        </View>
      </View>

      <View style={styles.middle}>
        {/* Map: rig, call and route (beside the tiles unless TILES ONLY is on) */}
        {showMap ? (
          <View style={styles.mapPanel}>
            <RigMap
              callId={activeCall?.CallId ? String(activeCall.CallId) : null}
              callLatitude={callNavigation?.latitude ?? null}
              callLongitude={callNavigation?.longitude ?? null}
              unitId={activeUnitId ? String(activeUnitId) : null}
            />
          </View>
        ) : null}

        {/* Status tiles */}
        <View style={styles.grid} onLayout={handleGridLayout}>
          {!activeUnitId || statuses.length === 0 ? (
            <View style={styles.emptyState}>
              <Text style={styles.emptyTitle}>{t('rig.pick_unit', 'Pick your unit in the full app first')}</Text>
              <Pressable style={styles.footerButton} onPress={handleOpenApp} accessibilityRole="button">
                <MapIcon size={24} color="#ffffff" />
                <Text style={styles.footerButtonText}>{t('rig.open_app', 'Full app')}</Text>
              </Pressable>
            </View>
          ) : (
            rows.map((row, rowIndex) => (
              <View key={`row-${rowIndex}`} style={styles.gridRow}>
                {row.map((status) => {
                  const isCurrent = String(status.Id) === currentStatusId;
                  const { backgroundColor, textColor } = readableColors(status.BColor, '#ffffff');
                  const fontSize = tileFontSizeFor(status.Text, tileWidth, tileHeight);

                  // A tile never changes shape when it becomes or stops being the current status: the border
                  // is always there (white only on the current one), the CURRENT line is always laid out
                  // (tile-colored on the others) and the text is upper-cased here rather than by the style.
                  // The key also changes with the current flag and text size, so the tile is rebuilt fresh
                  // instead of updated in place. Updating it in place blanked its text on the ZX70.
                  return (
                    <Pressable
                      key={`${status.Id}:${isCurrent ? 'current' : 'other'}:${Math.round(fontSize)}`}
                      testID={`rig-status-${status.Id}`}
                      style={({ pressed }) => [styles.tile, { backgroundColor, borderColor: isCurrent ? '#ffffff' : backgroundColor, opacity: pressed ? 0.75 : 1 }]}
                      onPress={() => handleStatusPress(status)}
                      accessibilityRole="button"
                      accessibilityLabel={isCurrent ? `${status.Text}, ${t('status.current')}` : status.Text}
                    >
                      <View style={styles.tileContent}>
                        <Text style={[styles.tileText, { color: textColor, fontSize, lineHeight: Math.round(fontSize * 1.15) }]} numberOfLines={2} allowFontScaling={false} textBreakStrategy="simple">
                          {(status.Text || '').toUpperCase()}
                        </Text>
                        {/* Hidden on the other tiles by matching the tile color: the ZX70 ignores a
                            transparent text color and showed CURRENT on every tile. */}
                        <Text style={[styles.currentTag, { color: isCurrent ? textColor : backgroundColor }]} allowFontScaling={false} importantForAccessibility="no">
                          {t('rig.current', 'CURRENT')}
                        </Text>
                      </View>
                    </Pressable>
                  );
                })}
                {/* Keep tiles in a short last row the same width as the rows above */}
                {Array.from({ length: columns - row.length }).map((_, i) => (
                  <View key={`spacer-${rowIndex}-${i}`} style={[styles.tile, styles.tileSpacer]} />
                ))}
              </View>
            ))
          )}
        </View>
      </View>

      {/* Footer: navigate to the active call, all statuses, exit (the only way off the board) */}
      <View style={styles.footer}>
        {callNavigation ? (
          <Pressable style={[styles.footerButton, styles.navigateButton]} onPress={handleNavigate} accessibilityRole="button" testID="rig-navigate">
            <Navigation size={26} color="#ffffff" />
            <Text style={styles.footerButtonText}>{t('rig.navigate', 'NAVIGATE')}</Text>
          </Pressable>
        ) : null}

        {offered.isRestricted || showAllStatuses ? (
          <Pressable style={styles.footerButton} onPress={() => setShowAllStatuses((value) => !value)} accessibilityRole="button" testID="rig-toggle-all">
            <ListChecks size={24} color="#ffffff" />
            <Text style={styles.footerButtonText}>{showAllStatuses ? t('status.show_next_statuses') : t('status.show_all_statuses', { count: offered.hiddenCount })}</Text>
          </Pressable>
        ) : null}

        {activeUnitId ? (
          <Pressable style={styles.footerButton} onPress={handleToggleMap} accessibilityRole="button" testID="rig-toggle-map">
            {mapHidden ? <MapIcon size={24} color="#ffffff" /> : <LayoutGrid size={24} color="#ffffff" />}
            <Text style={styles.footerButtonText}>{mapHidden ? t('rig.show_map', 'MAP') : t('rig.hide_map', 'TILES ONLY')}</Text>
          </Pressable>
        ) : null}

        <View style={styles.footerSpacer} />

        <HoldToConfirmButton
          testID="rig-exit"
          onConfirm={handleExitRigMode}
          onTap={() => showToast('info', t('rig.exit_hint', 'Hold to turn rig mode off'))}
          backgroundColor="#334155"
          foregroundColor="#ffffff"
          style={styles.exitButton}
          contentStyle={styles.exitContent}
          accessibilityLabel={t('rig.exit', 'Exit rig mode')}
        >
          <View style={styles.row}>
            <LogOut size={20} color="#ffffff" />
            <Text style={styles.footerButtonText}>{t('rig.exit', 'Exit rig mode')}</Text>
          </View>
        </HoldToConfirmButton>
      </View>
      <RigStatusConfirm status={confirmStatus} onClose={() => setConfirmStatus(null)} />
    </SafeAreaView>
  );
};

// The app hides Android's system button bar, but Android 7 (the ZX70) still reports its height as a
// bottom inset, which left an empty strip under the footer. Like the app's own landscape tab bar, the
// board ignores the bottom inset on Android.
const SCREEN_EDGES: Edge[] = Platform.OS === 'android' ? ['top', 'left', 'right'] : ['top', 'bottom', 'left', 'right'];

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: BOARD_BACKGROUND,
    paddingHorizontal: 8,
  },
  topBar: {
    flexDirection: 'row',
    height: 84,
    paddingTop: 8,
    gap: 8,
  },
  panel: {
    borderRadius: 12,
    backgroundColor: PANEL_BACKGROUND,
    borderWidth: 1,
    borderColor: PANEL_BORDER,
    paddingHorizontal: 14,
    justifyContent: 'center',
  },
  unitPanel: { flex: 2 },
  statusPanel: { flex: 2.4, borderWidth: 0 },
  callPanel: { flex: 3 },
  callPanelNew: { backgroundColor: '#b91c1c', borderColor: '#fecaca' },
  newCallTag: { color: '#ffffff', fontSize: 15, fontWeight: 'bold', letterSpacing: 1, paddingHorizontal: 8, paddingVertical: 2, borderRadius: 6, backgroundColor: '#7f1d1d' },
  gpsPanel: { flex: 1.6, flexDirection: 'row', alignItems: 'center', gap: 8 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  unitName: { color: '#ffffff', fontSize: 24, fontWeight: '800' },
  mutedText: { color: MUTED_TEXT, fontSize: 15 },
  currentStatusText: { fontSize: 24, fontWeight: '900' },
  sinceText: { fontSize: 15, fontWeight: '600', opacity: 0.9 },
  callTitle: { color: '#ffffff', fontSize: 18, fontWeight: '700', flexShrink: 1 },
  gpsDot: { width: 16, height: 16, borderRadius: 8 },
  gpsText: { color: '#ffffff', fontSize: 15, fontWeight: '700', flexShrink: 1 },
  clockText: { color: '#ffffff', fontSize: 22, fontWeight: '800', marginLeft: 'auto' },
  middle: { flex: 1, flexDirection: 'row', gap: 10 },
  mapPanel: { flex: 1.7, marginVertical: 8, borderWidth: 1, borderColor: PANEL_BORDER },
  grid: { flex: 1, paddingVertical: 8, gap: 10 },
  gridRow: { flex: 1, flexDirection: 'row', gap: 10 },
  tile: {
    flex: 1,
    borderRadius: 16,
    borderWidth: 6,
    justifyContent: 'center',
    alignItems: 'center',
    minHeight: 90,
  },
  tileSpacer: { backgroundColor: 'transparent', borderWidth: 0 },
  tileContent: { alignItems: 'center', justifyContent: 'center', paddingHorizontal: 10 },
  tileText: { fontWeight: 'bold', textAlign: 'center', paddingHorizontal: 4 },
  currentTag: { marginTop: 6, fontSize: 14, fontWeight: '800', letterSpacing: 2, opacity: 0.9 },
  footer: { flexDirection: 'row', alignItems: 'center', height: 64, paddingBottom: 8, gap: 10 },
  footerSpacer: { flex: 1 },
  footerButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    height: 54,
    paddingHorizontal: 22,
    borderRadius: 12,
    backgroundColor: '#1e3a8a',
  },
  footerButtonText: { color: '#ffffff', fontSize: 18, fontWeight: '700' },
  navigateButton: { backgroundColor: '#15803d', paddingHorizontal: 30 },
  exitButton: { height: 54, borderRadius: 12 },
  exitContent: { height: 54, paddingHorizontal: 22, alignItems: 'center', justifyContent: 'center' },
  emptyState: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 20 },
  emptyTitle: { color: '#ffffff', fontSize: 26, fontWeight: '700', textAlign: 'center' },
});

export default RigScreen;
