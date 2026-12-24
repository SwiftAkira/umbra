//! A last look at the Xray config before it's run, on this side of the webview.
//!
//! The UI builds the config (@umbra/xray-config), and server links from anywhere end up in it.
//! Xray runs with the user's rights, and as root in whole-device mode, so a config must not be
//! able to make it write or read files, take remote control of the core, or open the proxy to
//! the network when that wasn't asked for. None of this is anything the UI's own configs do.

use serde_json::{Map, Value};

use crate::models::TunnelMode;

/// Settings that name a file Xray writes (TLS key logs) or reads (certificates)
const FILE_SETTINGS: &[&str] = &["masterkeylog", "certificates", "certificatefile", "keyfile"];
/// Whole sections the app never uses: remote control of the core, and reverse tunnels into this device
const FORBIDDEN_SECTIONS: &[&str] = &["api", "reverse"];
/// The only ways into the core the app's configs have (packages/xray-config, buildInbounds)
const INBOUND_PROTOCOLS: &[&str] = &["socks", "http", "tun"];
const LOG_LEVELS: &[&str] = &["debug", "info", "warning", "error", "none"];

/// The config to hand to Xray: the one given, with logging to files switched off, or the reason
/// it is refused.
pub fn checked_config(config: &str, mode: TunnelMode) -> Result<String, String> {
    let mut root: Value = serde_json::from_str(config).map_err(|e| format!("The configuration isn't valid JSON: {e}"))?;
    let obj = root.as_object_mut().ok_or("The configuration isn't a JSON object")?;

    scan_names(obj)?;
    for (name, _) in obj.iter() {
        if FORBIDDEN_SECTIONS.contains(&name.to_ascii_lowercase().as_str()) {
            return Err(format!("The configuration has a \"{name}\" section, which Umbra doesn't use"));
        }
    }

    // A reference to an existing Stealth+ proxy, never another config or
    // handler. Match in builder order so duplicate tags cannot be supplied.
    if let Some(plan) = named(obj, "umbraAdaptive") {
        let mut proxies = sections(obj, "outbounds").enumerate();
        let tags = plan.as_array().ok_or("Invalid adaptive connection selection")?;
        if tags.is_empty() || !tags.iter().all(|tag| {
            proxies.any(|(i, o)| tag == &o["tag"] && o["tag"] == format!("proxy-{i}") && supports_adaptive(o))
        }) {
            return Err("Invalid adaptive connection selection".into());
        }
    }

    if let Some(priority) = named(obj, "umbraPriority") {
        if priority.as_bool() != Some(true)
            || named(obj, "umbraAdaptive") != Some(&serde_json::json!(["proxy-0"])) {
            return Err("Invalid traffic priority selection".into());
        }
    }
    if let Some(bond) = named(obj, "umbraBond") {
        if bond.as_bool() != Some(true) || named(obj, "umbraAdaptive") != Some(&serde_json::json!(["proxy-0"])) {
            return Err("Invalid bonding selection".into());
        }
    }

    // Logs go to the app (stdout), never to a file: only the level is taken from the config
    let level = named(obj, "log")
        .and_then(|l| l.as_object())
        .and_then(|l| named(l, "loglevel"))
        .and_then(Value::as_str)
        .map(str::to_ascii_lowercase)
        .filter(|l| LOG_LEVELS.contains(&l.as_str()))
        .unwrap_or_else(|| "warning".into());
    obj.retain(|k, _| !k.eq_ignore_ascii_case("log"));
    obj.insert("log".into(), serde_json::json!({ "loglevel": level, "access": "none" }));

    for inbound in sections(obj, "inbounds") {
        let inbound = inbound.as_object().ok_or("An inbound isn't a JSON object")?;
        let protocol = named(inbound, "protocol").and_then(Value::as_str).unwrap_or("").to_ascii_lowercase();
        if !INBOUND_PROTOCOLS.contains(&protocol.as_str()) {
            return Err(format!("The configuration has a \"{protocol}\" inbound, which Umbra doesn't use"));
        }
        if named(inbound, "streamSettings").is_some() {
            return Err("An inbound has transport settings, which Umbra doesn't use".into());
        }
        match named(inbound, "listen") {
            None | Some(Value::Null) => {}
            Some(Value::String(a)) if a == "127.0.0.1" || a == "::1" => {}
            // "Allow devices on my network" exists for the local proxy only
            Some(Value::String(a)) if a == "0.0.0.0" && mode == TunnelMode::Proxy && protocol != "tun" => {}
            Some(other) => return Err(format!("An inbound listens on {other}, which isn't this computer")),
        }
    }

    if let Some(metrics) = named(obj, "metrics") {
        let local = metrics
            .as_object()
            .and_then(|m| named(m, "listen"))
            .and_then(Value::as_str)
            .is_some_and(|l| l.starts_with("127.0.0.1:"));
        if !local {
            return Err("The traffic counters must listen on this computer only".into());
        }
    }

    serde_json::to_string(&root).map_err(|e| e.to_string())
}

fn supports_adaptive(proxy: &Value) -> bool {
    let stream = &proxy["streamSettings"];
    let xhttp = &stream["xhttpSettings"];
    proxy["protocol"] == "vless"
        && proxy["settings"]["encryption"] == "none"
        && stream["network"] == "xhttp"
        && stream["security"] == "reality"
        && xhttp.is_object()
        && xhttp.get("extra").is_none()
        && xhttp.get("downloadSettings").is_none()
        && xhttp.get("mode").map_or(true, |m| m == "auto" || m == "stream-one")
}

/// A setting by name the way Xray finds it: without regard to case
fn named<'a>(obj: &'a Map<String, Value>, name: &str) -> Option<&'a Value> {
    obj.iter().find(|(k, _)| k.eq_ignore_ascii_case(name)).map(|(_, v)| v)
}

/// Every entry of every array under that name
fn sections<'a>(obj: &'a Map<String, Value>, name: &'a str) -> impl Iterator<Item = &'a Value> {
    obj.iter()
        .filter(move |(k, _)| k.eq_ignore_ascii_case(name))
        .flat_map(|(_, v)| v.as_array().map(Vec::as_slice).unwrap_or_default())
}

/// Refuses file settings anywhere in the config. Xray (Go) matches names without regard to case
/// and folds a few non-ASCII letters onto ASCII ones, so names that aren't plain ASCII are
/// refused too (no real setting has one), and so is the same name twice in different case.
fn scan_names(obj: &Map<String, Value>) -> Result<(), String> {
    let mut seen = std::collections::HashSet::new();
    for (name, value) in obj {
        if !name.is_ascii() {
            return Err("The configuration has a setting name that isn't plain text".into());
        }
        // "log" next to "LOG": Xray would read both into one setting, so which one counts is unclear
        if !seen.insert(name.to_ascii_lowercase()) {
            return Err(format!("The configuration has \"{name}\" twice"));
        }
        if FILE_SETTINGS.contains(&name.to_ascii_lowercase().as_str()) {
            return Err(format!("The configuration sets \"{name}\", a file on this computer, which a server link must not do"));
        }
        scan_value(value)?;
    }
    Ok(())
}

fn scan_value(value: &Value) -> Result<(), String> {
    match value {
        Value::Object(o) => scan_names(o),
        Value::Array(a) => a.iter().try_for_each(scan_value),
        _ => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    /// What @umbra/xray-config builds (the parts that matter here)
    fn base(mode: TunnelMode) -> Value {
        let mut inbounds = vec![json!({ "tag": "socks-in", "protocol": "socks", "listen": "127.0.0.1", "port": 10808,
            "settings": { "udp": true, "auth": "noauth" }, "sniffing": { "enabled": true } })];
        if mode == TunnelMode::Proxy {
            inbounds.push(json!({ "tag": "http-in", "protocol": "http", "listen": "127.0.0.1", "port": 10809, "settings": {} }));
        } else {
            inbounds.insert(0, json!({ "tag": "tun-in", "protocol": "tun", "settings": { "mtu": 1500, "gateway": ["172.19.0.1/30"] } }));
        }
        json!({
            "log": { "loglevel": "info", "access": "none" },
            "dns": { "servers": ["https://1.1.1.1/dns-query"] },
            "inbounds": inbounds,
            "outbounds": [
                { "tag": "proxy-0", "protocol": "vless", "settings": { "address": "203.0.113.5", "port": 443, "id": "x" },
                  "streamSettings": { "network": "xhttp", "security": "reality",
                    "realitySettings": { "serverName": "www.example.com", "password": "k", "shortId": "ab" },
                    "xhttpSettings": { "path": "/p", "extra": { "xPaddingBytes": "100-200", "downloadSettings": { "address": "203.0.113.6" } } },
                    "sockopt": { "domainStrategy": "UseIPv4v6" } } },
                { "tag": "direct", "protocol": "freedom", "settings": {} },
                { "tag": "block", "protocol": "blackhole", "settings": {} }
            ],
            "routing": { "domainStrategy": "IPIfNonMatch", "rules": [] },
            "stats": {},
            "policy": { "levels": { "0": { "handshake": 6 } } },
            "metrics": { "tag": "metrics", "listen": "127.0.0.1:10813" },
            "observatory": { "subjectSelector": ["proxy-"] }
        })
    }

    fn check(v: &Value, mode: TunnelMode) -> Result<Value, String> {
        checked_config(&v.to_string(), mode).map(|s| serde_json::from_str(&s).unwrap())
    }

    #[test]
    fn adaptive_connections_can_only_reference_an_existing_standard_stealth_plus_proxy() {
        let mut cfg = base(TunnelMode::Tun);
        cfg["outbounds"][0]["settings"]["encryption"] = json!("none");
        cfg["umbraAdaptive"] = json!(["proxy-0"]);
        assert!(check(&cfg, TunnelMode::Tun).is_err()); // custom XHTTP extra
        for mode in ["packet-up", "stream-up", "other"] {
            cfg["outbounds"][0]["streamSettings"]["xhttpSettings"] = json!({"mode":mode});
            assert!(check(&cfg, TunnelMode::Tun).is_err());
        }
        for mode in ["auto", "stream-one"] {
            cfg["outbounds"][0]["streamSettings"]["xhttpSettings"] = json!({"mode":mode});
            assert!(check(&cfg, TunnelMode::Tun).is_ok());
        }
        cfg["outbounds"][0]["streamSettings"]["xhttpSettings"] = json!({"path":"/p"});
        assert!(check(&cfg, TunnelMode::Tun).is_ok());
        cfg["umbraPriority"] = json!(true);
        assert!(check(&cfg, TunnelMode::Tun).is_ok());
        cfg["umbraBond"] = json!(true);
        assert!(check(&cfg, TunnelMode::Tun).is_ok());
        cfg["umbraAdaptive"] = json!(["direct"]);
        assert!(check(&cfg, TunnelMode::Tun).is_err());
        cfg["umbraAdaptive"] = json!(["proxy-0"]);
        cfg["umbraPriority"] = json!("true");
        cfg.as_object_mut().unwrap().remove("umbraBond");
        assert!(check(&cfg, TunnelMode::Tun).is_err());
        cfg.as_object_mut().unwrap().remove("umbraPriority");
        cfg["umbraBond"] = json!(true);
        assert!(check(&cfg, TunnelMode::Tun).is_ok());
        cfg["umbraBond"] = json!({"port": 42});
        assert!(check(&cfg, TunnelMode::Tun).is_err());
        cfg.as_object_mut().unwrap().remove("umbraBond");
        for plan in [json!({}), json!([]), json!(["direct"]), json!(["proxy-9"]),
                     json!(["proxy-0","proxy-0"]), json!([{"tag":"proxy-0"}])] {
            cfg["umbraAdaptive"] = plan;
            assert!(check(&cfg, TunnelMode::Tun).is_err());
        }
    }

    #[test]
    fn the_apps_own_configs_pass_unchanged_but_for_the_log() {
        for mode in [TunnelMode::Proxy, TunnelMode::Tun] {
            let cfg = base(mode);
            let out = check(&cfg, mode).unwrap();
            assert_eq!(out["log"], json!({ "loglevel": "info", "access": "none" }));
            assert_eq!(out["outbounds"], cfg["outbounds"]);
            assert_eq!(out["inbounds"], cfg["inbounds"]);
            assert_eq!(out["metrics"], cfg["metrics"]);
        }
    }

    /// Real configs from the app's builder, every kind of server link in them (kept in step by
    /// apps/client/src/lib/engine/native-guard.test.ts)
    #[test]
    fn what_the_config_builder_makes_passes() {
        let built: Vec<Value> = serde_json::from_str(include_str!("fixtures/built-configs.json")).unwrap();
        assert!(built.len() >= 6);
        for (i, entry) in built.iter().enumerate() {
            let mode = if entry["mode"] == "tun" { TunnelMode::Tun } else { TunnelMode::Proxy };
            let cfg = &entry["config"];
            let out = check(cfg, mode).unwrap_or_else(|e| panic!("config {i} was refused: {e}"));
            // Nothing but the log section is touched
            for section in ["dns", "inbounds", "outbounds", "routing", "stats", "policy", "metrics", "observatory", "umbraAdaptive"] {
                assert_eq!(out.get(section), cfg.get(section), "config {i}, {section}");
            }
            assert_eq!(out["log"]["loglevel"], cfg["log"]["loglevel"]);
            assert_eq!(out.as_object().unwrap().len(), cfg.as_object().unwrap().len());
        }
    }

    #[test]
    fn logs_never_go_to_a_file() {
        let mut cfg = base(TunnelMode::Tun);
        cfg["log"] = json!({ "loglevel": "debug", "access": "/etc/cron.d/umbra", "error": "/root/.bashrc", "dnsLog": true });
        let out = check(&cfg, TunnelMode::Tun).unwrap();
        assert_eq!(out["log"], json!({ "loglevel": "debug", "access": "none" }));
        assert!(!out.to_string().contains("/etc/") && !out.to_string().contains("/root/"));

        // "LOG" would reach Xray's log settings as well
        cfg = base(TunnelMode::Tun);
        cfg["LOG"] = json!({ "access": "/etc/ld.so.preload" });
        assert!(check(&cfg, TunnelMode::Tun).is_err());
        cfg = base(TunnelMode::Tun);
        cfg.as_object_mut().unwrap().remove("log");
        cfg["Log"] = json!({ "loglevel": "error", "access": "/etc/ld.so.preload" });
        assert_eq!(check(&cfg, TunnelMode::Tun).unwrap()["log"], json!({ "loglevel": "error", "access": "none" }));

        cfg = base(TunnelMode::Tun);
        cfg["log"] = json!({ "loglevel": "everything" });
        assert_eq!(check(&cfg, TunnelMode::Tun).unwrap()["log"]["loglevel"], "warning");
    }

    #[test]
    fn file_settings_are_refused_wherever_they_are() {
        let hide = |name: &str| {
            let mut cfg = base(TunnelMode::Tun);
            cfg["outbounds"][0]["streamSettings"]["xhttpSettings"]["extra"]["downloadSettings"]["tlsSettings"] = json!({ name: "/tmp/x" });
            check(&cfg, TunnelMode::Tun)
        };
        for name in ["masterKeyLog", "MASTERKEYLOG", "certificateFile", "keyFile", "certificates", "ma\u{17f}terKeyLog"] {
            assert!(hide(name).is_err(), "{name}");
        }
        assert!(hide("serverName").is_ok());
    }

    #[test]
    fn remote_control_and_other_ways_in_are_refused() {
        let mut cfg = base(TunnelMode::Proxy);
        cfg["api"] = json!({ "tag": "api", "services": ["HandlerService"] });
        assert!(check(&cfg, TunnelMode::Proxy).is_err());

        cfg = base(TunnelMode::Proxy);
        cfg["Reverse"] = json!({ "bridges": [] });
        assert!(check(&cfg, TunnelMode::Proxy).is_err());

        cfg = base(TunnelMode::Proxy);
        cfg["inbounds"].as_array_mut().unwrap().push(json!({ "protocol": "dokodemo-door", "listen": "127.0.0.1", "port": 1 }));
        assert!(check(&cfg, TunnelMode::Proxy).is_err());

        cfg = base(TunnelMode::Proxy);
        cfg["inbounds"][0]["streamSettings"] = json!({ "security": "tls" });
        assert!(check(&cfg, TunnelMode::Proxy).is_err());

        cfg = base(TunnelMode::Proxy);
        cfg["metrics"]["listen"] = json!("0.0.0.0:10813");
        assert!(check(&cfg, TunnelMode::Proxy).is_err());

        assert!(checked_config("[]", TunnelMode::Proxy).is_err());
        assert!(checked_config("not json", TunnelMode::Proxy).is_err());
    }

    #[test]
    fn the_proxy_opens_to_the_network_only_in_proxy_mode() {
        let lan = |mode| {
            let mut cfg = base(mode);
            let last = cfg["inbounds"].as_array().unwrap().len() - 1;
            cfg["inbounds"][last]["listen"] = json!("0.0.0.0");
            check(&cfg, mode)
        };
        assert!(lan(TunnelMode::Proxy).is_ok());
        assert!(lan(TunnelMode::Tun).is_err());

        let mut cfg = base(TunnelMode::Proxy);
        cfg["inbounds"][0]["listen"] = json!("/tmp/umbra.sock");
        assert!(check(&cfg, TunnelMode::Proxy).is_err());
        cfg["inbounds"][0]["listen"] = json!("192.168.1.20");
        assert!(check(&cfg, TunnelMode::Proxy).is_err());
    }
}
