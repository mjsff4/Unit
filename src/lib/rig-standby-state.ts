/**
 * ZX70 build: shared state for rig standby (see services/rig-standby.service.ts).
 *
 * Kept free of imports so the live connection lifecycle, the voice (PTT) store and the notification
 * tap handlers can all read it without pulling in notifications or translations.
 *
 * Android lets the app run one foreground service. Voice (PTT) and rig standby share it: voice takes
 * it over while a voice call is up, and when the call ends rig standby takes it back instead of the
 * service being stopped.
 */
export const RIG_STANDBY_NOTIFICATION_ID = 'rig-standby';
export const RIG_DISPATCH_NOTIFICATION_ID = 'rig-dispatch';
export const VOICE_NOTIFICATION_ID = 'voice-ptt';

let standbyActive = false;
let voiceActive = false;
let resumeStandby: (() => Promise<void>) | null = null;

/** Whether rig standby is on: the app keeps running, and keeps its call connection, in the background. */
export const isRigStandbyActive = (): boolean => standbyActive;

export const setRigStandbyActive = (active: boolean): void => {
  standbyActive = active;
};

export const registerRigStandbyResume = (resume: (() => Promise<void>) | null): void => {
  resumeStandby = resume;
};

export const isVoiceForegroundActive = (): boolean => voiceActive;

/** Voice is showing its own foreground notification (it replaces the standby one while the call is up). */
export const voiceForegroundStarted = (): void => {
  voiceActive = true;
};

/**
 * Voice is done with the foreground service. Returns the hand-back when rig standby takes the service
 * over (the caller must then NOT stop it), or null when the caller should stop it as before.
 */
export const voiceForegroundReleased = (): Promise<void> | null => {
  voiceActive = false;
  return standbyActive && resumeStandby ? resumeStandby() : null;
};

export const isRigNotificationId = (id: string | null | undefined): boolean => id === RIG_STANDBY_NOTIFICATION_ID || id === RIG_DISPATCH_NOTIFICATION_ID;
