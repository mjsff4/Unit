/**
 * ZX70 build: puts a call this rig's unit has been dispatched to on the rig board by itself.
 *
 * Our build gets no push notifications (Resgrid only pushes to its own app), and nothing in the app
 * made a dispatched call the active call, so a call sent to Rescue 31 never showed on the board. The
 * board now keeps the active call list fresh (every 30 s, plus whenever the live SignalR connection
 * reports a call change) and checks each call it hasn't looked at yet: if this unit is on the call's
 * dispatch list, that call becomes the active call and is flagged as new.
 *
 * Calls already open when the board starts only fill an empty active call; a call that shows up
 * after that takes over even if another call is active.
 */
import { useEffect, useRef, useState } from 'react';

import { getCallExtraData } from '@/api/calls/calls';
import { logger } from '@/lib/logging';
import { isUnitDispatched, newestFirst } from '@/lib/rig-dispatch';
import { useCoreStore } from '@/stores/app/core-store';
import { useCallsStore } from '@/stores/calls/store';

const POLL_MS = 30 * 1000;

export interface RigDispatch {
  callId: string;
  at: number;
}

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
