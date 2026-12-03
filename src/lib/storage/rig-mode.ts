import { NativeModules } from 'react-native';

import { logger } from '../logging';
import { storage } from './index';

/**
 * Rig mode (ZX70 build): the device is a vehicle-mounted unit terminal.
 *
 * While it is on, the app opens to the full-screen rig status board (also when the tablet boots, via
 * the RigBootReceiver added by plugins/withRigMode.js) and the unit's position is reported from GPS
 * every few seconds while moving instead of every 15s from the balanced (network) provider.
 */
const RIG_MODE_ENABLED = 'RIG_MODE_ENABLED';

type RigModeListener = (enabled: boolean) => void;
const listeners = new Set<RigModeListener>();

interface RigModeNativeModule {
  setAutoStart: (enabled: boolean) => Promise<boolean>;
  getAutoStart: () => Promise<boolean>;
}

const getNativeModule = (): RigModeNativeModule | null => (NativeModules.RigModeModule as RigModeNativeModule | undefined) ?? null;

export const getRigModeStorageKey = (): string => RIG_MODE_ENABLED;

export const isRigModeEnabled = (): boolean => {
  try {
    return storage.getBoolean(RIG_MODE_ENABLED) === true;
  } catch {
    return false;
  }
};

/** Mirror the setting into the native boot receiver's preferences. */
const syncAutoStart = (enabled: boolean): void => {
  const nativeModule = getNativeModule();
  if (!nativeModule) {
    return;
  }
  nativeModule.setAutoStart(enabled).catch((error: unknown) => {
    logger.warn({ message: 'Could not update rig mode auto-start', context: { error } });
  });
};

export const setRigModeEnabled = (enabled: boolean): void => {
  storage.set(RIG_MODE_ENABLED, enabled);
  syncAutoStart(enabled);
  logger.info({ message: `Rig mode ${enabled ? 'enabled' : 'disabled'}` });
  listeners.forEach((listener) => {
    try {
      listener(enabled);
    } catch (error) {
      logger.warn({ message: 'Rig mode listener failed', context: { error } });
    }
  });
};

/** Re-assert the boot setting on start-up, in case the app was reinstalled or its data restored. */
export const syncRigModeAutoStart = (): void => {
  syncAutoStart(isRigModeEnabled());
};

const RIG_MAP_HIDDEN = 'RIG_MAP_HIDDEN';

/** Whether the rig board is set to big tiles only, without the map beside them. */
export const isRigMapHidden = (): boolean => {
  try {
    return storage.getBoolean(RIG_MAP_HIDDEN) === true;
  } catch {
    return false;
  }
};

export const setRigMapHidden = (hidden: boolean): void => {
  try {
    storage.set(RIG_MAP_HIDDEN, hidden);
  } catch (error) {
    logger.warn({ message: 'Could not save the rig map setting', context: { error } });
  }
};

export const onRigModeChange = (listener: RigModeListener): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
