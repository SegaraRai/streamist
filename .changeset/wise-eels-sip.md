---
"@streamist/api": patch
"@streamist/native": patch
---

The token endpoint accepts DPoP proofs (RFC 9449), and the Windows and Android apps sign each token exchange and renewal with a non-exportable device key kept in the platform's keystore: a copied refresh token cannot be renewed without that key. Existing sign-ins bind on their next renewal, and clients that send no proof work as before.
