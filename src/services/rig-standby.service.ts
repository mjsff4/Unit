/**
 * ZX70 build: rig standby and the dispatch alert.
 *
 * Our build gets no push notifications (Resgrid only pushes to its own app). So while rig mode is on,
 * the app keeps itself running with a small ongoing notification (a foreground service), which also
 * keeps its live call connection open in the background. When the unit is dispatched, alertRigDispatch
 * plays the emergency call tone, vibrates, wakes the screen and opens the app.
 *
 * Standby is limited to Android before 14: Android 14+ needs a declared foreground-service type this
 * build doesn't have. The ZX70 runs Android 7, which has no notification channels either, so the
 * tone, vibration and priority are set on each notification as well as on its channel.
 */
import notifee, { AndroidCategory, AndroidImportance, AndroidVisibility } from '@notifee/react-native';
import i18n from 'i18next';
import { Platform } from 'react-native';

import { translate } from '@/lib/i18n/utils';
import { logger } from '@/lib/logging';
import {
  isVoiceForegroundActive,
  registerRigStandbyResume,
  RIG_DISPATCH_NOTIFICATION_ID,
  RIG_STANDBY_NOTIFICATION_ID,
  setRigStandbyActive,
  VOICE_NOTIFICATION_ID,
} from '@/lib/rig-standby-state';

const STANDBY_CHANNEL_ID = 'rig-standby';
const DISPATCH_CHANNEL_ID = 'rig-dispatch';
// Resgrid's own emergency call tone (assets/audio, bundled by plugins/withNotificationSounds.js).
const DISPATCH_SOUND = 'moderncallemergency';
const DISPATCH_VIBRATION = [300, 600, 300, 600, 300, 600];
const DISPATCH_ALERT_MS = 2 * 60 * 1000;

let wanted = false;
let channels: Promise<void> | null = null;

export const isRigStandbySupported = (): boolean => Platform.OS === 'android' && Number(Platform.Version) < 34;

const ensureChannels = (): Promise<void> => {
  if (!channels) {
    channels = (async () => {
      await notifee.createChannel({
        id: STANDBY_CHANNEL_ID,
        name: translate('rig.standby_channel'),
        importance: AndroidImportance.LOW,
        vibration: false,
      });
      await notifee.createChannel({
        id: DISPATCH_CHANNEL_ID,
        name: translate('rig.dispatch_channel'),
        importance: AndroidImportance.HIGH,
        sound: DISPATCH_SOUND,
        vibration: true,
        vibrationPattern: DISPATCH_VIBRATION,
        bypassDnd: true,
        lights: true,
        lightColor: '#FF0000',
        visibility: AndroidVisibility.PUBLIC,
      });
    })().catch((error: unknown) => {
      channels = null;
      throw error;
    });
  }
  return channels;
};

const showStandby = async (): Promise<void> => {
  await ensureChannels();
  await notifee.displayNotification({
    id: RIG_STANDBY_NOTIFICATION_ID,
    title: translate('rig.standby_title'),
    body: translate('rig.standby_body'),
    android: {
      channelId: STANDBY_CHANNEL_ID,
      asForegroundService: true,
      ongoing: true,
      autoCancel: false,
      importance: AndroidImportance.LOW,
      smallIcon: 'ic_launcher',
      pressAction: { id: 'default' },
    },
  });
};

/** Voice (PTT) ended while standby is on: put the standby notification back on the running service. */
const resumeAfterVoice = async (): Promise<void> => {
  await showStandby();
  await notifee.cancelNotification(VOICE_NOTIFICATION_ID).catch(() => undefined);
  logger.info({ message: 'Rig standby took the foreground service back after voice' });
};

/** Keep the app (and its call connection) running in the background while rig mode is on. */
export const startRigStandby = async (): Promise<void> => {
  if (!isRigStandbySupported() || wanted) return;
  wanted = true;
  setRigStandbyActive(true);
  registerRigStandbyResume(resumeAfterVoice);
  // While voice is up it owns the service notification; standby takes over when voice ends.
  if (isVoiceForegroundActive()) return;
  try {
    await showStandby();
    logger.info({ message: 'Rig standby on: the app stays running for dispatch alerts' });
  } catch (error) {
    logger.warn({ message: 'Could not start rig standby', context: { error } });
  }
};

export const stopRigStandby = async (): Promise<void> => {
  if (!wanted) return;
  wanted = false;
  setRigStandbyActive(false);
  registerRigStandbyResume(null);
  if (isVoiceForegroundActive()) return;
  try {
    await notifee.stopForegroundService();
    logger.info({ message: 'Rig standby off' });
  } catch (error) {
    logger.warn({ message: 'Could not stop rig standby', context: { error } });
  }
};

export interface RigDispatchAlert {
  unitName?: string | null;
  callName?: string | null;
  address?: string | null;
}

/** Tone, vibration, screen on and the app opened for a new dispatch to this unit. */
export const alertRigDispatch = async (alert: RigDispatchAlert): Promise<void> => {
  if (Platform.OS !== 'android') return;
  const unit = alert.unitName?.trim();
  const body = [alert.callName?.trim(), alert.address?.trim()].filter(Boolean).join(' · ');
  try {
    await ensureChannels();
    await notifee.displayNotification({
      id: RIG_DISPATCH_NOTIFICATION_ID,
      title: unit ? String(i18n.t('rig.dispatch_alert_title', { unit })) : translate('rig.dispatch_alert_title_no_unit'),
      body: body || translate('rig.new_call'),
      android: {
        channelId: DISPATCH_CHANNEL_ID,
        importance: AndroidImportance.HIGH,
        sound: DISPATCH_SOUND,
        vibrationPattern: DISPATCH_VIBRATION,
        lights: ['#FF0000', 300, 600],
        category: AndroidCategory.ALARM,
        visibility: AndroidVisibility.PUBLIC,
        lightUpScreen: true,
        fullScreenAction: { id: 'default' },
        pressAction: { id: 'default' },
        smallIcon: 'ic_launcher',
        autoCancel: true,
        timeoutAfter: DISPATCH_ALERT_MS,
      },
    });
    logger.info({ message: 'Rig dispatch alert sounded' });
  } catch (error) {
    logger.warn({ message: 'Could not sound the rig dispatch alert', context: { error } });
  }
};
