import type { ProxyProfile } from "./types";

export interface ProfileDescription {
  /** Short friendly label shown in the UI, e.g. "Stealth" */
  label: string;
  /** One-line explanation for curious users */
  hint: string;
  /** Technical summary for the details view */
  technical: string;
}

/**
 * Friendly names for protocol stacks – people shouldn't need to know what
 * "VLESS + REALITY + XTLS Vision" means to pick a server.
 */
export function describeProfile(p: ProxyProfile): ProfileDescription {
  const t = p.transport.network;
  const sec = p.security.type;
  const tech = [
    p.protocol.toUpperCase(),
    sec === "reality" ? "REALITY" : sec === "tls" ? "TLS" : null,
    t === "raw" ? (p.flow ? "Vision" : "TCP") : t.toUpperCase(),
  ]
    .filter(Boolean)
    .join(" · ");

  if (p.protocol === "hysteria2")
    return { label: "Turbo", hint: "Fast UDP connection – great on slow or lossy networks", technical: `HYSTERIA2${p.hysteria?.obfsPassword ? " · Salamander" : ""}${p.hysteria?.hopPorts ? " · Port hopping" : ""}` };
  if (sec === "reality" && t === "raw")
    return { label: "Stealth", hint: "Looks like a normal visit to a big website", technical: tech };
  if (sec === "reality")
    return { label: "Stealth+", hint: "Disguised connection over HTTP – a good backup", technical: tech };
  if (sec === "tls" && (t === "xhttp" || t === "ws" || t === "grpc" || t === "httpupgrade"))
    return { label: "Relay", hint: "Can travel through a CDN – survives when server IPs are blocked", technical: tech };
  if (sec === "tls") return { label: "Secure", hint: "Encrypted TLS connection", technical: tech };
  if (p.protocol === "shadowsocks")
    return { label: "Light", hint: "Lightweight encrypted connection", technical: `SHADOWSOCKS · ${p.method}` };
  return { label: "Basic", hint: "Unencrypted transport – easily detected", technical: tech };
}
