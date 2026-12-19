DELETE FROM playback_tickets
WHERE expires_at <= :now;
