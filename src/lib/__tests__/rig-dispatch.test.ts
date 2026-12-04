import { isUnitDispatched, newestFirst } from '@/lib/rig-dispatch';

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
});
