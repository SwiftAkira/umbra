/**
 * Restarting into an update disconnects the VPN first (so the computer's proxy
 * settings never point at an app that isn't running). This remembers to connect
 * again once the new version has started.
 */
const KEY = "umbra.reconnectAfterUpdate";

export function rememberToReconnect() {
  try {
    localStorage.setItem(KEY, String(Date.now()));
  } catch {
    /* not fatal: the user can reconnect by hand */
  }
}

/** True once, right after restarting into an update while connected (within 10 minutes) */
export function takeReconnect(): boolean {
  try {
    const at = Number(localStorage.getItem(KEY));
    localStorage.removeItem(KEY);
    return at > 0 && Date.now() - at < 10 * 60_000;
  } catch {
    return false;
  }
}
