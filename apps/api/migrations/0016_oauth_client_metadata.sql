-- Client ID Metadata Documents: what an MCP client identified by an HTTPS URL says about itself,
-- as last fetched from that URL and validated. A row is reused until it expires, and after that
-- only while the document cannot be fetched.
CREATE TABLE oauth_client_metadata (
  client_id TEXT PRIMARY KEY,
  -- The name the document claims, or NULL; screens show the URL's host beside it.
  client_name TEXT,
  -- A JSON array of the redirect URIs it registers, all HTTPS or loopback HTTP.
  redirect_uris TEXT NOT NULL,
  fetched_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
