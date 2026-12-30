DELETE FROM playback_tickets
WHERE ticket = :ticket AND expires_at > :now
RETURNING credential;
