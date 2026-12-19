ALTER TABLE match_read_cursors
  ADD COLUMN filter_key TEXT NOT NULL DEFAULT '[null,null]';

CREATE INDEX match_read_cursors_by_filter_boundary
  ON match_read_cursors(view_id, view_revision, filter_key, last_date_sort_key, last_match_id);
