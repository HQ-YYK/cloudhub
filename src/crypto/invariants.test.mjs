import test from 'node:test'
import assert from 'node:assert/strict'
import {
  CIPHER_CHUNK_SIZE,
  PLAIN_CHUNK_SIZE,
  chunkCount,
  cipherSize,
  decryptChunk,
  encryptChunk,
  generateFileKey,
  generateMasterKey,
  plainSizeFromCipher,
  wrapFileKey,
} from './index.ts'
import { chunkCipherRange } from '../files/chunks.ts'
import { cipherSegments } from '../files/download.ts'
import { clearDerivedKeys, fileKeyFor } from '../files/session.ts'
import { classifyPlatformResponse } from '../utils/service-limits.ts'

test('property: cipherSize and plainSizeFromCipher are exact inverses across 0..10 GiB boundaries', () => {
  const sizes = [
    0,
    1,
    27,
    28,
    4096,
    PLAIN_CHUNK_SIZE - 1,
    PLAIN_CHUNK_SIZE,
    PLAIN_CHUNK_SIZE + 1,
    2 * PLAIN_CHUNK_SIZE,
    2 * PLAIN_CHUNK_SIZE + 12345,
    10 * 1024 * 1024 * 1024,
  ]
  for (const plain of sizes) {
    const cipher = cipherSize(plain)
    assert.equal(plainSizeFromCipher(cipher), plain, `failed round-trip for plain=${plain}`)
    const count = chunkCount(plain)
    let cursor = 0
    for (let i = 0; i < count; i += 1) {
      const range = chunkCipherRange(i, cipher)
      assert.equal(range.start, cursor)
      assert.equal(range.isLast, i === count - 1)
      assert.ok(range.end > range.start)
      assert.ok(range.end - range.start <= CIPHER_CHUNK_SIZE)
      cursor = range.end
    }
    assert.equal(cursor, cipher)
  }
})

test('property: cipherSegments partitions every chunk contiguously without gaps or overlap', () => {
  const segmentSizes = [1024, 65536, 4 * 1024 * 1024]
  const ranges = [
    [0, 28],
    [0, 1024],
    [0, 1025],
    [CIPHER_CHUNK_SIZE, CIPHER_CHUNK_SIZE + 9_000_000],
    [0, CIPHER_CHUNK_SIZE],
  ]
  for (const segSize of segmentSizes) {
    for (const [start, end] of ranges) {
      const segs = cipherSegments(start, end, segSize)
      let cursor = start
      for (const seg of segs) {
        assert.equal(seg.start, cursor)
        assert.ok(seg.end > seg.start)
        assert.ok(seg.end - seg.start <= segSize)
        cursor = seg.end
      }
      assert.equal(cursor, end)
    }
  }
})

test('property: AES-GCM chunk round-trip detects any bit flip or AAD mismatch', async () => {
  const fk = generateFileKey()
  const lengths = [0, 1, 17, 1024, 65537]
  for (let i = 0; i < lengths.length; i += 1) {
    const plain = new Uint8Array(lengths[i])
    for (let j = 0; j < plain.length; j += 1) plain[j] = (j * 31 + i) & 0xff
    const sealed = await encryptChunk(fk, 'file-a', i, i === lengths.length - 1, plain)
    assert.equal(sealed.byteLength, plain.byteLength + 28)

    const opened = await decryptChunk(fk, 'file-a', i, i === lengths.length - 1, sealed)
    assert.deepEqual(opened, plain)

    // Any single-bit tamper must fail authentication.
    const tampered = sealed.slice()
    tampered[tampered.length - 1] ^= 0x01
    await assert.rejects(() => decryptChunk(fk, 'file-a', i, i === lengths.length - 1, tampered))

    // Wrong fileId or wrong chunk index must fail AAD binding.
    await assert.rejects(() => decryptChunk(fk, 'file-b', i, i === lengths.length - 1, sealed))
    await assert.rejects(() => decryptChunk(fk, 'file-a', i + 1, i === lengths.length - 1, sealed))
  }
})

test('invariant: concurrent fileKeyFor calls on fresh MK never race or wipe cache', async () => {
  clearDerivedKeys()
  const mk = generateMasterKey()
  const items = await Promise.all(
    Array.from({ length: 40 }, async (_, index) => {
      const id = `item-${index}`
      const fk = generateFileKey()
      const wrapped = await wrapFileKey(fk, mk, id)
      return { id, fk, wrapped }
    }),
  )

  const resolved = await Promise.all(items.map((entry) => fileKeyFor(mk, entry.id, entry.wrapped)))
  for (let i = 0; i < items.length; i += 1) {
    assert.deepEqual(resolved[i], items[i].fk)
  }
  clearDerivedKeys()
})

test('property: non-JSON 429 and 5xx platform responses always classify cleanly', () => {
  assert.equal(classifyPlatformResponse(429, 'text/html'), 'platform_limited')
  assert.equal(classifyPlatformResponse(429, null), 'platform_limited')

  for (const status of [500, 502, 503, 504, 522]) {
    assert.equal(classifyPlatformResponse(status, 'text/html'), 'platform_unavailable')
  }

  assert.equal(classifyPlatformResponse(429, 'application/json; charset=utf-8'), null)
  assert.equal(classifyPlatformResponse(503, 'application/json'), null)
})
