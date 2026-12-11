import { requestJson } from './client.ts'
import { FilesRequestError, type DriveItem } from './files.ts'

export type TrashItem = DriveItem & {
  deleted_at: string
  expires_at: string
  parent_name: string | null
  item_count?: number
}

type TrashResponse = {
  items?: TrashItem[]
  item?: DriveItem
  purged?: number | boolean
  remaining?: number
  error?: string
}

const requestTrash = (path: string, init?: RequestInit) =>
  requestJson<TrashResponse, FilesRequestError>(path, (s, c) => new FilesRequestError(s, c), init)

export async function listTrash(): Promise<TrashItem[]> {
  const payload = await requestTrash('/api/trash')
  if (!Array.isArray(payload.items)) throw new FilesRequestError(500, 'invalid_response')
  return payload.items
}

export async function restoreTrashItem(id: string): Promise<DriveItem> {
  const payload = await requestTrash(`/api/trash/${encodeURIComponent(id)}/restore`, { method: 'POST' })
  if (!payload.item) throw new FilesRequestError(500, 'invalid_response')
  return payload.item
}

export async function purgeTrashItem(
  id: string,
  onProgress?: (purged: number) => void,
): Promise<{ purged: number; remaining: number; error?: string }> {
  let purged = 0
  let remaining = 0
  let error: string | undefined
  for (let round = 0; round < 200; round += 1) {
    const payload = await requestTrash(`/api/trash/${encodeURIComponent(id)}`, { method: 'DELETE' })
    if (payload.purged === true) {
      onProgress?.(1)
      return { purged: 1, remaining: 0 }
    }
    if (typeof payload.purged !== 'number' || typeof payload.remaining !== 'number') {
      throw new FilesRequestError(500, 'invalid_response')
    }
    purged += payload.purged
    remaining = payload.remaining
    onProgress?.(purged)
    if (typeof payload.error === 'string') {
      error = payload.error
      break
    }
    if (remaining <= 0 || payload.purged === 0) break
  }
  return error ? { purged, remaining, error } : { purged, remaining }
}

export async function emptyTrash(): Promise<{ purged: number; remaining: number; error?: string }> {
  let purged = 0
  let remaining = 0
  let error: string | undefined
  for (let round = 0; round < 20; round += 1) {
    const payload = await requestTrash('/api/trash', { method: 'DELETE' })
    if (typeof payload.purged !== 'number' || typeof payload.remaining !== 'number') {
      throw new FilesRequestError(500, 'invalid_response')
    }
    purged += payload.purged
    remaining = payload.remaining
    if (typeof payload.error === 'string') {
      error = payload.error
      break
    }
    if (remaining <= 0 || payload.purged === 0) break
  }
  return error ? { purged, remaining, error } : { purged, remaining }
}
