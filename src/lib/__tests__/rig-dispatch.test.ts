import { findDispatchedStatus, isCallOpen, isUnitDispatched, newestFirst } from '@/lib/rig-dispatch';

describe('rig dispatch helpers', () => {
  it('finds this unit on a call dispatch list, whatever the id type', () => {
    const dispatches = [
      { Id: '12', Type: 'User' },
      { Id: 31, Type: 'Unit' },
      { Id: '7', Type: 'Group' },
    ];
    expect(isUnitDispatched(dispatches, '31')).toBe(true);
    expect(isUnitDispatched(dispatches, 31)).toBe(true);
    expect(isUnitDispatched(dispatches, '12')).toBe(false);
    expect(isUnitDispatched([{ Id: '31', Type: 'unit' }], '31')).toBe(true);
    expect(isUnitDispatched(dispatches, '')).toBe(false);
    expect(isUnitDispatched(null, '31')).toBe(false);
    expect(isUnitDispatched(undefined, null)).toBe(false);
  });

  it('orders calls newest first so the latest dispatch wins', () => {
    const calls = [
      { CallId: '50', LoggedOnUtc: '2026-12-03T22:00:00Z' },
      { CallId: '53', LoggedOnUtc: '2026-12-04T01:10:00Z' },
      { CallId: '52', LoggedOnUtc: '' },
      { CallId: '51', LoggedOn: '2026-12-03T23:00:00Z' },
    ];
    expect(newestFirst(calls).map((c) => c.CallId)).toEqual(['53', '51', '50', '52']);
    expect(newestFirst([{ CallId: '9' }, { CallId: '10' }]).map((c) => c.CallId)).toEqual(['10', '9']);
  });

  it("finds the department's Dispatched status only when there is one", () => {
    const statuses = [
      { Id: 1, Text: 'Available' },
      { Id: 5, Text: 'Responding' },
      { Id: 21, Text: 'Dispatched' },
    ];
    expect(findDispatchedStatus(statuses)?.Id).toBe(21);
    expect(findDispatchedStatus([{ Id: 3, Text: 'DISPATCH' }])?.Id).toBe(3);
    expect(findDispatchedStatus([{ Id: 1, Text: 'Available' }])).toBeNull();
    expect(findDispatchedStatus(null)).toBeNull();
  });

  it('tells an open call from a closed one and stays unsure on nothing', () => {
    expect(isCallOpen(0)).toBe(true);
    expect(isCallOpen('0')).toBe(true);
    expect(isCallOpen('Active')).toBe(true);
    expect(isCallOpen(1)).toBe(false);
    expect(isCallOpen('2')).toBe(false);
    expect(isCallOpen(null)).toBeNull();
    expect(isCallOpen('')).toBeNull();
  });
});
