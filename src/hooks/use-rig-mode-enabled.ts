import { useSyncExternalStore } from 'react';

import { isRigModeEnabled, onRigModeChange } from '@/lib/storage/rig-mode';

/** ZX70 build: whether rig mode is on, updating when it is turned on or off. */
export const useRigModeEnabled = (): boolean => useSyncExternalStore(onRigModeChange, isRigModeEnabled);
