/**
 * ZX70 build: clears the active call once dispatch closes it.
 *
 * Nothing in the app dropped the active call when dispatch closed it, so a cleared call stayed on the
 * rig board and in the app until someone deselected it by hand. Whenever the active call list changes
 * (SignalR's callClosed / callsUpdated refresh it, and the rig board polls it) and the active call is
 * no longer on it, the call itself is asked for its state; only a call the server reports closed (or
 * no longer finds) is cleared. A list that failed to load, or a call the server can't be reached for,
 * never clears a live call. The call is asked at most every 30 s. After clearing it, the unit's own status is
 * re-read, since Dispatch usually returns the unit to Available when it closes the call.
 */
import { useEffect, useRef } from 'react';

import { getCall } from '@/api/calls/calls';
import { logger } from '@/lib/logging';
import { isCallOpen } from '@/lib/rig-dispatch';
import { useCoreStore } from '@/stores/app/core-store';
import { useCallsStore } from '@/stores/calls/store';

const CHECK_MS = 30 * 1000;
const STATUS_REFRESH_DELAY_MS = 3000;

export const useActiveCallClosedWatch = (): void => {
  const calls = useCallsStore((state) => state.calls);
  const activeCallId = useCoreStore((state) => state.activeCallId);
  const mounted = useRef(true);
  const lastCheck = useRef<{ callId: string; at: number; inFlight: boolean } | null>(null);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    const callId = activeCallId ? String(activeCallId) : null;
    if (!callId) return;
    if (calls.some((call) => String(call?.CallId) === callId)) return;
    const last = lastCheck.current;
    if (last && last.callId === callId && (last.inFlight || Date.now() - last.at < CHECK_MS)) return;
    lastCheck.current = { callId, at: Date.now(), inFlight: true };
    getCall(callId)
      .then((result) => isCallOpen(result?.Data?.State))
      .catch((error: unknown) => {
        const status = (error as { response?: { status?: number } } | null)?.response?.status;
        return status === 404 ? false : null;
      })
      .then(async (open) => {
        if (open !== false || !mounted.current) return;
        if (String(useCoreStore.getState().activeCallId ?? '') !== callId) return;
        await useCoreStore.getState().setActiveCall(null);
        logger.info({ message: 'The active call was closed by dispatch; cleared it', context: { callId } });
        // Dispatch usually returns the unit to Available when it closes the call; show the status the
        // server now has (the live status message can be missed, e.g. while reconnecting).
        await new Promise((resolve) => setTimeout(resolve, STATUS_REFRESH_DELAY_MS));
        const unitId = useCoreStore.getState().activeUnitId;
        if (unitId && mounted.current) await useCoreStore.getState().refreshActiveUnitStatus(String(unitId));
      })
      .catch((error: unknown) => logger.warn({ message: 'Could not check whether the active call closed', context: { callId, error } }))
      .finally(() => {
        if (lastCheck.current?.callId === callId) lastCheck.current = { callId, at: Date.now(), inFlight: false };
      });
  }, [calls, activeCallId]);
};
