CREATE TABLE community_assembly_threads (
  thread_id TEXT PRIMARY KEY CHECK (length(trim(thread_id)) > 0 AND length(thread_id) <= 80),
  command_key TEXT NOT NULL UNIQUE CHECK (length(trim(command_key)) > 0 AND length(command_key) <= 280),
  request_digest TEXT NOT NULL CHECK (length(request_digest) = 64),
  title TEXT NOT NULL CHECK (length(trim(title)) > 0 AND length(title) <= 160),
  summary TEXT NOT NULL CHECK (length(trim(summary)) > 0 AND length(summary) <= 2000),
  status TEXT NOT NULL CHECK (status IN ('open', 'archived')),
  created_by TEXT NOT NULL CHECK (length(trim(created_by)) > 0 AND length(created_by) <= 160),
  created_at TEXT NOT NULL CHECK (length(created_at) > 0 AND length(created_at) <= 40),
  updated_at TEXT NOT NULL CHECK (length(updated_at) > 0 AND length(updated_at) <= 40),
  revision INTEGER NOT NULL CHECK (revision >= 1)
) STRICT;

CREATE INDEX community_assembly_threads_by_updated
  ON community_assembly_threads (status, updated_at DESC, thread_id ASC);

CREATE TABLE community_assembly_replies (
  reply_id TEXT PRIMARY KEY CHECK (length(trim(reply_id)) > 0 AND length(reply_id) <= 80),
  thread_id TEXT NOT NULL CHECK (length(trim(thread_id)) > 0 AND length(thread_id) <= 80),
  command_key TEXT NOT NULL UNIQUE CHECK (length(trim(command_key)) > 0 AND length(command_key) <= 280),
  request_digest TEXT NOT NULL CHECK (length(request_digest) = 64),
  body TEXT NOT NULL CHECK (length(trim(body)) > 0 AND length(body) <= 2000),
  created_by TEXT NOT NULL CHECK (length(trim(created_by)) > 0 AND length(created_by) <= 160),
  created_at TEXT NOT NULL CHECK (length(created_at) > 0 AND length(created_at) <= 40),
  FOREIGN KEY (thread_id) REFERENCES community_assembly_threads (thread_id)
) STRICT;

CREATE INDEX community_assembly_replies_by_thread
  ON community_assembly_replies (thread_id, created_at ASC, reply_id ASC);
