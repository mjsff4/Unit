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

export interface StatusOption {
  Id: number | string;
  Text?: string | null;
}

/** The department's own "Dispatched" unit status, if it has one (Resgrid has no built-in one). */
export const findDispatchedStatus = <T extends StatusOption>(statuses: T[] | null | undefined): T | null => {
  if (!Array.isArray(statuses)) return null;
  return statuses.find((status) => /^\s*dispatch/i.test(String(status?.Text ?? ''))) ?? null;
};

/** A call's State from the server: 0 is active; any other number is closed, cancelled or similar. */
export const isCallOpen = (state: unknown): boolean | null => {
  if (state === null || state === undefined || String(state).trim() === '') return null;
  if (/^active$/i.test(String(state).trim())) return true;
  const value = Number(state);
  return Number.isFinite(value) ? value === 0 : null;
};
