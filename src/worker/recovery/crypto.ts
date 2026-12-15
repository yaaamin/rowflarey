export interface RecoveryKeys {
  keyId: string;
  archiveKey: CryptoKey;
  secretKey?: string;
}

const encoder = new TextEncoder();

export async function sha256(bytes: Uint8Array<ArrayBuffer>) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
}

function checkKey(key: CryptoKey) {
  if (key.algorithm.name !== "AES-GCM" || (key.algorithm as AesKeyAlgorithm).length !== 256) throw new Error("Expected AES-256-GCM archive key");
}

// Bind each ciphertext to its format and, for file chunks, its exact archive path.
export async function seal(key: CryptoKey, context: string, bytes: Uint8Array<ArrayBuffer>) {
  checkKey(key);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: encoder.encode(context) }, key, bytes);
  const out = new Uint8Array(iv.length + ciphertext.byteLength);
  out.set(iv);
  out.set(new Uint8Array(ciphertext), iv.length);
  return out;
}

export async function unseal(key: CryptoKey, context: string, bytes: Uint8Array) {
  checkKey(key);
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes.slice(0, 12), additionalData: encoder.encode(context) }, key, bytes.slice(12));
  return new Uint8Array(plain);
}
