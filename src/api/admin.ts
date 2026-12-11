import { requestJson } from './client.ts'

export type AdminUser = {
  id: string
  username: string
  role: 'admin' | 'user'
  disabled: 0 | 1
  must_change_password: 0 | 1
  created_at: string
  updated_at: string
}

export type StorageAccountStatus = 'active' | 'readonly' | 'reauth'

export type StorageAccount = {
  id: number
  googleEmail: string
  status: StorageAccountStatus
  quotaTotal: number | null
  quotaUsed: number | null
  quotaCheckedAt: string | null
  fileCount: number
  bytesStored: number
  createdAt: string
}

type AdminResponse = {
  users?: AdminUser[]
  user?: AdminUser
  accounts?: StorageAccount[]
  url?: string
  ok?: boolean
  error?: string
}

export class AdminRequestError extends Error {
  readonly status: number
  readonly code: string

  constructor(status: number, code: string) {
    super(code)
    this.name = 'AdminRequestError'
    this.status = status
    this.code = code
  }
}

const requestAdmin = (path: string, init?: RequestInit) =>
  requestJson<AdminResponse, AdminRequestError>(path, (s, c) => new AdminRequestError(s, c), init)

export async function listUsers(): Promise<AdminUser[]> {
  const payload = await requestAdmin('/api/admin/users')
  if (!Array.isArray(payload.users)) throw new AdminRequestError(500, 'invalid_response')
  return payload.users
}

export async function createUser(username: string, kdfSalt: string, authKey: string): Promise<AdminUser> {
  const payload = await requestAdmin('/api/admin/users', {
    method: 'POST',
    body: JSON.stringify({ username, kdfSalt, authKey }),
  })
  if (!payload.user) throw new AdminRequestError(500, 'invalid_response')
  return payload.user
}

export async function setUserDisabled(id: string, disabled: boolean): Promise<AdminUser> {
  const payload = await requestAdmin(`/api/admin/users/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify({ disabled }),
  })
  if (!payload.user) throw new AdminRequestError(500, 'invalid_response')
  return payload.user
}

export async function resetUserPassword(id: string, kdfSalt: string, authKey: string): Promise<AdminUser> {
  const payload = await requestAdmin(`/api/admin/users/${encodeURIComponent(id)}/password`, {
    method: 'POST',
    body: JSON.stringify({ kdfSalt, authKey }),
  })
  if (!payload.user) throw new AdminRequestError(500, 'invalid_response')
  return payload.user
}

export async function resetUserTotp(id: string): Promise<void> {
  await requestAdmin(`/api/admin/users/${encodeURIComponent(id)}/totp/reset`, { method: 'POST' })
}

export async function listStorageAccounts(): Promise<StorageAccount[]> {
  const payload = await requestAdmin('/api/admin/storage')
  if (!Array.isArray(payload.accounts)) throw new AdminRequestError(500, 'invalid_response')
  return payload.accounts
}

export async function connectStorageAccount(): Promise<string> {
  const payload = await requestAdmin('/api/admin/storage/connect', { method: 'POST' })
  if (typeof payload.url !== 'string') throw new AdminRequestError(500, 'invalid_response')
  return payload.url
}

export async function setStorageAccountStatus(id: number, status: 'active' | 'readonly'): Promise<void> {
  await requestAdmin(`/api/admin/storage/${id}/status`, {
    method: 'POST',
    body: JSON.stringify({ status }),
  })
}

export async function refreshStorageAccount(id: number): Promise<void> {
  await requestAdmin(`/api/admin/storage/${id}/refresh`, { method: 'POST' })
}

export async function removeStorageAccount(id: number): Promise<void> {
  await requestAdmin(`/api/admin/storage/${id}`, { method: 'DELETE' })
}
