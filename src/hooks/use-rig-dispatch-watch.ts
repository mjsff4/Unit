/**
 * ZX70 build: keeps the rig board's call in step with dispatch, by itself.
 *
 * Our build gets no push notifications (Resgrid only pushes to its own app), and nothing in the app
 * made a dispatched call the active call or cleared a closed one. The board now keeps the active call
 * list fresh (every 30 s, plus whenever the live SignalR connection reports a call change) and:
 *
 * - checks each call it hasn't looked at yet: if this unit is on the call's dispatch list, that call
 *   becomes the active call, is flagged as new, and the unit is set to the department's "Dispatched"
 *   status (only if the department has one; Resgrid has no built-in Dispatched status and its server
 *   doesn't change a unit's status when it is dispatched);
 *
 * Clearing a call that dispatch closed is app-wide: see use-active-call-closed-watch.
 *
 * Calls already open when the board starts only fill an empty active call and change no status; a
 * call that shows up after that takes over even if another call is active.
 */
import { useEffect, useRef, useState } from 'react';

import { getCallExtraData } from '@/api/calls/calls';
import { logger } from '@/lib/logging';
import { findDispatchedStatus, isUnitDispatched, newestFirst } from '@/lib/rig-dispatch';
import { DestinationEntityTypes } from '@/models/v4/destinations/destinationEntityTypes';
import { SaveUnitStatusInput, SaveUnitStatusRoleInput } from '@/models/v4/unitStatus/saveUnitStatusInput';
import { useCoreStore } from '@/stores/app/core-store';
import { useLocationStore } from '@/stores/app/location-store';
import { useCallsStore } from '@/stores/calls/store';
import { useRolesStore } from '@/stores/roles/store';
import { useStatusesStore } from '@/stores/status/store';

const POLL_MS = 30 * 1000;

export interface RigDispatch {
  callId: string;
  at: number;
}

/** Sets the unit to the department's Dispatched status for this call, if the department has one. */
const setDispatchedStatus = async (callId: string): Promise<void> => {
  const core = useCoreStore.getState();
  const unit = core.activeUnit;
  const status = findDispatchedStatus(core.activeStatuses?.Statuses);
  if (!unit?.UnitId || !status) {
    logger.info({ message: 'Rig board: no "Dispatched" unit status in this department; status left as is' });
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
  logger.info({ message: 'Rig board: set the unit to Dispatched for the new call', context: { callId, outcome } });
};

export const useRigDispatchWatch = (unitId: string | null): RigDispatch | null => {
  const calls = useCallsStore((state) => state.calls);
  const fetchCalls = useCallsStore((state) => state.fetchCalls);
  const [latest, setLatest] = useState<RigDispatch | null>(null);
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

  // A different unit starts over.
  useEffect(() => {
    checked.current = new Set();
    primed.current = false;
    setLatest(null);
  }, [unitId]);

  // Keep the call list fresh while the board is up, even if the live connection is down.
  useEffect(() => {
    if (!unitId) return;
    const refresh = () => {
      fetchCalls(true).catch((error: unknown) => logger.warn({ message: 'Rig board: could not refresh calls', context: { error } }));
    };
    refresh();
    const timer = setInterval(refresh, POLL_MS);
    return () => clearInterval(timer);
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
          if (mounted.current) setLatest({ callId, at: Date.now() });
          logger.info({ message: 'Rig board: unit dispatched to a call; made it the active call', context: { callId } });
          if (!firstPass) {
            try {
              await setDispatchedStatus(callId);
            } catch (error) {
              logger.warn({ message: 'Rig board: could not set the Dispatched status', context: { callId, error } });
            }
          }
        } catch (error) {
          // Try this call again on the next refresh.
          checked.current.delete(callId);
          logger.warn({ message: 'Rig board: could not check a call for this unit', context: { callId, error } });
        }
      }
      primed.current = true;
    })().finally(() => {
      running.current = false;
    });
  }, [calls, unitId]);

  return latest;
};
