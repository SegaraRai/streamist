-- The attachment an upload becomes once it is complete, as JSON: its ID, album and name. NULL for
-- the files of an import and for images.
ALTER TABLE uploads ADD COLUMN attachment TEXT;
