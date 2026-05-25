/**
 * AES-256-GCM encryption for journal entries at rest.
 *
 * Design decisions:
 * - GCM mode provides both confidentiality and integrity (authenticated encryption)
 * - 12-byte random nonce per encryption (recommended for GCM)
 * - Auth tag appended to ciphertext for single-field storage
 * - scrypt KDF with versioned parameters — allows hardening without re-encrypting
 * - Title + body + moods encrypted as a JSON blob; IDs/timestamps stay plaintext for sorting
 * - Key lives in memory only (globalThis) — never written to disk
 */

import crypto from 'crypto';

// ── Types ──────────────────────────────────────────────────────

export interface EncryptedPayload {
  iv: string;         // base64-encoded 12-byte nonce
  ciphertext: string; // base64-encoded AES-256-GCM ciphertext with appended auth tag
}

export interface DecryptedEntryContent {
  title: string;
  body: string;
  moods: string[];
}

// ── Key Derivation (versioned) ─────────────────────────────────

const KEY_LENGTH = 32; // 256 bits

export const KDF_VERSIONS = {
  1: { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 },   // original
  2: { N: 2 ** 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 },  // hardened
} as const;

export const CURRENT_KDF_VERSION = 2;

export function deriveKey(passphrase: string, salt: Buffer, kdfVersion?: number): Buffer {
  const version = (kdfVersion ?? 1) as keyof typeof KDF_VERSIONS;
  const params = KDF_VERSIONS[version] ?? KDF_VERSIONS[1];
  return crypto.scryptSync(passphrase, salt, KEY_LENGTH, {
    N: params.N,
    r: params.r,
    p: params.p,
    maxmem: params.maxmem,
  });
}

export function generateSalt(): string {
  return crypto.randomBytes(32).toString('base64');
}

// ── Encrypt / Decrypt ──────────────────────────────────────────

export function encrypt(plaintext: string, key: Buffer): EncryptedPayload {
  const iv = crypto.randomBytes(12); // 96-bit nonce for GCM
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([
    cipher.update(plaintext, 'utf-8'),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag(); // 16 bytes
  return {
    iv: iv.toString('base64'),
    ciphertext: Buffer.concat([encrypted, authTag]).toString('base64'),
  };
}

export function decrypt(payload: EncryptedPayload, key: Buffer): string {
  const iv = Buffer.from(payload.iv, 'base64');
  const combined = Buffer.from(payload.ciphertext, 'base64');
  const authTag = combined.subarray(combined.length - 16);
  const encrypted = combined.subarray(0, combined.length - 16);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(authTag);
  return decipher.update(encrypted).toString('utf-8') + decipher.final('utf-8');
}

// ── Entry-level helpers ────────────────────────────────────────

export function encryptEntryContent(
  content: DecryptedEntryContent,
  key: Buffer,
): EncryptedPayload {
  return encrypt(JSON.stringify(content), key);
}

export function decryptEntryContent(
  payload: EncryptedPayload,
  key: Buffer,
): DecryptedEntryContent {
  const json = decrypt(payload, key);
  const parsed = JSON.parse(json) as unknown;
  if (
    typeof parsed !== 'object' ||
    parsed === null ||
    typeof (parsed as Record<string, unknown>)['body'] !== 'string'
  ) {
    throw new Error('Decrypted data has unexpected shape — entry may be corrupted');
  }
  return parsed as DecryptedEntryContent;
}
