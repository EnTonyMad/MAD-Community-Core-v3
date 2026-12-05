CREATE TABLE event_receipts (
  event_id TEXT NOT NULL,
  handler_id TEXT NOT NULL,
  payload_checksum TEXT NOT NULL,
  completed_at TEXT NOT NULL,
  PRIMARY KEY (event_id, handler_id)
);
