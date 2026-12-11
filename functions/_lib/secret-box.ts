import { base64UrlDecode, base64UrlEncode } from './encoding.ts'

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const keyCache = new Map<string, Promise<CryptoKey>>()

function decodeKey(keyBase64: string) {
  const key = base64UrlDecode(keyBase64)
  if (key.byteLength !== 32) throw new Error('storage_key_invalid')
  return key
}

function getSecretKey(keyBase64: string): Promise<CryptoKey> {
  const cached = keyCache.get(keyBase64)
  if (cached) return cached
  const keyBytes = decodeKey(keyBase64)
  const pending = crypto.subtle.importKey('raw', keyBytes, 'AES-GCM', false, ['encrypt', 'decrypt'])
  keyCache.set(keyBase64, pending)
  return pending
}

export async function encryptSecret(plaintext: string, keyBase64: string) {
  const key = await getSecretKey(keyBase64)
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const encrypted = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    encoder.encode(plaintext),
  )
  return {
    ciphertext: base64UrlEncode(new Uint8Array(encrypted)),
    iv: base64UrlEncode(iv),
  }
}

export async function decryptSecret(ciphertext: string, iv: string, keyBase64: string) {
  const key = await getSecretKey(keyBase64)
  const decrypted = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: base64UrlDecode(iv) },
    key,
    base64UrlDecode(ciphertext),
  )
  return decoder.decode(decrypted)
}
