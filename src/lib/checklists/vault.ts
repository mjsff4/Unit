import { Buffer } from 'buffer';
import { aesDecryptAsync, aesEncryptAsync, AESEncryptionKey, AESSealedData, CryptoDigestAlgorithm, digestStringAsync } from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
import { MMKV } from 'react-native-mmkv';

import { logger } from '@/lib/logging';

// Dedicated AES-GCM envelopes. Never use the app's shared/static MMKV key for checklist content.
// Native keys are device-only and available only while unlocked. Web has no persistent vault.
const native = Platform.OS !== 'web';
const storage = native ? new MMKV({ id: 'checklists-ciphertext-v1' }) : null;
const memory = new Map<string, string>();
const keys = new Map<string, Promise<AESEncryptionKey>>();
// ZX70 build: once a scope's key is loaded it is kept for the rest of this app session. The stock app
// re-reads it from the OS key store on every operation; on the ZX70 (Android 7) a read that comes back
// empty made it generate and save a new key, after which everything already saved could not be read.
const sessionKeys = new Map<string, AESEncryptionKey>();
const KEY_READ_ATTEMPTS = 3;
const KEY_READ_RETRY_MS = 300;
const slot = async (scope: string, name: string) => digestStringAsync(CryptoDigestAlgorithm.SHA256, `checklists:v1:${scope}:${name}`);
const loadKey = async (scope: string): Promise<AESEncryptionKey> => {
  const name = `checklists.${await slot(scope, 'key')}`;
  let saved: string | null = null;
  if (native) {
    // A read that fails is not a missing key: making and saving a new key here would replace the real
    // one, and every saved draft would then be unreadable and dropped. Try again briefly, then give up
    // for now ("try again") and leave the saved key alone.
    for (let attempt = 1; ; attempt++) {
      try {
        saved = await SecureStore.getItemAsync(name, { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY });
        break;
      } catch (error) {
        logger.warn({ message: 'Checklist key could not be read from the device key store', context: { attempt, error } });
        if (attempt >= KEY_READ_ATTEMPTS) throw new Error('checklist_key_unavailable');
        await new Promise((resolve) => setTimeout(resolve, KEY_READ_RETRY_MS));
      }
    }
  }
  if (saved) {
    try {
      return await AESEncryptionKey.import(saved, 'base64');
    } catch (error) {
      logger.warn({ message: 'Saved checklist key is unreadable; starting a new one', context: { error } });
    }
  }
  const key = await AESEncryptionKey.generate();
  if (native) {
    try {
      await SecureStore.setItemAsync(name, await key.encoded('base64'), { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY });
    } catch (error) {
      // Still usable for this session; local drafts just won't survive an app restart.
      logger.warn({ message: 'Checklist key could not be saved to the device key store', context: { error } });
    }
  }
  return key;
};
const keyFor = (scope: string): Promise<AESEncryptionKey> => {
  const known = sessionKeys.get(scope);
  if (known) return Promise.resolve(known);
  let pending = keys.get(scope);
  if (!pending) {
    pending = loadKey(scope);
    keys.set(scope, pending);
    const operation = pending;
    pending
      .then((key) => {
        sessionKeys.set(scope, key);
      })
      .catch(() => undefined)
      .finally(() => {
        if (keys.get(scope) === operation) keys.delete(scope);
      });
  }
  return pending;
};
export const vaultRead = async <T>(scope: string, name: string): Promise<T | null> => {
  const id = await slot(scope, name);
  const ciphertext = native ? storage?.getString(id) : memory.get(id);
  if (!ciphertext) return null;
  const key = await keyFor(scope);
  try {
    // fromCombined takes bytes: on Android the native side rejects a base64 string ("Value is a
    // string, expected an Object"), which made every read fail there. A plain Uint8Array, not a
    // Buffer, crosses the native bridge.
    const sealed = AESSealedData.fromCombined(new Uint8Array(Buffer.from(ciphertext, 'base64')));
    const bytes = await aesDecryptAsync(sealed, key, { additionalData: Buffer.from(`${scope}:${name}`, 'utf8').toString('base64') });
    return JSON.parse(Buffer.from(bytes).toString('utf8')) as T;
  } catch (error) {
    // ZX70 build: an entry this key cannot open (sealed with a key the device lost, or altered) is
    // dropped and read as missing, never returned as plaintext. The stock app threw here forever,
    // which left Checklists stuck on "Unlock protected data" with nothing to unlock.
    logger.warn({ message: 'Dropped an unreadable checklist entry', context: { kind: name.split(':')[0], error } });
    if (native) storage?.delete(id);
    else memory.delete(id);
    return null;
  }
};
export const vaultWrite = async (scope: string, name: string, value: unknown): Promise<void> => {
  const plaintext = Buffer.from(JSON.stringify(value), 'utf8');
  if (plaintext.byteLength > 32 * 1024 * 1024) throw new Error('storage_full');
  // Expo's iOS typed-array bridge cannot identify the Buffer subclass and can trap
  // before returning a JS error. Its base64 input path preserves the same bytes.
  const ciphertext = await aesEncryptAsync(plaintext.toString('base64'), await keyFor(scope), { additionalData: Buffer.from(`${scope}:${name}`, 'utf8').toString('base64') });
  const id = await slot(scope, name);
  const text = await ciphertext.combined('base64');
  if (native) storage!.set(id, text);
  else memory.set(id, text);
};
export const vaultRemove = async (scope: string, name: string): Promise<void> => {
  const id = await slot(scope, name);
  if (native) storage!.delete(id);
  else memory.delete(id);
};
