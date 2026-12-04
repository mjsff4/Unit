/**
 * ZX70 build: keeps the rig's call in step with dispatch, by itself, while rig mode is on.
 *
 * Our build gets no push notifications (Resgrid only pushes to its own app), and nothing in the app
 * made a dispatched call the active call. This runs app-wide (from the app layout) while rig mode is
 * on, so it keeps working when the rig board is not on screen and, with rig standby keeping the app
 * and its call connection alive, in the background. The active call list is refreshed whenever the
 * live connection reports a call change; as a safety net it is also checked every 30 s while the
 * live connection is down and every 5 minutes while it is up (each check costs cellular data).
 *
 * Each call not looked at yet is checked: if this unit is on its dispatch list, it becomes the active
 * call, the unit is set to the department's "Dispatched" status (only if the department has one;
 * Resgrid has no built-in Dispatched status and its server doesn't change a unit's status on
 * dispatch), the dispatch alert sounds (tone, vibration, screen on, app opened) and the rig board
 * comes up flagged NEW CALL.
 *
 * Calls already open when this starts only fill an empty active call: no status change, no alert.
 * A call that shows up after that takes over even if another call is active.
 *
 * Clearing a call that dispatch closed is separate: see use-active-call-closed-watch.
 */
import { router, useNavigationContainerRef, usePathname } from 'expo-router';
import { useEffect, useRef } from 'react';
import { create } from 'zustand';

import { getCallExtraData } from '@/api/calls/calls';
import { isFieldRedacted, ProtectedFieldIds } from '@/lib/data-protection/redacted';
import { logger } from '@/lib/logging';
import { findDispatchedStatus, isUnitDispatched, newestFirst } from '@/lib/rig-dispatch';
import { DestinationEntityTypes } from '@/models/v4/destinations/destinationEntityTypes';
import { SaveUnitStatusInput, SaveUnitStatusRoleInput } from '@/models/v4/unitStatus/saveUnitStatusInput';
import { alertRigDispatch } from '@/services/rig-standby.service';
import { useCoreStore } from '@/stores/app/core-store';
import { useLocationStore } from '@/stores/app/location-store';
import { useCallsStore } from '@/stores/calls/store';
import { useRolesStore } from '@/stores/roles/store';
import { useSignalRStore } from '@/stores/signalr/signalr-store';
import { useStatusesStore } from '@/stores/status/store';

const CHECK_WHILE_LIVE_MS = 5 * 60 * 1000;
const CHECK_WHILE_DOWN_MS = 30 * 1000;

export interface RigDispatch {
  callId: string;
  at: number;
}

interface RigDispatchState {
  latest: RigDispatch | null;
}

/** The latest dispatch of this unit picked up by the watcher; the rig board flags it NEW CALL. */
export const useRigDispatchStore = create<RigDispatchState>(() => ({ latest: null }));

/** Sets the unit to the department's Dispatched status for this call, if the department has one. */
const setDispatchedStatus = async (callId: string): Promise<void> => {
  const core = useCoreStore.getState();
  const unit = core.activeUnit;
  const status = findDispatchedStatus(core.activeStatuses?.Statuses);
  if (!unit?.UnitId || !status) {
    logger.info({ message: 'Rig dispatch: no "Dispatched" unit status in this department; status left as is' });
    return;
  }
  const current = core.activeUnitStatus;
  if (current && String(current.StateId ?? '') === String(status.Id) && String(current.DestinationId ?? '') === callId) return;

  const input = new SaveUnitStatusInput();
  input.Id = String(unit.UnitId);
  input.Type = String(status.Id);
  input.Note = '';
  input.RespondingTo = callId;
  input.RespondingToType = DestinationEntityTypes.Call;
  const location = useLocationStore.getState();
  if (location.latitude !== null && location.longitude !== null) {
    input.Latitude = String(location.latitude);
    input.Longitude = String(location.longitude);
    input.Accuracy = location.accuracy?.toString() || '0';
    input.Altitude = location.altitude?.toString() || '0';
    input.AltitudeAccuracy = '';
    input.Speed = location.speed?.toString() || '0';
    input.Heading = location.heading?.toString() || '0';
    if (location.timestamp) {
      const at = new Date(location.timestamp);
      input.Timestamp = at.toISOString();
      input.TimestampUtc = at.toUTCString().replace('UTC', 'GMT');
    }
  }
  input.Roles = useRolesStore.getState().unitRoleAssignments.map((assignment) => {
    const role = new SaveUnitStatusRoleInput();
    role.RoleId = assignment.UnitRoleId;
    role.UserId = assignment.UserId;
    return role;
  });
  const outcome = await useStatusesStore.getState().saveUnitStatus(input);
  logger.info({ message: 'Rig dispatch: set the unit to Dispatched for the new call', context: { callId, outcome } });
};

/** Watches for dispatches of this unit; pass null (rig mode off, signed out, no unit) to stop. */
export const useRigDispatchWatch = (unitId: string | null): void => {
  const calls = useCallsStore((state) => state.calls);
  const fetchCalls = useCallsStore((state) => state.fetchCalls);
  const pathname = usePathname();
  const pathnameRef = useRef(pathname);
  const navigationRef = useNavigationContainerRef();
  const navigationRefRef = useRef(navigationRef);
  const checked = useRef<Set<string>>(new Set());
  const primed = useRef(false);
  const running = useRef(false);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    pathnameRef.current = pathname;
    navigationRefRef.current = navigationRef;
  }, [pathname, navigationRef]);

  // Bring up the rig board: back to the one already open under other screens, or a new one. Pushing
  // a second board would stack a second map (see the rig board's OPEN APP note).
  const openRigBoard = useRef(() => {
    if (pathnameRef.current === '/rig') return;
    try {
      const routes = navigationRefRef.current?.getRootState?.()?.routes ?? [];
      if (routes.some((route) => route.name === 'rig')) {
        router.dismissTo('/rig');
      } else {
        router.push('/rig');
      }
    } catch (error) {
      logger.warn({ message: 'Rig dispatch: could not open the rig board', context: { error } });
    }
  }).current;

  // A different unit (or rig mode turned back on) starts over.
  useEffect(() => {
    checked.current = new Set();
    primed.current = false;
    useRigDispatchStore.setState({ latest: null });
  }, [unitId]);

  // Safety-net checks of the call list, even if the live connection misses something.
  useEffect(() => {
    if (!unitId) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let stopped = false;
    const check = () => {
      fetchCalls(true).catch((error: unknown) => logger.warn({ message: 'Rig dispatch: could not refresh calls', context: { error } }));
      if (stopped) return;
      timer = setTimeout(check, useSignalRStore.getState().isUpdateHubConnected ? CHECK_WHILE_LIVE_MS : CHECK_WHILE_DOWN_MS);
    };
    check();
    // When the live connection drops, go back to frequent checks right away.
    const unsubscribe = useSignalRStore.subscribe((state, previous) => {
      if (previous.isUpdateHubConnected && !state.isUpdateHubConnected && !stopped) {
        if (timer) clearTimeout(timer);
        timer = setTimeout(check, CHECK_WHILE_DOWN_MS);
      }
    });
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      unsubscribe();
    };
  }, [unitId, fetchCalls]);

  // Check calls not looked at yet for this unit on their dispatch list.
  useEffect(() => {
    if (!unitId || running.current) return;
    const fresh = newestFirst(calls.filter((call) => call?.CallId && !checked.current.has(String(call.CallId))));
    if (fresh.length === 0) {
      if (calls.length > 0) primed.current = true;
      return;
    }
    const firstPass = !primed.current;
    running.current = true;
    (async () => {
      let picked = false;
      for (const call of fresh) {
        const callId = String(call.CallId);
        checked.current.add(callId);
        if (picked) continue;
        try {
          const extra = await getCallExtraData(callId);
          if (!mounted.current) return;
          if (!isUnitDispatched(extra?.Data?.Dispatches, unitId)) continue;
          const core = useCoreStore.getState();
          if (String(core.activeCallId ?? '') === callId) {
            picked = true;
            continue;
          }
          // At start-up, only fill an empty active call; afterwards a new dispatch takes over.
          if (firstPass && core.activeCallId) continue;
          await core.setActiveCall(callId);
          picked = true;
          logger.info({ message: 'Rig dispatch: unit dispatched to a call; made it the active call', context: { callId, firstPass } });
          if (firstPass) continue;

          useRigDispatchStore.setState({ latest: { callId, at: Date.now() } });
          const address = call.Address && !isFieldRedacted(call.RedactedFields, ProtectedFieldIds.callAddress, call.Address) ? call.Address : '';
          void alertRigDispatch({ unitName: useCoreStore.getState().activeUnit?.Name, callName: call.Name, address });
          openRigBoard();
          try {
            await setDispatchedStatus(callId);
          } catch (error) {
            logger.warn({ message: 'Rig dispatch: could not set the Dispatched status', context: { callId, error } });
          }
        } catch (error) {
          // Try this call again on the next refresh.
          checked.current.delete(callId);
          logger.warn({ message: 'Rig dispatch: could not check a call for this unit', context: { callId, error } });
        }
      }
      primed.current = true;
    })().finally(() => {
      running.current = false;
    });
  }, [calls, unitId]);
};
