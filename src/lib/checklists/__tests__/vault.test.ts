const mockDisk = new Map<string, string>();
const mockKeys = new Map<string, string>();
jest.mock('react-native', () => ({ Platform: { OS: 'ios' } }));
jest.mock('@/lib/logging', () => ({ logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() } }));
jest.mock('react-native-mmkv', () => ({
  MMKV: jest.fn().mockImplementation(() => ({ getString: (k: string) => mockDisk.get(k), set: (k: string, v: string) => mockDisk.set(k, v), delete: (k: string) => mockDisk.delete(k) })),
}));
jest.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'device-only',
  getItemAsync: jest.fn(async (k: string) => mockKeys.get(k) ?? null),
  setItemAsync: jest.fn(async (k: string, v: string) => {
    mockKeys.set(k, v);
  }),
}));
// Exercise authenticated encryption and AAD with Node's crypto, standing in for the native Expo module.
jest.mock('expo-crypto', () => {
  const crypto = jest.requireActual<typeof import('crypto')>('crypto');
  const bytes = (v: string | Uint8Array) => {
    // Match Expo's native boundary: a Buffer has an unsupported constructor name.
    if (Buffer.isBuffer(v)) throw new Error('Native bridge cannot accept Buffer');
    return typeof v === 'string' ? Buffer.from(v, 'base64') : Buffer.from(v);
  };
  return {
    CryptoDigestAlgorithm: { SHA256: 'sha256' },
    digestStringAsync: async (_: string, s: string) => crypto.createHash('sha256').update(s).digest('hex'),
    AESEncryptionKey: {
      generate: async () => {
        const b = crypto.randomBytes(32);
        return { b, encoded: async () => b.toString('base64') };
      },
      import: async (s: string) => ({ b: Buffer.from(s, 'base64') }),
    },
    AESSealedData: {
      // Like Android's native module: sealed data must arrive as bytes, never as a base64 string.
      fromCombined: (v: string | Uint8Array) => {
        if (typeof v === 'string') throw new Error('Value is a string, expected an Object');
        return new Uint8Array(bytes(v));
      },
    },
    aesEncryptAsync: async (data: string | Uint8Array, key: { b: Buffer }, options: { additionalData: string | Uint8Array }) => {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', key.b, iv);
      cipher.setAAD(bytes(options.additionalData));
      const payload = Buffer.concat([iv, cipher.update(bytes(data)), cipher.final(), cipher.getAuthTag()]);
      return { combined: async () => payload.toString('base64') };
    },
    aesDecryptAsync: async (data: string | Uint8Array, key: { b: Buffer }, options: { additionalData: string | Uint8Array }) => {
      const payload = bytes(data);
      const decipher = crypto.createDecipheriv('aes-256-gcm', key.b, payload.subarray(0, 12));
      decipher.setAAD(bytes(options.additionalData));
      decipher.setAuthTag(payload.subarray(-16));
      return Buffer.concat([decipher.update(payload.subarray(12, -16)), decipher.final()]);
    },
  };
});
import * as SecureStore from 'expo-secure-store';
import { vaultRead, vaultWrite } from '@/lib/checklists/vault';

it('persists only ciphertext, isolates tenants and uses a device-only OS key', async () => {
  await vaultWrite('server|77|author', 'draft', { notes: 'SYNTHETIC PHI', image: 'synthetic-base64' });
  expect([...mockDisk.values()].join()).not.toContain('SYNTHETIC PHI');
  expect([...mockDisk.values()].join()).not.toContain('synthetic-base64');
  expect(await vaultRead('server|77|author', 'draft')).toEqual({ notes: 'SYNTHETIC PHI', image: 'synthetic-base64' });
  expect(await vaultRead('server|88|author', 'draft')).toBeNull();
  expect(SecureStore.setItemAsync).toHaveBeenCalledWith(expect.any(String), expect.any(String), { keychainAccessible: 'device-only' });
});
it('refuses tampered or relocated ciphertext without a plaintext fallback, and drops it', async () => {
  await vaultWrite('tamper-scope', 'first', { notes: 'private' });
  const first = [...mockDisk.entries()].at(-1)!;
  await vaultWrite('tamper-scope', 'second', { notes: 'second' });
  const second = [...mockDisk.entries()].at(-1)!;
  mockDisk.set(second[0], first[1]);
  await expect(vaultRead('tamper-scope', 'second')).resolves.toBeNull();
  expect(mockDisk.has(second[0])).toBe(false);
  expect(await vaultRead('tamper-scope', 'first')).toEqual({ notes: 'private' });
});

it('keeps the session key when the device key store stops returning it', async () => {
  await vaultWrite('flaky-store', 'draft', { notes: 'kept' });
  mockKeys.clear();
  expect(await vaultRead('flaky-store', 'draft')).toEqual({ notes: 'kept' });
});

it('still works for the session when the device key store cannot save the key', async () => {
  (SecureStore.setItemAsync as jest.Mock).mockRejectedValueOnce(new Error('keystore unavailable'));
  await vaultWrite('no-save', 'draft', { notes: 'session only' });
  expect(await vaultRead('no-save', 'draft')).toEqual({ notes: 'session only' });
});

it('never replaces the saved key when the device key store fails to read it', async () => {
  await vaultWrite('scope-read-error', 'draft:1', { kept: true });
  const savedKeys = new Map(mockKeys);
  // A fresh app session, whose first key reads all fail.
  let fresh: typeof import('@/lib/checklists/vault') | undefined;
  let store: typeof SecureStore | undefined;
  jest.isolateModules(() => {
    fresh = require('@/lib/checklists/vault');
    store = require('expo-secure-store');
  });
  const busy = new Error('keystore busy');
  (store!.getItemAsync as jest.Mock).mockRejectedValueOnce(busy).mockRejectedValueOnce(busy).mockRejectedValueOnce(busy);
  await expect(fresh!.vaultRead('scope-read-error', 'draft:1')).rejects.toThrow('checklist_key_unavailable');
  expect(mockKeys).toEqual(savedKeys);
  // Once the key store answers again, the saved draft is still there.
  await expect(fresh!.vaultRead('scope-read-error', 'draft:1')).resolves.toEqual({ kept: true });
});

it('reads entries sealed with a key the device lost as missing, then recovers', async () => {
  await vaultWrite('lost-key', 'index', ['a']);
  mockKeys.clear();
  let fresh: typeof import('@/lib/checklists/vault') | undefined;
  jest.isolateModules(() => {
    fresh = require('@/lib/checklists/vault');
  });
  await expect(fresh!.vaultRead('lost-key', 'index')).resolves.toBeNull();
  await fresh!.vaultWrite('lost-key', 'index', ['b']);
  expect(await fresh!.vaultRead('lost-key', 'index')).toEqual(['b']);
});

it('round-trips Unicode and binary evidence through bridge-safe inputs', async () => {
  const content = { notes: '点検済み 🚒 café', image: Buffer.from([0, 127, 128, 255]).toString('base64') };
  await vaultWrite('server|77|author', 'draft:点検', content);
  expect(await vaultRead('server|77|author', 'draft:点検')).toEqual(content);
});
