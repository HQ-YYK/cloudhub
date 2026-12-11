import { getAuthenticatedUser } from './auth.ts'
import type { AuthRepository } from './auth-repository.ts'
import type { DriveFolderClient } from './drive-folders.ts'
import { isValidEncName, isValidNameKey } from './e2ee-files.ts'
import {
  FileRepositoryConflictError,
  type MoveRepository,
  type TrashRepository,
  type UploadRepository,
} from './file-repository.ts'
import {
  publicFileRecord,
  validateFileId,
} from './file-service.ts'
import type { StorageRepository } from './storage-repository.ts'

export type MoveErrorCode =
  | 'unauthorized'
  | 'password_change_required'
  | 'invalid_request'
  | 'invalid_name'
  | 'not_found'
  | 'conflict'
  | 'legacy_file'
  | 'invalid_move'
  | 'not_ready'
  | 'storage_unavailable'
  | 'storage_not_connected'

export class MoveServiceError extends Error {
  readonly code: MoveErrorCode

  constructor(code: MoveErrorCode, options?: ErrorOptions) {
    super(code, options)
    this.name = 'MoveServiceError'
    this.code = code
  }
}

export interface MoveDriveClient extends DriveFolderClient {
  updateFile(id: string, patch: { name?: string; addParents?: string; removeParents?: string }): Promise<void>
  getParents(id: string): Promise<string[]>
}

export interface MovePatch {
  encName?: unknown
  nameKey?: unknown
  parentId?: unknown
}

export interface MoveServiceDeps {
  authRepository: AuthRepository
  fileRepository: MoveRepository & UploadRepository & TrashRepository
  storageRepository: StorageRepository
  driveClient: MoveDriveClient
  now?: () => Date
}

export function createMoveService(deps: MoveServiceDeps) {
  const now = deps.now ?? (() => new Date())

  async function patch(request: Request, fileId: string, body: MovePatch) {
    const user = await getAuthenticatedUser(deps.authRepository, request)
    if (!user) throw new MoveServiceError('unauthorized')
    if (user.mustChangePassword) throw new MoveServiceError('password_change_required')

    let validatedId: string
    try {
      validatedId = validateFileId(fileId)
    } catch {
      throw new MoveServiceError('invalid_request')
    }

    const record = await deps.fileRepository.findItem(user.id, validatedId)
    if (!record) throw new MoveServiceError('not_found')
    if (record.kind === 'file' && record.storage_status !== 'ready') {
      throw new MoveServiceError('not_ready')
    }

    let name = record.name
    let nameKey = record.name_key
    let enc = record.enc ?? 0
    const nameChanged = body.encName !== undefined
    if (nameChanged) {
      if (record.kind === 'file' && (record.enc ?? 0) === 0) {
        throw new MoveServiceError('legacy_file')
      }
      if (!isValidEncName(body.encName) || !isValidNameKey(body.nameKey)) {
        throw new MoveServiceError('invalid_request')
      }
      name = body.encName
      nameKey = body.nameKey
      enc = 1
    }

    let parentId = record.parent_id
    if (body.parentId !== undefined) {
      if (body.parentId === null) {
        parentId = null
      } else if (typeof body.parentId === 'string') {
        try {
          validateFileId(body.parentId)
        } catch {
          throw new MoveServiceError('invalid_request')
        }
        parentId = body.parentId
      } else {
        throw new MoveServiceError('invalid_request')
      }
    }

    const parentChanged = parentId !== record.parent_id

    if (!nameChanged && !parentChanged) {
      return publicFileRecord(record)
    }

    if (parentChanged && parentId !== null) {
      const parent = await deps.fileRepository.findItem(user.id, parentId)
      if (!parent || parent.kind !== 'directory') throw new MoveServiceError('not_found')
    }

    if (record.kind === 'directory' && parentChanged && parentId !== null) {
      const wouldCycle = await deps.fileRepository.isDescendantOrSelf(user.id, record.id, parentId)
      if (wouldCycle) throw new MoveServiceError('invalid_move')
    }

    const slotUnchanged = nameKey === record.name_key && parentId === record.parent_id
    if (!slotUnchanged) {
      const conflict = await deps.fileRepository.hasActiveNameConflict(user.id, parentId, nameKey)
      if (conflict) throw new MoveServiceError('conflict')
    }

    const updatedAt = now().toISOString()
    try {
      const updated = await deps.fileRepository.updateNameAndParent(
        user.id,
        record.id,
        name,
        nameKey,
        parentId,
        enc,
        record.wrapped_key ?? null,
        updatedAt,
      )
      if (!updated) throw new MoveServiceError('not_found')
      return publicFileRecord(updated)
    } catch (error) {
      if (error instanceof MoveServiceError) throw error
      if (error instanceof FileRepositoryConflictError) {
        throw new MoveServiceError('conflict', { cause: error })
      }
      throw new MoveServiceError('storage_unavailable', { cause: error })
    }
  }

  return { patch }
}
