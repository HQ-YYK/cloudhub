import assert from 'node:assert/strict'
import { test } from 'node:test'
import { MAX_PBKDF2_ITERATIONS, PASSWORD_ITERATIONS } from './auth.ts'
import type { AuthEnv } from './cloudflare-env.ts'
import { GoogleDriveStore } from './google-drive-store.ts'
import { clearAccessTokenCache, getAccessToken } from './google-oauth.ts'
import { allowsInlineContentType, INLINE_CONTENT_SECURITY_POLICY } from './http.ts'
import { encryptSecret } from './secret-box.ts'
import type { StorageAccount, StorageRepository } from './storage-repository.ts'

function makeStorageRepo(account: StorageAccount): StorageRepository {
  return {
    getAccount: async (id) => (id === account.id ? account : null),
    listAccounts: async () => [account],
    listAccountsWithStats: async () => [],
    countAccounts: async () => 1,
    findAccountByEmail: async () => null,
    createAccount: async () => { throw new Error('unused') },
    updateAccountTokens: async () => null,
    setAccountStatus: async () => null,
    setAccountReauth: async () => undefined,
    setAccountQuota: async () => undefined,
    deleteAccount: async () => undefined,
    countFilesByAccount: async () => 0,
    pendingBytesByAccount: async () => 0,
    findUserFolder: async () => null,
    setUserFolderIfEmpty: async () => true,
    deleteExpiredOAuthStates: async () => undefined,
    createOAuthState: async () => undefined,
    consumeOAuthState: async () => null,
    findAdminUserById: async () => null,
  }
}

test('invariant: server PBKDF2 iterations never exceed Cloudflare Workers 100k limit', () => {
  assert.ok(PASSWORD_ITERATIONS <= 100_000)
  assert.ok(MAX_PBKDF2_ITERATIONS <= 100_000)
  assert.ok(PASSWORD_ITERATIONS <= MAX_PBKDF2_ITERATIONS)
})

test('property: dangerous or malformed MIME types are never allowed inline', () => {
  const forbidden = [
    'text/html',
    'TEXT/HTML',
    'text/html; charset=utf-8',
    'image/svg+xml',
    'image/svg+xml; charset=utf-8',
    'application/xhtml+xml',
    'application/xml',
    'text/xml',
    'application/javascript',
    'text/javascript',
    'image/png, text/html',
    'image/png\r\nContent-Type: text/html',
    'image/png\ntext/html',
    '',
    null,
    undefined,
  ]
  for (const mime of forbidden) {
    assert.equal(allowsInlineContentType(mime), false, `expected ${String(mime)} to be rejected`)
  }
  assert.equal(allowsInlineContentType('image/png; charset=binary'), true)
  assert.equal(allowsInlineContentType('application/pdf'), true)
  assert.ok(INLINE_CONTENT_SECURITY_POLICY.includes('sandbox'))
})

test('invariant: GoogleDriveStore.get(range) makes exactly 1 Drive request (no redundant head)', async () => {
  clearAccessTokenCache()
  const keyBytes = new Uint8Array(32).fill(7)
  const keyBase64 = btoa(String.fromCharCode(...keyBytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
  const encrypted = await encryptSecret('refresh-token-1', keyBase64)

  const repo = makeStorageRepo({
    id: 1,
    google_email: 'a@example.com',
    refresh_token_ciphertext: encrypted.ciphertext,
    refresh_token_iv: encrypted.iv,
    root_folder_id: 'root-1',
    connected_by: 'admin-1',
    status: 'active',
    quota_total: null,
    quota_used: null,
    quota_checked_at: null,
    created_at: '2030-01-01T00:00:00.000Z',
    updated_at: '2030-01-01T00:00:00.000Z',
  })

  const env = {
    GOOGLE_CLIENT_ID: 'cid',
    GOOGLE_CLIENT_SECRET: 'csec',
    STORAGE_ENCRYPTION_KEY: keyBase64,
  } as AuthEnv

  const urls: string[] = []
  const fetchImpl: typeof fetch = async (input) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
    urls.push(url)
    if (url.includes('oauth2.googleapis.com/token')) {
      return new Response(JSON.stringify({ access_token: 'tok-1', expires_in: 3600 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }
    return new Response(new Uint8Array([1, 2, 3, 4]), {
      status: 206,
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Range': 'bytes 0-3/100',
      },
    })
  }

  const store = new GoogleDriveStore(env, repo, 1, fetchImpl)
  const obj = await store.get('drive-id-1', { start: 0, end: 3 })
  assert.equal(obj.sizeBytes, 4)
  assert.deepEqual(obj.range, { start: 0, end: 3, total: 100 })
  const driveCalls = urls.filter((u) => u.includes('googleapis.com/drive/'))
  assert.equal(driveCalls.length, 1, `expected 1 Drive call, got ${driveCalls.join(', ')}`)
  assert.ok(driveCalls[0].includes('alt=media'))
  clearAccessTokenCache()
})

test('invariant: concurrent getAccessToken on cold isolate deduplicates to 1 OAuth call', async () => {
  clearAccessTokenCache()
  const keyBytes = new Uint8Array(32).fill(9)
  const keyBase64 = btoa(String.fromCharCode(...keyBytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
  const encrypted = await encryptSecret('refresh-token-2', keyBase64)

  let tokenCalls = 0
  const repo = makeStorageRepo({
    id: 2,
    google_email: 'b@example.com',
    refresh_token_ciphertext: encrypted.ciphertext,
    refresh_token_iv: encrypted.iv,
    root_folder_id: 'root-2',
    connected_by: 'admin-1',
    status: 'active',
    quota_total: null,
    quota_used: null,
    quota_checked_at: null,
    created_at: '2030-01-01T00:00:00.000Z',
    updated_at: '2030-01-01T00:00:00.000Z',
  })

  const env = {
    GOOGLE_CLIENT_ID: 'cid',
    GOOGLE_CLIENT_SECRET: 'csec',
    STORAGE_ENCRYPTION_KEY: keyBase64,
  } as AuthEnv

  const fetchImpl: typeof fetch = async () => {
    tokenCalls += 1
    await new Promise((resolve) => setTimeout(resolve, 20))
    return new Response(JSON.stringify({ access_token: 'dedup-tok', expires_in: 3600 }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  }

  const tokens = await Promise.all([
    getAccessToken(env, repo, 2, fetchImpl),
    getAccessToken(env, repo, 2, fetchImpl),
    getAccessToken(env, repo, 2, fetchImpl),
    getAccessToken(env, repo, 2, fetchImpl),
  ])
  assert.deepEqual(tokens, ['dedup-tok', 'dedup-tok', 'dedup-tok', 'dedup-tok'])
  assert.equal(tokenCalls, 1)
  clearAccessTokenCache()
})
