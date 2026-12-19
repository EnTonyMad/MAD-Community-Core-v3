CREATE INDEX match_read_cursors_by_boundary
  ON match_read_cursors(view_id, view_revision, last_date_sort_key, last_match_id);
