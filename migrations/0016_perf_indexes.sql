-- Covering partial indexes for hot file listing and pending storage quota queries.
CREATE INDEX IF NOT EXISTS idx_files_visible_children
  ON files(owner_id, parent_id, id)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_files_pending_storage
  ON files(storage_account_id)
  WHERE storage_status = 'pending' AND deleted_at IS NULL;
