CREATE TRIGGER match_read_state_participation_insert AFTER INSERT ON match_participations
BEGIN
  UPDATE match_read_state SET revision = revision + 1 WHERE view_id = 'canonical-match-list-v1';
END;

CREATE TRIGGER match_read_state_participation_update AFTER UPDATE ON match_participations
WHEN OLD.match_id IS NOT NEW.match_id OR OLD.person_id IS NOT NEW.person_id
BEGIN
  UPDATE match_read_state SET revision = revision + 1 WHERE view_id = 'canonical-match-list-v1';
END;

CREATE TRIGGER match_read_state_participation_delete AFTER DELETE ON match_participations
BEGIN
  UPDATE match_read_state SET revision = revision + 1 WHERE view_id = 'canonical-match-list-v1';
END;
