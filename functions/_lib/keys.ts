import type { D1Database } from '@cloudflare/workers-types'
import { base64UrlEncode, tryBase64UrlDecode as base64UrlDecode } from './encoding.ts'

export const KDF_ITERATIONS = 600000

const encoder = new TextEncoder()

function decodesToLength(value: unknown, length: number): value is string {
  if (typeof value !== 'string') return false
  const bytes = base64UrlDecode(value)
  return bytes !== null && bytes.length === length
}

export function isValidKdfSalt(value: unknown): value is string {
  return decodesToLength(value, 16)
}

export function isValidAuthKey(value: unknown): value is string {
  return decodesToLength(value, 32)
}

export function isValidWrappedKey(value: unknown): value is string {
  return decodesToLength(value, 60)
}

async function deriveFakeSaltKey(encryptionKeyBase64: string) {
  const keyBytes = base64UrlDecode(encryptionKeyBase64)
  if (!keyBytes || keyBytes.length !== 32) throw new Error('storage_key_invalid')
  const hkdfKey = await crypto.subtle.importKey('raw', keyBytes, 'HKDF', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: encoder.encode('cloudhub/v1/fake-salt') },
    hkdfKey,
    256,
  )
  return crypto.subtle.importKey('raw', new Uint8Array(bits), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
}

export async function deriveFakeSalt(encryptionKeyBase64: string, username: string) {
  const key = await deriveFakeSaltKey(encryptionKeyBase64)
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(username.toLowerCase()))
  return base64UrlEncode(new Uint8Array(signature).slice(0, 16))
}

export interface UpdateKeysInput {
  passwordHash: string
  passwordSalt: string
  passwordIterations: number
  kdfSalt: string
  kdfIterations: number
  wrappedMasterKey: string
  recoveryWrappedKey: string | null
  mustChangePassword: number
  keysUpdatedAt: string
  updatedAt: string
}

export interface KeysRepository {
  updateKeys(userId: string, input: UpdateKeysInput): Promise<void>
  updateRecoveryKey(userId: string, recoveryWrappedKey: string, keysUpdatedAt: string, updatedAt: string): Promise<void>
}

export function createD1KeysRepository(db: D1Database): KeysRepository {
  return {
    async updateKeys(userId, input) {
      await db.prepare(`
        UPDATE users
        SET password_hash = ?, password_salt = ?, password_iterations = ?,
            kdf_salt = ?, kdf_iterations = ?,
            wrapped_master_key = ?, recovery_wrapped_key = ?,
            keys_updated_at = ?,
            must_change_password = ?, updated_at = ?
        WHERE id = ?
      `).bind(
        input.passwordHash,
        input.passwordSalt,
        input.passwordIterations,
        input.kdfSalt,
        input.kdfIterations,
        input.wrappedMasterKey,
        input.recoveryWrappedKey,
        input.keysUpdatedAt,
        input.mustChangePassword,
        input.updatedAt,
        userId,
      ).run()
    },

    async updateRecoveryKey(userId, recoveryWrappedKey, keysUpdatedAt, updatedAt) {
      await db.prepare(`
        UPDATE users
        SET recovery_wrapped_key = ?, keys_updated_at = ?, updated_at = ?
        WHERE id = ?
      `).bind(recoveryWrappedKey, keysUpdatedAt, updatedAt, userId).run()
    },
  }
}
