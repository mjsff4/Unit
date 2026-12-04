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

/** How long after it was logged a call this unit is not on is still looked at again (units get added later). */
export const RECHECK_WINDOW_MS = 6 * 60 * 60 * 1000;
/** The shortest gap between two looks at the same call; looks only happen when the call list refreshes. */
export const RECHECK_GAP_MS = 5 * 1000;

/**
 * Whether to look (again) at a call's dispatch list: never looked at; or this unit wasn't on it, the last look is
 * at least RECHECK_GAP_MS old and the call was logged within RECHECK_WINDOW_MS (a call with no usable time counts
 * as recent, so a missing timestamp never hides a dispatch).
 */
export const shouldLookAgain = (call: CallStamp, lastLookMs: number | undefined, nowMs: number): boolean => {
  if (lastLookMs === undefined) return true;
  if (nowMs - lastLookMs < RECHECK_GAP_MS) return false;
  const at = loggedAt(call);
  return at === 0 || nowMs - at <= RECHECK_WINDOW_MS;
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
