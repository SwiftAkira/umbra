/**
 * Share links for one device on one server, in exactly the shape the server installer
 * prints (apps/server/install.sh, links_for), so the app imports them like any other:
 * Stealth (REALITY + Vision), Stealth+ (XHTTP + REALITY), Turbo (Hysteria2 + Salamander),
 * Turbo Hop when the server answers on a port range, and Relay (XHTTP + TLS through a CDN)
 * once the server has a relay and the API has given it a CDN name.
 */
import type { Device, Server } from "./store.ts";

const enc = encodeURIComponent;

export function shareLinks(server: Server, device: Pick<Device, "uuid" | "hy2Password">): string[] {
  const host = server.host.includes(":") ? `[${server.host}]` : server.host;
  const at = `${host}:${server.port}`;
  const reality = `sni=${enc(server.realitySni)}&fp=chrome&pbk=${enc(server.realityPbk)}&sid=${enc(server.realitySid)}`;
  const hy2 = `sni=${enc(server.realitySni)}&obfs=salamander&obfs-password=${enc(server.hy2Obfs)}&insecure=1&pinSHA256=${enc(server.hy2Pin)}`;
  const label = (method: string) => enc(`${server.name} · ${method}`);
  const links = [
    `vless://${device.uuid}@${at}?type=tcp&security=reality&encryption=none&flow=xtls-rprx-vision&${reality}&spx=%2F#${label("Stealth")}`,
    `vless://${device.uuid}@${at}?type=xhttp&security=reality&encryption=none&path=${enc(server.xhttpPath)}&mode=auto&${reality}#${label("Stealth+")}`,
    `hysteria2://${device.hy2Password}@${at}/?${hy2}#${label("Turbo")}`,
  ];
  if (server.hopPorts) links.push(`hysteria2://${device.hy2Password}@${at}/?${hy2}&mport=${enc(server.hopPorts)}#${label("Turbo Hop")}`);
  if (server.cdn && server.cdnPort && server.cdnPath) {
    const name = server.cdn.host;
    links.push(
      `vless://${device.uuid}@${name}:${server.cdnPort}?type=xhttp&security=tls&encryption=none&path=${enc(server.cdnPath)}&host=${name}&mode=packet-up&sni=${name}&fp=chrome&alpn=h2%2Chttp%2F1.1#${label("Relay")}`,
    );
  }
  return links;
}
