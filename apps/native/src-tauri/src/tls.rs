/// Trusts Mozilla's roots instead of asking Android, whose verifier rejects some valid stapled
/// OCSP responses. The app only talks to public HTTPS origins.
pub fn with_mozilla_roots(
    client: reqwest::ClientBuilder,
) -> Result<reqwest::ClientBuilder, reqwest::Error> {
    let roots = webpki_root_certs::TLS_SERVER_ROOT_CERTS
        .iter()
        .map(|certificate| reqwest::Certificate::from_der(certificate.as_ref()))
        .collect::<Result<Vec<_>, _>>()?;
    Ok(client.tls_certs_only(roots))
}
