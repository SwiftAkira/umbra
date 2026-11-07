//! Points the operating system's proxy settings at the local Xray ports.
//! Every function is safe to call repeatedly.

use std::process::Command;

pub type Result<T> = std::result::Result<T, String>;

/// Addresses that must never go through the proxy
#[cfg_attr(windows, allow(dead_code))]
const BYPASS: &[&str] = &[
    "localhost",
    "127.0.0.1",
    "::1",
    "*.local",
    "10.0.0.0/8",
    "172.16.0.0/12",
    "192.168.0.0/16",
    "169.254.0.0/16",
];

#[allow(dead_code)]
fn run(cmd: &str, args: &[&str]) -> Result<String> {
    let mut c = Command::new(cmd);
    c.args(args);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        c.creation_flags(0x0800_0000);
    }
    let out = c.output().map_err(|e| format!("{cmd}: {e}"))?;
    if !out.status.success() {
        return Err(format!("{cmd} {}: {}", args.join(" "), String::from_utf8_lossy(&out.stderr).trim()));
    }
    Ok(String::from_utf8_lossy(&out.stdout).into_owned())
}

/* ------------------------------------------------------------------ */
/* macOS                                                              */
/* ------------------------------------------------------------------ */

#[cfg(target_os = "macos")]
fn services() -> Result<Vec<String>> {
    let out = run("/usr/sbin/networksetup", &["-listallnetworkservices"])?;
    Ok(out
        .lines()
        .skip(1) // "An asterisk (*) denotes that a network service is disabled."
        .filter(|l| !l.starts_with('*') && !l.trim().is_empty())
        .map(str::to_string)
        .collect())
}

#[cfg(target_os = "macos")]
pub fn set(http: u16, socks: u16) -> Result<()> {
    let ns = "/usr/sbin/networksetup";
    let (h, s) = (http.to_string(), socks.to_string());
    let mut any = false;
    for svc in services()? {
        let svc = svc.as_str();
        let ok = run(ns, &["-setwebproxy", svc, "127.0.0.1", &h]).is_ok()
            & run(ns, &["-setsecurewebproxy", svc, "127.0.0.1", &h]).is_ok()
            & run(ns, &["-setsocksfirewallproxy", svc, "127.0.0.1", &s]).is_ok();
        let mut bypass: Vec<&str> = vec!["-setproxybypassdomains", svc];
        bypass.extend_from_slice(BYPASS);
        let _ = run(ns, &bypass);
        any |= ok;
    }
    if any {
        Ok(())
    } else {
        Err("networksetup refused to change the proxy settings".into())
    }
}

#[cfg(target_os = "macos")]
pub fn unset() -> Result<()> {
    let ns = "/usr/sbin/networksetup";
    for svc in services()? {
        let svc = svc.as_str();
        let _ = run(ns, &["-setwebproxystate", svc, "off"]);
        let _ = run(ns, &["-setsecurewebproxystate", svc, "off"]);
        let _ = run(ns, &["-setsocksfirewallproxystate", svc, "off"]);
    }
    Ok(())
}

/* ------------------------------------------------------------------ */
/* Windows                                                            */
/* ------------------------------------------------------------------ */

#[cfg(windows)]
const INTERNET_SETTINGS: &str = r"Software\Microsoft\Windows\CurrentVersion\Internet Settings";

#[cfg(windows)]
fn notify_windows() {
    use windows_sys::Win32::Networking::WinInet::{
        InternetSetOptionW, INTERNET_OPTION_REFRESH, INTERNET_OPTION_SETTINGS_CHANGED,
    };
    // Tell WinINet-based apps (Edge, Chrome, …) to re-read the settings right away
    unsafe {
        InternetSetOptionW(std::ptr::null_mut(), INTERNET_OPTION_SETTINGS_CHANGED, std::ptr::null_mut(), 0);
        InternetSetOptionW(std::ptr::null_mut(), INTERNET_OPTION_REFRESH, std::ptr::null_mut(), 0);
    }
}

#[cfg(windows)]
pub fn set(http: u16, _socks: u16) -> Result<()> {
    use winreg::enums::{HKEY_CURRENT_USER, KEY_WRITE};
    use winreg::RegKey;
    let key = RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey_with_flags(INTERNET_SETTINGS, KEY_WRITE)
        .map_err(|e| e.to_string())?;
    let mut bypass: Vec<String> = vec!["localhost".into(), "127.*".into(), "10.*".into(), "192.168.*".into()];
    bypass.extend((16..=31).map(|i| format!("172.{i}.*")));
    bypass.push("<local>".into());
    key.set_value("ProxyServer", &format!("127.0.0.1:{http}")).map_err(|e| e.to_string())?;
    key.set_value("ProxyOverride", &bypass.join(";")).map_err(|e| e.to_string())?;
    key.set_value("ProxyEnable", &1u32).map_err(|e| e.to_string())?;
    notify_windows();
    Ok(())
}

#[cfg(windows)]
pub fn unset() -> Result<()> {
    use winreg::enums::{HKEY_CURRENT_USER, KEY_WRITE};
    use winreg::RegKey;
    let key = RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey_with_flags(INTERNET_SETTINGS, KEY_WRITE)
        .map_err(|e| e.to_string())?;
    key.set_value("ProxyEnable", &0u32).map_err(|e| e.to_string())?;
    notify_windows();
    Ok(())
}

/* ------------------------------------------------------------------ */
/* Linux (GNOME / anything that reads gsettings)                      */
/* ------------------------------------------------------------------ */

#[cfg(all(unix, not(target_os = "macos")))]
pub fn set(http: u16, socks: u16) -> Result<()> {
    let g = "gsettings";
    let (h, s) = (http.to_string(), socks.to_string());
    let ignore = format!(
        "[{}]",
        BYPASS.iter().map(|b| format!("'{b}'")).collect::<Vec<_>>().join(", ")
    );
    run(g, &["set", "org.gnome.system.proxy", "mode", "manual"])?;
    for (schema, port) in [("http", &h), ("https", &h), ("socks", &s)] {
        let schema = format!("org.gnome.system.proxy.{schema}");
        run(g, &["set", &schema, "host", "127.0.0.1"])?;
        run(g, &["set", &schema, "port", port])?;
    }
    run(g, &["set", "org.gnome.system.proxy", "ignore-hosts", &ignore])?;
    Ok(())
}

#[cfg(all(unix, not(target_os = "macos")))]
pub fn unset() -> Result<()> {
    // Not every desktop has gsettings – nothing to undo then
    let _ = run("gsettings", &["set", "org.gnome.system.proxy", "mode", "none"]);
    Ok(())
}
