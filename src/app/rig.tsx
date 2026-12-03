/**
 * Rig mode status board (ZX70 build).
 *
 * A full-screen, glove-friendly board for a vehicle-mounted tablet: every status the unit can set as
 * a big colored tile, with the unit, its current status and time in it, the active call, and GPS
 * health across the top. Tapping a tile runs the normal status flow (the app's status sheet handles
 * destinations, notes, offline queueing and saving), so dispatch sees exactly what the regular
 * buttons send. The screen stays awake while the board is up.
 */
import { useKeepAwake } from 'expo-keep-awake';
import { Redirect, Stack, useRouter } from 'expo-router';
import { ListChecks, LogOut, Map as MapIcon, Siren } from 'lucide-react-native';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { HoldToConfirmButton } from '@/components/status/hold-to-confirm-button';
import { useAuthStore } from '@/lib/auth';
import { getOfferedStatuses, resolveCurrentStatusId } from '@/lib/status-flow';
import { setRigModeEnabled } from '@/lib/storage/rig-mode';
import { readableColors } from '@/lib/utils';
import { useCoreStore } from '@/stores/app/core-store';
import { useLocationStore } from '@/stores/app/location-store';
import { useStatusBottomSheetStore } from '@/stores/status/store';
import { useToastStore } from '@/stores/toast/store';

const BOARD_BACKGROUND = '#0b1220';
const PANEL_BACKGROUND = '#162033';
const PANEL_BORDER = '#24324d';
const MUTED_TEXT = '#9fb0c8';
const TICK_MS = 5000;

type GpsHealth = 'good' | 'stale' | 'none';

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
  const isHoldMode = useCoreStore((state) => state.config?.StatusHoldToConfirm === true);
  const setStatusSheetOpen = useStatusBottomSheetStore((state) => state.setIsOpen);
  const showToast = useToastStore((state) => state.showToast);
  const gpsAccuracy = useLocationStore((state) => state.accuracy);
  const gpsTimestamp = useLocationStore((state) => state.timestamp);

  const [now, setNow] = useState(() => Date.now());
  const [showAllStatuses, setShowAllStatuses] = useState(false);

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

  const handleStatusPress = useCallback(
    (status: (typeof offered.offered)[number], holdConfirmed: boolean) => {
      setStatusSheetOpen(true, status, holdConfirmed ? { holdConfirmed: true } : undefined);
    },
    [setStatusSheetOpen]
  );

  const handleOpenApp = useCallback(() => {
    router.push('/');
  }, [router]);

  const handleOpenCall = useCallback(() => {
    if (activeCall?.CallId) {
      router.push(`/call/${activeCall.CallId}`);
    }
  }, [activeCall?.CallId, router]);

  const handleExitRigMode = useCallback(() => {
    setRigModeEnabled(false);
    showToast('info', t('rig.exited', 'Rig mode off'));
    router.replace('/');
  }, [router, showToast, t]);

  if (authStatus === 'signedOut') {
    return <Redirect href="/login" />;
  }

  const statuses = offered.offered;
  const columns = columnsFor(statuses.length);
  const rows: (typeof statuses)[] = [];
  for (let i = 0; i < statuses.length; i += columns) {
    rows.push(statuses.slice(i, i + columns));
  }
  const tileFontSize = statuses.length <= 8 ? 30 : 24;

  return (
    <SafeAreaView style={styles.screen} edges={['top', 'bottom', 'left', 'right']}>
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
            {currentOption?.Text ?? activeUnitStatus?.State ?? t('rig.unknown_status', 'Unknown')}
          </Text>
          <Text style={[styles.sinceText, { color: currentColors.textColor }]} numberOfLines={1}>
            {statusSince ? t('rig.since', 'since {{time}} · {{elapsed}}', { time: formatClock(statusSince), elapsed: formatElapsed(statusSince, now) }) : ''}
          </Text>
        </View>

        <Pressable style={[styles.panel, styles.callPanel]} onPress={handleOpenCall} disabled={!activeCall?.CallId} accessibilityRole="button">
          <View style={styles.row}>
            <Siren size={22} color={activeCall?.CallId ? '#f87171' : MUTED_TEXT} />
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

      {/* Status tiles */}
      <View style={styles.grid}>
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
                const label = (
                  <View style={styles.tileContent}>
                    <Text style={[styles.tileText, { color: textColor, fontSize: tileFontSize }]} numberOfLines={2} adjustsFontSizeToFit>
                      {status.Text}
                    </Text>
                    {isCurrent ? <Text style={[styles.currentTag, { color: textColor }]}>{t('rig.current', 'CURRENT')}</Text> : null}
                  </View>
                );
                const tileStyle = [styles.tile, isCurrent ? styles.tileCurrent : null];

                return isHoldMode ? (
                  <HoldToConfirmButton
                    key={status.Id}
                    testID={`rig-status-hold-${status.Id}`}
                    onConfirm={() => handleStatusPress(status, true)}
                    onTap={() => showToast('info', t('status.hold_to_set_hint'))}
                    backgroundColor={backgroundColor}
                    foregroundColor={textColor}
                    style={tileStyle}
                    contentStyle={styles.holdContent}
                    accessibilityLabel={status.Text}
                  >
                    {label}
                  </HoldToConfirmButton>
                ) : (
                  <Pressable
                    key={status.Id}
                    testID={`rig-status-${status.Id}`}
                    style={({ pressed }) => [...tileStyle, { backgroundColor, opacity: pressed ? 0.75 : 1 }]}
                    onPress={() => handleStatusPress(status, false)}
                    android_ripple={{ color: 'rgba(255,255,255,0.25)' }}
                    accessibilityRole="button"
                    accessibilityLabel={isCurrent ? `${status.Text}, ${t('status.current')}` : status.Text}
                  >
                    {label}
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

      {/* Footer: full app, all statuses, exit */}
      <View style={styles.footer}>
        <Pressable style={styles.footerButton} onPress={handleOpenApp} accessibilityRole="button" testID="rig-open-app">
          <MapIcon size={24} color="#ffffff" />
          <Text style={styles.footerButtonText}>{t('rig.open_app', 'Full app')}</Text>
        </Pressable>

        {offered.isRestricted || showAllStatuses ? (
          <Pressable style={styles.footerButton} onPress={() => setShowAllStatuses((value) => !value)} accessibilityRole="button" testID="rig-toggle-all">
            <ListChecks size={24} color="#ffffff" />
            <Text style={styles.footerButtonText}>{showAllStatuses ? t('status.show_next_statuses') : t('status.show_all_statuses', { count: offered.hiddenCount })}</Text>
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
    </SafeAreaView>
  );
};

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
  gpsPanel: { flex: 1.6, flexDirection: 'row', alignItems: 'center', gap: 8 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  unitName: { color: '#ffffff', fontSize: 24, fontWeight: '800' },
  mutedText: { color: MUTED_TEXT, fontSize: 15 },
  currentStatusText: { fontSize: 24, fontWeight: '900', textTransform: 'uppercase' },
  sinceText: { fontSize: 15, fontWeight: '600', opacity: 0.9 },
  callTitle: { color: '#ffffff', fontSize: 18, fontWeight: '700', flexShrink: 1 },
  gpsDot: { width: 16, height: 16, borderRadius: 8 },
  gpsText: { color: '#ffffff', fontSize: 15, fontWeight: '700', flexShrink: 1 },
  clockText: { color: '#ffffff', fontSize: 22, fontWeight: '800', marginLeft: 'auto' },
  grid: { flex: 1, paddingVertical: 8, gap: 10 },
  gridRow: { flex: 1, flexDirection: 'row', gap: 10 },
  tile: {
    flex: 1,
    borderRadius: 16,
    overflow: 'hidden',
    justifyContent: 'center',
    alignItems: 'center',
    minHeight: 90,
  },
  tileCurrent: { borderWidth: 6, borderColor: '#ffffff' },
  tileSpacer: { backgroundColor: 'transparent' },
  tileContent: { alignItems: 'center', justifyContent: 'center', paddingHorizontal: 10 },
  tileText: { fontWeight: '900', textAlign: 'center', textTransform: 'uppercase' },
  currentTag: { marginTop: 6, fontSize: 14, fontWeight: '800', letterSpacing: 2, opacity: 0.9 },
  holdContent: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 10 },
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
  exitButton: { height: 54, borderRadius: 12 },
  exitContent: { height: 54, paddingHorizontal: 22, alignItems: 'center', justifyContent: 'center' },
  emptyState: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: 20 },
  emptyTitle: { color: '#ffffff', fontSize: 26, fontWeight: '700', textAlign: 'center' },
});

export default RigScreen;
