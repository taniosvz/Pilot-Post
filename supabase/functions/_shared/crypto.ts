// Symmetric encryption for provider access/refresh tokens.
//
// Tokens are encrypted with AES-256-GCM. The 256-bit key is derived from the
// SOCIAL_TOKEN_ENCRYPTION_KEY secret via SHA-256, so any secret of 32+ random
// characters is acceptable. The packed payload is `iv(12) || ciphertext` and is
// stored base64url-encoded. Both encrypt and decrypt live here so the OAuth
// callback (writer) and the publish worker (reader) stay byte-compatible.

const encoder = new TextEncoder();
const decoder = new TextDecoder();

async function deriveKey(secret: string, usages: KeyUsage[]): Promise<CryptoKey> {
  if (!secret || secret.length < 16) {
    throw new Error('SOCIAL_TOKEN_ENCRYPTION_KEY is missing or too short.');
  }
  const keyBytes = await crypto.subtle.digest('SHA-256', encoder.encode(secret));
  return crypto.subtle.importKey('raw', keyBytes, 'AES-GCM', false, usages);
}

export async function encryptSecret(value: string, secret: string): Promise<string> {
  const key = await deriveKey(secret, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    encoder.encode(value)
  );
  const packed = new Uint8Array(iv.length + ciphertext.byteLength);
  packed.set(iv, 0);
  packed.set(new Uint8Array(ciphertext), iv.length);
  return base64UrlEncode(packed);
}

export async function decryptSecret(packedBase64Url: string, secret: string): Promise<string> {
  const key = await deriveKey(secret, ['decrypt']);
  const packed = base64UrlDecode(packedBase64Url);
  if (packed.length <= 12) {
    throw new Error('Stored token ciphertext is malformed.');
  }
  const iv = packed.slice(0, 12);
  const ciphertext = packed.slice(12);
  const plaintext = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ciphertext);
  return decoder.decode(plaintext);
}

export function randomToken(byteLength = 32): string {
  return base64UrlEncode(crypto.getRandomValues(new Uint8Array(byteLength)));
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(value));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function base64UrlEncode(bytes: Uint8Array): string {
  let binary = '';
  bytes.forEach((byte) => {
    binary += String.fromCharCode(byte);
  });
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function base64UrlDecode(value: string): Uint8Array {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(padded.padEnd(Math.ceil(padded.length / 4) * 4, '='));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
