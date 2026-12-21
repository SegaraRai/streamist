-- DPoP (RFC 9449): the JWK thumbprint of the key a grant's refresh tokens are bound to, NULL for a
-- grant whose client sent no proof. Renewing a bound grant needs a proof from that key.
ALTER TABLE oauth_grants ADD COLUMN dpop_jkt TEXT;
