const mockPlatform = { OS: 'android', Version: 25 };
// A getter: jest runs this factory before mockPlatform is initialized; the service reads Platform at call time.
jest.mock('react-native', () => ({
  get Platform() {
    return mockPlatform;
  },
}));
jest.mock('@notifee/react-native', () => ({
  __esModule: true,
  default: {
    createChannel: jest.fn(async () => 'channel'),
    displayNotification: jest.fn(async () => 'id'),
    cancelNotification: jest.fn(async () => undefined),
    stopForegroundService: jest.fn(async () => undefined),
  },
  AndroidCategory: { ALARM: 'alarm' },
  AndroidImportance: { LOW: 2, HIGH: 4 },
  AndroidVisibility: { PUBLIC: 1 },
}));
jest.mock('i18next', () => ({ __esModule: true, default: { t: (key: string, options?: { unit?: string }) => (options?.unit ? `${options.unit} dispatched` : key) } }));
jest.mock('@/lib/i18n/utils', () => ({ translate: (key: string) => key }));
jest.mock('@/lib/logging', () => ({ logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));

import notifee from '@notifee/react-native';

import { isRigStandbyActive, RIG_STANDBY_NOTIFICATION_ID, VOICE_NOTIFICATION_ID, voiceForegroundReleased, voiceForegroundStarted } from '@/lib/rig-standby-state';
import { alertRigDispatch, startRigStandby, stopRigStandby } from '@/services/rig-standby.service';

const shown = () => jest.mocked(notifee.displayNotification).mock.calls.map(([notification]) => notification);

beforeEach(async () => {
  mockPlatform.Version = 25;
  await stopRigStandby();
  voiceForegroundReleased();
  jest.clearAllMocks();
});

it('keeps the app running with an ongoing foreground notification while rig mode is on', async () => {
  await startRigStandby();
  expect(isRigStandbyActive()).toBe(true);
  expect(shown()).toEqual([expect.objectContaining({ id: RIG_STANDBY_NOTIFICATION_ID, android: expect.objectContaining({ asForegroundService: true, ongoing: true }) })]);
  await stopRigStandby();
  expect(isRigStandbyActive()).toBe(false);
  expect(notifee.stopForegroundService).toHaveBeenCalledTimes(1);
});

it('takes the service back from voice instead of letting voice stop it', async () => {
  await startRigStandby();
  voiceForegroundStarted();
  jest.clearAllMocks();
  const handBack = voiceForegroundReleased();
  expect(handBack).not.toBeNull();
  await handBack;
  expect(notifee.stopForegroundService).not.toHaveBeenCalled();
  expect(shown()).toEqual([expect.objectContaining({ id: RIG_STANDBY_NOTIFICATION_ID })]);
  expect(notifee.cancelNotification).toHaveBeenCalledWith(VOICE_NOTIFICATION_ID);
});

it('leaves voice to stop the service as before when rig standby is off', () => {
  voiceForegroundStarted();
  expect(voiceForegroundReleased()).toBeNull();
});

it('does not stop the service under a running voice call when rig mode is turned off', async () => {
  await startRigStandby();
  voiceForegroundStarted();
  jest.clearAllMocks();
  await stopRigStandby();
  expect(notifee.stopForegroundService).not.toHaveBeenCalled();
  expect(voiceForegroundReleased()).toBeNull();
});

it('stays off on Android 14 and later, which need a foreground service type this build lacks', async () => {
  mockPlatform.Version = 34;
  await startRigStandby();
  expect(isRigStandbyActive()).toBe(false);
  expect(notifee.displayNotification).not.toHaveBeenCalled();
});

it('sounds the dispatch alert with the tone, priority and wake-up on the notification itself (Android 7 has no channels)', async () => {
  await alertRigDispatch({ unitName: 'Rescue 31', callName: 'Structure fire', address: '100 Main St' });
  const [alert] = shown();
  expect(alert).toEqual(
    expect.objectContaining({
      title: 'Rescue 31 dispatched',
      body: 'Structure fire · 100 Main St',
      android: expect.objectContaining({ sound: 'moderncallemergency', importance: 4, lightUpScreen: true, fullScreenAction: { id: 'default' } }),
    })
  );
});
