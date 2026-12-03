/**
 * Rig mode confirm screen (ZX70 build).
 *
 * Replaces the status sheet's small buttons on the rig board with a full-screen confirm: the status in
 * big letters, big destination tiles when the status takes a call or station, and big SEND / CANCEL
 * buttons. Sending hands the choice to the app's status sheet as a confirmed (held) status, so the save
 * itself — destination, roles, GPS, offline queueing — is exactly the regular status flow.
 */
import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { HoldToConfirmButton } from '@/components/status/hold-to-confirm-button';
import { readableColors } from '@/lib/utils';
import { type CallResultData } from '@/models/v4/calls/callResultData';
import { statusDetailAllowsCalls, statusDetailAllowsStations } from '@/models/v4/customStatuses/customStateDetailTypes';
import { type GroupResultData } from '@/models/v4/groups/groupsResultData';
import { type StatusesResultData } from '@/models/v4/statuses/statusesResultData';
import { useCoreStore } from '@/stores/app/core-store';
import { useStatusBottomSheetStore } from '@/stores/status/store';

type Destination = { type: 'call'; call: CallResultData } | { type: 'station'; station: GroupResultData } | null;

interface RigStatusConfirmProps {
  status: StatusesResultData | null;
  onClose: () => void;
}

const toNumber = (value: unknown): number => {
  const parsed = typeof value === 'number' ? value : parseInt(String(value ?? ''), 10);
  return Number.isFinite(parsed) ? parsed : 0;
};

export const RigStatusConfirm: React.FC<RigStatusConfirmProps> = ({ status, onClose }) => {
  const { t } = useTranslation();
  const activeUnitId = useCoreStore((state) => state.activeUnitId);
  const activeCall = useCoreStore((state) => state.activeCall);
  const isHoldMode = useCoreStore((state) => state.config?.StatusHoldToConfirm === true);
  const availableCalls = useStatusBottomSheetStore((state) => state.availableCalls);
  const availableStations = useStatusBottomSheetStore((state) => state.availableStations);
  const isLoading = useStatusBottomSheetStore((state) => state.isLoading);
  const fetchDestinationData = useStatusBottomSheetStore((state) => state.fetchDestinationData);
  const setIsOpen = useStatusBottomSheetStore((state) => state.setIsOpen);
  const setSelectedCall = useStatusBottomSheetStore((state) => state.setSelectedCall);
  const setSelectedStation = useStatusBottomSheetStore((state) => state.setSelectedStation);
  const setSelectedPoi = useStatusBottomSheetStore((state) => state.setSelectedPoi);
  const setSelectedDestinationType = useStatusBottomSheetStore((state) => state.setSelectedDestinationType);

  const detail = toNumber(status?.Detail);
  const allowsCalls = statusDetailAllowsCalls(detail);
  const allowsStations = statusDetailAllowsStations(detail);
  const needsDestination = detail !== 0;
  const noteRequired = toNumber(status?.Note) === 2;

  const [destination, setDestination] = useState<Destination>(null);

  // Load the calls and stations this status can respond to.
  useEffect(() => {
    if (status && needsDestination && activeUnitId) {
      void fetchDestinationData(activeUnitId);
    }
  }, [activeUnitId, fetchDestinationData, needsDestination, status]);

  // Start on the active call when the status responds to calls; the crew can change it.
  useEffect(() => {
    if (!status) {
      setDestination(null);
      return;
    }
    if (!allowsCalls || !activeCall?.CallId) {
      setDestination(null);
      return;
    }
    const match = availableCalls.find((call) => call.CallId === activeCall.CallId) ?? activeCall;
    setDestination({ type: 'call', call: match });
  }, [activeCall, allowsCalls, availableCalls, status]);

  const calls = useMemo(() => (allowsCalls ? availableCalls : []), [allowsCalls, availableCalls]);
  const stations = useMemo(() => (allowsStations ? availableStations : []), [allowsStations, availableStations]);

  if (!status) {
    return null;
  }

  const { backgroundColor, textColor } = readableColors(status.BColor, '#22c55e');
  const canSend = !needsDestination || destination !== null;

  const handleSend = () => {
    // Hand the choice to the status sheet as a confirmed status; it saves straight away unless a
    // required note still needs typing.
    if (destination?.type === 'call') {
      setSelectedStation(null);
      setSelectedPoi(null);
      setSelectedCall(destination.call);
      setSelectedDestinationType('call');
    } else if (destination?.type === 'station') {
      setSelectedCall(null);
      setSelectedPoi(null);
      setSelectedStation(destination.station);
      setSelectedDestinationType('station');
    } else {
      setSelectedCall(null);
      setSelectedStation(null);
      setSelectedPoi(null);
      setSelectedDestinationType('none');
    }
    setIsOpen(true, status, { holdConfirmed: true });
    onClose();
  };

  const handleMoreOptions = () => {
    setIsOpen(true, status);
    onClose();
  };

  const sendLabel = noteRequired ? t('rig.next_note', 'NEXT: ADD NOTE') : t('rig.send', 'SEND');

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose} supportedOrientations={['landscape', 'portrait']}>
      <View style={styles.backdrop}>
        <View style={[styles.banner, { backgroundColor }]}>
          <Text style={[styles.bannerText, { color: textColor }]} numberOfLines={1}>
            {status.Text}
          </Text>
        </View>

        {needsDestination ? (
          <View style={styles.destinations}>
            <Text style={styles.sectionTitle}>{t('rig.pick_destination', 'Responding to')}</Text>
            {isLoading && calls.length === 0 && stations.length === 0 ? (
              <Text style={styles.hint}>{t('rig.loading', 'Loading…')}</Text>
            ) : calls.length === 0 && stations.length === 0 ? (
              <Text style={styles.hint}>{t('rig.no_destinations', 'No calls or stations to pick. Use More options.')}</Text>
            ) : (
              <ScrollView contentContainerStyle={styles.destinationGrid}>
                {calls.map((call) => {
                  const selected = destination?.type === 'call' && destination.call.CallId === call.CallId;
                  return (
                    <Pressable key={`call-${call.CallId}`} style={[styles.destinationTile, selected ? styles.destinationSelected : null]} onPress={() => setDestination({ type: 'call', call })} accessibilityRole="button">
                      <Text style={styles.destinationTitle} numberOfLines={1}>
                        {`${call.Number ? `#${call.Number} ` : ''}${call.Name}`}
                      </Text>
                      <Text style={styles.destinationSub} numberOfLines={1}>
                        {call.Address || call.Nature || ''}
                      </Text>
                    </Pressable>
                  );
                })}
                {stations.map((station) => {
                  const selected = destination?.type === 'station' && destination.station.GroupId === station.GroupId;
                  return (
                    <Pressable key={`station-${station.GroupId}`} style={[styles.destinationTile, selected ? styles.destinationSelected : null]} onPress={() => setDestination({ type: 'station', station })} accessibilityRole="button">
                      <Text style={styles.destinationTitle} numberOfLines={1}>
                        {station.Name}
                      </Text>
                      <Text style={styles.destinationSub} numberOfLines={1}>
                        {station.Address || t('rig.station', 'Station')}
                      </Text>
                    </Pressable>
                  );
                })}
              </ScrollView>
            )}
          </View>
        ) : (
          <View style={styles.destinations}>
            <Text style={styles.confirmQuestion}>{t('rig.confirm_question', 'Set this status?')}</Text>
          </View>
        )}

        <View style={styles.actions}>
          <Pressable style={[styles.actionButton, styles.cancelButton]} onPress={onClose} accessibilityRole="button" testID="rig-confirm-cancel">
            <Text style={styles.actionText}>{t('rig.cancel', 'CANCEL')}</Text>
          </Pressable>

          {needsDestination ? (
            <Pressable style={[styles.actionButton, styles.moreButton]} onPress={handleMoreOptions} accessibilityRole="button" testID="rig-confirm-more">
              <Text style={styles.moreText}>{t('rig.more_options', 'More options')}</Text>
            </Pressable>
          ) : null}

          {isHoldMode ? (
            <HoldToConfirmButton
              testID="rig-confirm-send-hold"
              onConfirm={handleSend}
              disabled={!canSend}
              backgroundColor={canSend ? backgroundColor : '#475569'}
              foregroundColor={canSend ? textColor : '#cbd5e1'}
              style={[styles.actionButton, styles.sendButton]}
              contentStyle={styles.sendContent}
              accessibilityLabel={sendLabel}
            >
              <Text style={[styles.actionText, { color: canSend ? textColor : '#cbd5e1' }]}>{sendLabel}</Text>
            </HoldToConfirmButton>
          ) : (
            <Pressable
              style={[styles.actionButton, styles.sendButton, { backgroundColor: canSend ? backgroundColor : '#475569' }]}
              onPress={handleSend}
              disabled={!canSend}
              accessibilityRole="button"
              testID="rig-confirm-send"
            >
              <Text style={[styles.actionText, { color: canSend ? textColor : '#cbd5e1' }]}>{sendLabel}</Text>
            </Pressable>
          )}
        </View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: '#0b1220', padding: 12, gap: 12 },
  banner: { height: 110, borderRadius: 18, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16 },
  bannerText: { fontSize: 52, fontWeight: '900', textTransform: 'uppercase' },
  destinations: { flex: 1, justifyContent: 'center' },
  sectionTitle: { color: '#9fb0c8', fontSize: 20, fontWeight: '700', marginBottom: 8 },
  hint: { color: '#ffffff', fontSize: 22, textAlign: 'center' },
  confirmQuestion: { color: '#ffffff', fontSize: 34, fontWeight: '700', textAlign: 'center' },
  destinationGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  destinationTile: {
    width: '49%',
    minHeight: 84,
    borderRadius: 14,
    backgroundColor: '#162033',
    borderWidth: 3,
    borderColor: '#24324d',
    paddingHorizontal: 16,
    paddingVertical: 10,
    justifyContent: 'center',
  },
  destinationSelected: { borderColor: '#ffffff', backgroundColor: '#1e3a8a' },
  destinationTitle: { color: '#ffffff', fontSize: 22, fontWeight: '800' },
  destinationSub: { color: '#9fb0c8', fontSize: 16 },
  actions: { flexDirection: 'row', height: 120, gap: 12 },
  actionButton: { borderRadius: 18, alignItems: 'center', justifyContent: 'center' },
  cancelButton: { flex: 1, backgroundColor: '#334155' },
  moreButton: { flex: 0.8, backgroundColor: '#1e293b', borderWidth: 2, borderColor: '#334155' },
  sendButton: { flex: 2 },
  sendContent: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  actionText: { color: '#ffffff', fontSize: 36, fontWeight: '900' },
  moreText: { color: '#ffffff', fontSize: 20, fontWeight: '700' },
});
