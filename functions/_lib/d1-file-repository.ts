import type { D1Database } from '@cloudflare/workers-types'
import { FILE_RECORD_COLUMNS } from './e2ee-files.ts'
import {
  FileRepositoryConflictError,
  FileRepositoryIdConflictError,
  type FileRecord,
  type FileRepository,
  type MoveRepository,
  type NewDirectory,
  type NewPendingFile,
  type TrashRepository,
  type UploadRepository,
} from './file-repository.ts'
import { isActiveNameConflict, isIdConflict } from './d1-conflicts.ts'
import { createD1TrashQueries } from './d1-trash-queries.ts'
import { createD1UploadQueries } from './d1-upload-queries.ts'

export function createD1FileRepository(db: D1Database): FileRepository & UploadRepository & TrashRepository & MoveRepository {
  return {
    async listChildren(ownerId, parentId) {
      return db.prepare(`
        SELECT ${FILE_RECORD_COLUMNS}
        FROM files
        WHERE owner_id = ?
          AND parent_id IS ?
          AND deleted_at IS NULL
        ORDER BY id ASC
      `).bind(ownerId, parentId).all<FileRecord>().then((result) => result.results)
    },

    async listVisibleChildren(ownerId, parentId) {
      const statement = parentId === null
        ? db.prepare(`
          SELECT ${FILE_RECORD_COLUMNS}
          FROM files
          WHERE owner_id = ?
            AND parent_id IS NULL
            AND deleted_at IS NULL
            AND (kind = 'directory' OR storage_status = 'ready')
          ORDER BY id ASC
        `).bind(ownerId)
        : db.prepare(`
          SELECT ${FILE_RECORD_COLUMNS}
          FROM files
          WHERE owner_id = ?
            AND parent_id = ?
            AND deleted_at IS NULL
            AND (kind = 'directory' OR storage_status = 'ready')
          ORDER BY id ASC
        `).bind(ownerId, parentId)
      return statement.all<FileRecord>().then((result) => result.results)
    },

    async findDirectory(ownerId, id) {
      return db.prepare(`
        SELECT ${FILE_RECORD_COLUMNS}
        FROM files
        WHERE id = ?
          AND owner_id = ?
          AND kind = 'directory'
          AND deleted_at IS NULL
        LIMIT 1
      `).bind(id, ownerId).first<FileRecord>()
    },

    async createDirectory(input: NewDirectory) {
      let created: FileRecord | null
      try {
        created = await db.prepare(`
          INSERT INTO files (
            id, owner_id, parent_id, kind, name, name_key, object_key,
            size_bytes, mime_type, created_at, updated_at, deleted_at, storage_status,
            enc, wrapped_key
          ) VALUES (?, ?, ?, 'directory', ?, ?, NULL, NULL, NULL, ?, ?, NULL, 'ready', ?, NULL)
          RETURNING ${FILE_RECORD_COLUMNS}
        `).bind(
          input.id,
          input.ownerId,
          input.parentId,
          input.name,
          input.nameKey,
          input.createdAt,
          input.updatedAt,
          input.enc,
        ).first<FileRecord>()
      } catch (error) {
        if (isIdConflict(error)) throw new FileRepositoryIdConflictError()
        if (isActiveNameConflict(error)) throw new FileRepositoryConflictError()
        throw error
      }
      if (!created) throw new Error('created_file_not_found')
      return created
    },

    async findFile(ownerId, id) {
      return db.prepare(`
        SELECT ${FILE_RECORD_COLUMNS}
        FROM files
        WHERE id = ?
          AND owner_id = ?
          AND kind = 'file'
          AND deleted_at IS NULL
        LIMIT 1
      `).bind(id, ownerId).first<FileRecord>()
    },

    async createPendingFile(input: NewPendingFile) {
      let created: FileRecord | null
      try {
        created = await db.prepare(`
          INSERT INTO files (
            id, owner_id, parent_id, kind, name, name_key, object_key,
            size_bytes, mime_type, created_at, updated_at, deleted_at, storage_status,
            storage_account_id, enc, wrapped_key
          ) VALUES (?, ?, ?, 'file', ?, ?, ?, ?, ?, ?, ?, NULL, 'pending', ?, ?, ?)
          RETURNING ${FILE_RECORD_COLUMNS}
        `).bind(
          input.id,
          input.ownerId,
          input.parentId,
          input.name,
          input.nameKey,
          input.objectKey,
          input.sizeBytes,
          input.mimeType,
          input.createdAt,
          input.updatedAt,
          input.storageAccountId,
          input.enc,
          input.wrappedKey,
        ).first<FileRecord>()
      } catch (error) {
        if (isIdConflict(error)) throw new FileRepositoryIdConflictError()
        if (isActiveNameConflict(error)) throw new FileRepositoryConflictError()
        throw error
      }
      if (!created) throw new Error('created_file_not_found')
      return created
    },

    async updateFileStorageStatus(ownerId, id, from, to, updatedAt) {
      const updated = await db.prepare(`
        UPDATE files
        SET storage_status = ?, updated_at = ?
        WHERE id = ?
          AND owner_id = ?
          AND kind = 'file'
          AND storage_status = ?
          AND deleted_at IS NULL
        RETURNING ${FILE_RECORD_COLUMNS}
      `).bind(to, updatedAt, id, ownerId, from).first<FileRecord>()
      return updated ?? null
    },

    async softDeleteFile(ownerId, id, deletedAt, updatedAt) {
      const deleted = await db.prepare(`
        UPDATE files
        SET deleted_at = ?, updated_at = ?
        WHERE id = ?
          AND owner_id = ?
          AND kind = 'file'
          AND storage_status = 'deleting'
          AND deleted_at IS NULL
        RETURNING ${FILE_RECORD_COLUMNS}
      `).bind(deletedAt, updatedAt, id, ownerId).first<FileRecord>()
      return deleted ?? null
    },

    async findItem(ownerId, id) {
      return db.prepare(`
        SELECT ${FILE_RECORD_COLUMNS}
        FROM files
        WHERE id = ?
          AND owner_id = ?
          AND deleted_at IS NULL
        LIMIT 1
      `).bind(id, ownerId).first<FileRecord>()
    },

    async isDescendantOrSelf(ownerId, ancestorId, candidateId) {
      const row = await db.prepare(`
        WITH RECURSIVE ancestors(id, parent_id) AS (
          SELECT id, parent_id
          FROM files
          WHERE id = ?
            AND owner_id = ?
            AND deleted_at IS NULL
          UNION ALL
          SELECT files.id, files.parent_id
          FROM files
          JOIN ancestors ON files.id = ancestors.parent_id
          WHERE files.owner_id = ?
            AND files.deleted_at IS NULL
        )
        SELECT 1 AS one
        FROM ancestors
        WHERE id = ?
        LIMIT 1
      `).bind(candidateId, ownerId, ownerId, ancestorId).first<{ one: number }>()
      return row !== null
    },

    async updateNameAndParent(ownerId, id, name, nameKey, parentId, enc, wrappedKey, updatedAt) {
      let updated: FileRecord | null
      try {
        updated = await db.prepare(`
          UPDATE files
          SET name = ?, name_key = ?, parent_id = ?, enc = ?, wrapped_key = ?, updated_at = ?
          WHERE id = ?
            AND owner_id = ?
            AND deleted_at IS NULL
          RETURNING ${FILE_RECORD_COLUMNS}
        `).bind(name, nameKey, parentId, enc, wrappedKey, updatedAt, id, ownerId).first<FileRecord>()
      } catch (error) {
        if (isActiveNameConflict(error)) throw new FileRepositoryConflictError()
        throw error
      }
      return updated ?? null
    },

    async findUserFolder(userId) {
      return db.prepare(`
        SELECT id, username, drive_folder_id
        FROM users
        WHERE id = ?
        LIMIT 1
      `).bind(userId).first<{ id: string, username: string, drive_folder_id: string | null }>()
    },

    async setUserFolderIfEmpty(userId, folderId) {
      const result = await db.prepare(`
        UPDATE users
        SET drive_folder_id = ?
        WHERE id = ?
          AND drive_folder_id IS NULL
      `).bind(folderId, userId).run()
      return result.meta.changes === 1
    },

    async findDirectoryFolder(ownerId, id) {
      return db.prepare(`
        SELECT id, name, parent_id, drive_folder_id
        FROM files
        WHERE id = ?
          AND owner_id = ?
          AND kind = 'directory'
          AND deleted_at IS NULL
        LIMIT 1
      `).bind(id, ownerId).first<{ id: string, name: string, parent_id: string | null, drive_folder_id: string | null }>()
    },

    async setDirectoryFolderIfEmpty(ownerId, id, folderId) {
      const result = await db.prepare(`
        UPDATE files
        SET drive_folder_id = ?
        WHERE id = ?
          AND owner_id = ?
          AND kind = 'directory'
          AND drive_folder_id IS NULL
      `).bind(folderId, id, ownerId).run()
      return result.meta.changes === 1
    },

    ...createD1TrashQueries(db),
    ...createD1UploadQueries(db),
  }
}
