/**
 * Pure helpers for picking up a call the rig's unit was dispatched to (ZX70 build).
 */

export interface DispatchEntry {
  Id?: string | number | null;
  Type?: string | null;
}

export interface CallStamp {
  CallId?: string | number | null;
  LoggedOnUtc?: string | null;
  LoggedOn?: string | null;
}

/** True when the call's dispatch list includes this unit. */
export const isUnitDispatched = (dispatches: DispatchEntry[] | null | undefined, unitId: string | number | null | undefined): boolean => {
  if (!Array.isArray(dispatches) || unitId === null || unitId === undefined || String(unitId) === '') return false;
  return dispatches.some((entry) => /unit/i.test(String(entry?.Type ?? '')) && String(entry?.Id ?? '') === String(unitId));
};

const loggedAt = (call: CallStamp): number => {
  const parsed = Date.parse(String(call.LoggedOnUtc || call.LoggedOn || ''));
  return Number.isFinite(parsed) ? parsed : 0;
};

/** Calls newest first (by logged time, then by id), so the newest dispatch wins. */
export const newestFirst = <T extends CallStamp>(calls: T[]): T[] =>
  [...calls].sort((a, b) => loggedAt(b) - loggedAt(a) || (parseInt(String(b.CallId ?? 0), 10) || 0) - (parseInt(String(a.CallId ?? 0), 10) || 0));
