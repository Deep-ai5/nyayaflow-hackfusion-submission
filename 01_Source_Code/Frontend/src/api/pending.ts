import { get, set, del, update } from 'idb-keyval';
import { api } from './client';

// A single device-bound envelope per account. Never store a bearer token with the report.
async function deviceKey() {
  const name = 'nyaya:v1:key';
  let key = await get<CryptoKey>(name);
  if (!key) {
    const generated = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
      'encrypt',
      'decrypt',
    ]);
    await update<CryptoKey>(name, (prior) => prior ?? generated);
    key = await get<CryptoKey>(name);
  }
  return key!;
}
export async function saveLocal(name: string, data: unknown) {
  const iv = crypto.getRandomValues(new Uint8Array(12)),
    enc = new TextEncoder();
  const encrypted = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: enc.encode(name) },
    await deviceKey(),
    enc.encode(JSON.stringify(data)),
  );
  await set(name, { iv, encrypted });
}
export async function loadLocal<T>(name: string): Promise<T | undefined> {
  const envelope = await get(name);
  if (!envelope) return;
  const bytes = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: envelope.iv, additionalData: new TextEncoder().encode(name) },
    await deviceKey(),
    envelope.encrypted,
  );
  return JSON.parse(new TextDecoder().decode(bytes));
}
export const discardLocal = del;
export type Pending = { key: ReturnType<typeof crypto.randomUUID>; payload: Record<string, unknown> };
export async function deliver(name: string, entry: Pending) {
  const g = await api.submitGrievance(entry.payload, entry.key);
  if ((await loadLocal<Pending>(name))?.key === entry.key) await del(name);
  return g;
}
