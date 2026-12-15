-- The text encoding a CUE sheet upload is read in, as the person importing it confirmed. NULL
-- means it is detected from the bytes.
ALTER TABLE uploads ADD COLUMN text_encoding TEXT;
