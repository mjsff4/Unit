import { useEffect, useRef } from 'react';

import { logger } from '@/lib/logging';
import { useCoreStore } from '@/stores/app/core-store';
import { useSignalRStore } from '@/stores/signalr/signalr-store';

// Coalesce bursts of unitStatusUpdated messages into a single status fetch.
const DEBOUNCE_DELAY = 2000;

interface UnitStatusSignalRMessage {
  UnitId?: string | number;
}

/**
 * Whether a unitStatusUpdated message may concern this unit.
 *
 * ZX70 build: Resgrid's eventing hub sends only the new unit-state record's id (a number), not the unit's id
 * (Resgrid.Web.Eventing EventingHub.UnitStatusUpdated → SendAsync(method, id)), so the old check for an object
 * carrying this unit's UnitId never matched and the app never picked up a status set elsewhere (say Dispatch
 * returning the unit to Available when it closes the call). A bare id can't be tied to a unit, so it is treated
 * as "maybe ours" and costs one small status fetch for this unit; an object naming another unit is still skipped.
 */
const concernsUnit = (message: unknown, unitId: string): boolean => {
  if (typeof message === 'number') return Number.isFinite(message);
  if (typeof message === 'string') return /^\d+$/.test(message.trim());
  if (!message || typeof message !== 'object') return false;
  const named = (message as UnitStatusSignalRMessage).UnitId;
  return named !== undefined && named !== null && String(named) === String(unitId);
};

export const useStatusSignalRUpdates = () => {
  const lastProcessedTimestamp = useRef<number>(0);
  const debounceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeUnitId = useCoreStore((state) => state.activeUnitId);
  const refreshActiveUnitStatus = useCoreStore((state) => state.refreshActiveUnitStatus);

  const lastUnitStatusTimestamp = useSignalRStore((state) => state.lastUnitStatusTimestamp);
  const lastUnitStatusMessage = useSignalRStore((state) => state.lastUnitStatusMessage);

  useEffect(() => {
    if (lastUnitStatusTimestamp <= 0 || lastUnitStatusTimestamp === lastProcessedTimestamp.current || !activeUnitId) {
      return;
    }

    if (!concernsUnit(lastUnitStatusMessage, activeUnitId)) {
      lastProcessedTimestamp.current = lastUnitStatusTimestamp;
      return;
    }

    // Debounce so a burst of status events yields ONE lightweight status fetch
    // (previously each message refetched the entire fleet via fetchUnits()).
    if (debounceTimer.current) {
      clearTimeout(debounceTimer.current);
    }

    debounceTimer.current = setTimeout(() => {
      debounceTimer.current = null;
      lastProcessedTimestamp.current = lastUnitStatusTimestamp;

      logger.info({
        message: 'Refreshing active unit status from SignalR update',
        context: { unitId: activeUnitId, timestamp: lastUnitStatusTimestamp },
      });

      refreshActiveUnitStatus(activeUnitId).catch((error) => {
        logger.error({
          message: 'Failed to process unit status update',
          context: { error },
        });
      });
    }, DEBOUNCE_DELAY);

    return () => {
      if (debounceTimer.current) {
        clearTimeout(debounceTimer.current);
        debounceTimer.current = null;
      }
    };
  }, [lastUnitStatusTimestamp, lastUnitStatusMessage, activeUnitId, refreshActiveUnitStatus]);
};
