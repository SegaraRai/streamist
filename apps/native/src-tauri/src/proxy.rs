//! The proxy that is set in Windows. reqwest reads it, but takes `https=host:port`, the proxy for
//! HTTPS, for one that is itself reached by TLS (hyper-util 0.1.22), so nothing would connect.

use reqwest::{ClientBuilder, NoProxy, Proxy};
use windows_registry::CURRENT_USER;

const SETTINGS: &str = r"Software\Microsoft\Windows\CurrentVersion\Internet Settings";

/// Names the proxy for HTTPS where Windows has one for each protocol. The environment variables
/// go first, as they do in reqwest.
pub fn with_https_proxy(client: ClientBuilder) -> ClientBuilder {
    let named = ["HTTPS_PROXY", "ALL_PROXY"]
        .iter()
        .any(|name| std::env::var_os(name).is_some_and(|value| !value.is_empty()));
    match (named, https_proxy()) {
        (false, Some(proxy)) => client.proxy(proxy),
        _ => client,
    }
}

fn https_proxy() -> Option<Proxy> {
    let settings = CURRENT_USER.open(SETTINGS).ok()?;
    if settings.get_u32("ProxyEnable").ok()? == 0 {
        return None;
    }
    let address = https_address(&settings.get_string("ProxyServer").ok()?)?;
    let except = settings.get_string("ProxyOverride").unwrap_or_default();
    let proxy = Proxy::https(address).ok()?;
    Some(proxy.no_proxy(NoProxy::from_string(&exceptions(&except))))
}

/// The address in `http=host:port;https=host:port`. The proxy speaks HTTP unless it says otherwise.
fn https_address(servers: &str) -> Option<String> {
    let address = servers
        .split(';')
        .find_map(|server| server.trim().strip_prefix("https="))?;
    Some(if address.contains("://") {
        address.to_owned()
    } else {
        format!("http://{address}")
    })
}

/// `192.168.*;*.example.com` as reqwest takes it: `192.168.0.0/16,example.com`.
fn exceptions(except: &str) -> String {
    let entry = |entry: &str| {
        let fixed: Vec<_> = entry.split('.').take_while(|part| *part != "*").collect();
        let count = fixed.len();
        if entry.ends_with(".*")
            && (1..4).contains(&count)
            && fixed.iter().all(|part| part.parse::<u8>().is_ok())
        {
            format!(
                "{}{}/{}",
                fixed.join("."),
                ".0".repeat(4 - count),
                count * 8
            )
        } else {
            entry.trim_start_matches("*.").to_owned()
        }
    };
    let entries: Vec<_> = except.split(';').map(str::trim).map(entry).collect();
    entries.join(",")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_proxy_for_https_speaks_http() {
        let address = |servers| https_address(servers);
        assert_eq!(
            address("http=10.0.0.1:80; https=10.0.0.1:8080").as_deref(),
            Some("http://10.0.0.1:8080")
        );
        assert_eq!(
            address("https=https://proxy.example:8443").as_deref(),
            Some("https://proxy.example:8443")
        );
        // reqwest reads these well.
        assert_eq!(address("10.0.0.1:8080"), None);
        assert_eq!(address("http=10.0.0.1:80"), None);
    }

    #[test]
    fn exceptions_become_networks_and_domains() {
        assert_eq!(
            exceptions("127.*; 10.*.*.*;192.168.1.*;192.168.1.7;*.example.com;home.arpa;<local>"),
            "127.0.0.0/8,10.0.0.0/8,192.168.1.0/24,192.168.1.7,example.com,home.arpa,<local>"
        );
    }
}
