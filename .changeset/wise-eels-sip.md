---
"@streamist/api": patch
"@streamist/native": patch
---

The token endpoint accepts DPoP proofs (RFC 9449), and the Windows and Android apps sign each token exchange and renewal with a non-exportable device key kept in the platform's keystore: a copied refresh token cannot be renewed without that key. Clients that send no proof, such as the CLI, work as before.
