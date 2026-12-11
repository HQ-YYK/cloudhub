import { BlobStoreError, type BlobHead, type BlobObject, type BlobPutInput, type BlobStore } from './blob-store.ts'
import type { AuthEnv } from './cloudflare-env.ts'
import { GoogleDriveClient } from './google-drive-client.ts'
import type { StorageRepository } from './storage-repository.ts'

export class GoogleDriveStore implements BlobStore {
  private readonly client: GoogleDriveClient
  private readonly accountId: number

  constructor(env: AuthEnv, repository: StorageRepository, accountId = 1, fetchImpl: typeof fetch = (input, init) => fetch(input, init)) {
    this.client = new GoogleDriveClient(env, repository, fetchImpl)
    this.accountId = accountId
  }

  private async mapResponseError(response: Response): Promise<never> {
    if (response.status === 404) throw new BlobStoreError('not_found', 'drive_object_not_found')
    throw new BlobStoreError('unavailable', 'google_drive_unavailable')
  }

  async head(id: string): Promise<BlobHead> {
    const response = await this.client.authorizedFetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(id)}?fields=id,size,mimeType,md5Checksum,trashed`,
      undefined,
      this.accountId,
    )
    if (response.status === 404) throw new BlobStoreError('not_found', 'drive_object_not_found')
    if (response.status === 401) await this.mapResponseError(response)
    if (!response.ok) await this.mapResponseError(response)
    const payload = await response.json() as {
      id?: string
      size?: string
      mimeType?: string
      md5Checksum?: string
      trashed?: boolean
    }
    if (payload.trashed === true) throw new BlobStoreError('not_found', 'drive_object_not_found')
    const sizeBytes = Number(payload.size)
    if (!payload.id || !Number.isSafeInteger(sizeBytes) || sizeBytes < 0) {
      throw new BlobStoreError('unavailable', 'google_drive_invalid_response')
    }
    return {
      objectKey: payload.id,
      sizeBytes,
      metadata: {},
      contentType: payload.mimeType ?? null,
      etag: payload.md5Checksum ?? '',
    }
  }

  async get(id: string, range?: { start: number; end: number }): Promise<BlobObject> {
    const response = range
      ? await this.client.authorizedFetch(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(id)}?alt=media`,
        { headers: { Range: `bytes=${range.start}-${range.end}` } },
        this.accountId,
      )
      : await this.client.authorizedFetch(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(id)}?alt=media`,
        undefined,
        this.accountId,
      )
    if (range && response.status !== 206) await this.mapResponseError(response)
    if (!response.ok) await this.mapResponseError(response)
    if (!response.body) throw new BlobStoreError('unavailable', 'google_drive_missing_body')

    const contentType = response.headers.get('Content-Type')
    const etag = response.headers.get('ETag') ?? ''
    if (range) {
      const contentRangeHeader = response.headers.get('Content-Range') ?? ''
      const totalMatch = /\/(\d+)$/.exec(contentRangeHeader)
      const total = totalMatch ? Number(totalMatch[1]) : range.end + 1
      return {
        objectKey: id,
        body: response.body,
        sizeBytes: range.end - range.start + 1,
        metadata: {},
        contentType,
        etag,
        range: { start: range.start, end: range.end, total },
      }
    }

    const lengthHeader = response.headers.get('Content-Length')
    let sizeBytes = lengthHeader !== null ? Number(lengthHeader) : Number.NaN
    if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 0) {
      const head = await this.head(id)
      sizeBytes = head.sizeBytes
    }
    return {
      objectKey: id,
      body: response.body,
      sizeBytes,
      metadata: {},
      contentType,
      etag,
    }
  }

  async delete(id: string): Promise<void> {
    const response = await this.client.authorizedFetch(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ trashed: true }),
      },
      this.accountId,
    )
    if (response.status === 404) return
    if (!response.ok) await this.mapResponseError(response)
  }

  async put(input: BlobPutInput): Promise<BlobHead> {
    void input
    throw new BlobStoreError('invalid_request', 'use_resumable_upload')
  }
}
