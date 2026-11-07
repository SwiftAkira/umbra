/**
 * Port forwarding, router by router. Text is trusted (written here), so it may
 * hold simple markup; {ip} becomes the server address the visitor typed in.
 */

export interface RouterGuide {
  id: string;
  name: string;
  /** Name on the picker, if it differs */
  label?: string;
  /** Small line under the name on the picker, e.g. the models it covers */
  covers: string;
  /** Router page addresses to try, first one most likely */
  urls: string[];
  /** Where the login password is */
  login: string;
  /** Steps to reach the form and save the rule */
  forward: string[];
  /** The form, as the router labels it: [label, value]. One card per rule. */
  forms: { title: string; fields: [string, string][] }[];
  /** Steps to keep the server on the same local address */
  reserve: string[];
  /** Things that trip people up on this router */
  notes?: string[];
  /** The maker's own help pages */
  help: { label: string; url: string }[];
}

const OTHER: RouterGuide = {
  id: "other",
  name: "router",
  label: "Something else",
  covers: "Any other brand",
  urls: ["192.168.1.1", "192.168.0.1", "192.168.1.254", "10.0.0.1"],
  login:
    "One of these usually opens it. The address and password are almost always on a sticker on the router. Still lost? Search for <i>“your router's model” port forwarding</i>.",
  forward: [
    "Look for <b>Port forwarding</b>. Often it's under <i>Advanced</i>, <i>Network</i> or <i>Security</i>, and some routers call it <i>Virtual server</i>, <i>NAT</i>, <i>Port mapping</i> or <i>Applications &amp; Gaming</i>.",
    "Add a rule like this one, then save. If the protocol can't be <i>Both</i> / <i>TCP/UDP</i>, add two rules: one for TCP and one for UDP.",
  ],
  forms: [
    {
      title: "Port forwarding · new rule",
      fields: [
        ["Name", "umbra"],
        ["Protocol", "Both (TCP + UDP)"],
        ["External port", "443"],
        ["Internal IP", "{ip}"],
        ["Internal port", "443"],
      ],
    },
  ],
  reserve: [
    "Look for <b>DHCP reservation</b> (also called <i>Static lease</i>, <i>Address reservation</i> or <i>Fixed IP</i>), usually under <i>LAN</i> or <i>Network</i>.",
    "Pick the server from the list of devices, or add {ip} with the server's MAC address, and save.",
  ],
  help: [{ label: "portforward.com has screenshots for most models", url: "https://portforward.com/router.htm" }],
};

// Brand-name routers are often plugged into a box from the internet provider
const BEHIND_A_BOX =
  "Is this router plugged into a modem or box from your internet provider? Then that box blocks the way first: put it in <b>bridge mode</b> (ask your provider), or forward TCP and UDP 443 on that box too, to this router's own address.";

const ASUS: RouterGuide = {
  id: "asus",
  name: "ASUS",
  covers: "RT, ROG and ZenWiFi",
  urls: ["www.asusrouter.com", "192.168.50.1"],
  login:
    "Log in with the username and password you made when you first set up the router. On some models the default is printed on a sticker underneath.",
  forward: [
    "Go to <b>Advanced Settings → WAN</b> and open the <b>Virtual Server / Port Forwarding</b> tab.",
    "Switch <b>Enable Port Forwarding</b> to <b>ON</b> (it's off by default), then click <b>Add profile</b>.",
    "Fill it in like this and click <b>OK</b>. <i>BOTH</i> means TCP and UDP, so one rule is enough.",
  ],
  forms: [
    {
      title: "Virtual Server / Port Forwarding · Add profile",
      fields: [
        ["Service Name", "umbra"],
        ["Protocol", "BOTH"],
        ["External Port", "443"],
        ["Internal Port", "443"],
        ["Internal IP Address", "{ip}"],
        ["Source IP", "leave empty"],
      ],
    },
  ],
  reserve: [
    "Go to <b>Advanced Settings → LAN</b>, open the <b>DHCP Server</b> tab and set <b>Enable Manual Assignment</b> to <b>Yes</b>.",
    "In the list below it, pick the server under <b>Client Name (MAC Address)</b>, check the <b>IP Address</b> is {ip}, click <b>+</b>, then <b>Apply</b>.",
  ],
  notes: [
    "Using <b>AiCloud</b>? It also uses port 443 by default. Turn it off, or change <i>AiCloud Web access port</i> under <i>AiCloud 2.0 → Settings</i>.",
    "Newer ASUS routers hand out <b>192.168.50.x</b> addresses, so your server's IP probably starts with 192.168.50.",
    BEHIND_A_BOX,
  ],
  help: [
    { label: "ASUS: port forwarding", url: "https://www.asus.com/support/faq/1037906/" },
    { label: "ASUS: reserve an IP", url: "https://www.asus.com/us/support/faq/1000906/" },
  ],
};

const NETGEAR: RouterGuide = {
  id: "netgear",
  name: "NETGEAR",
  covers: "Nighthawk and Orbi",
  urls: ["www.routerlogin.net", "orbilogin.com"],
  login:
    "Username <b>admin</b>, and the password you chose when you first set it up (older models: <i>password</i>). Do this in the browser: the Nighthawk and Orbi apps don't have it.",
  forward: [
    "Go to <b>ADVANCED → Advanced Setup → Port Forwarding / Port Triggering</b>.",
    "Keep <b>Port Forwarding</b> selected and click <b>Add Custom Service</b>.",
    "Fill it in like this and click <b>Apply</b>. <i>TCP/UDP</i> covers both, so one rule is enough.",
  ],
  forms: [
    {
      title: "Port Forwarding · Add Custom Service",
      fields: [
        ["Service Name", "umbra"],
        ["Service Type", "TCP/UDP"],
        ["External Starting Port", "443"],
        ["External Ending Port", "443"],
        ["Use the same port range for Internal port", "✓ ticked"],
        ["Internal IP address", "{ip}"],
      ],
    },
  ],
  reserve: [
    "Go to <b>ADVANCED → Setup → LAN Setup</b>, and under <b>Address Reservation</b> click <b>Add</b>.",
    "Tick the server in the list (or type {ip}, its MAC address and a name), then click <b>Apply</b>.",
    "Restart the server so it picks up the reserved address: <code>sudo reboot</code>.",
  ],
  notes: [
    "On an <b>Orbi</b> the menus are the same; log in at orbilogin.com.",
    "If the router is in <b>AP mode</b> (another router does the routing), forward the port on that other router instead.",
    BEHIND_A_BOX,
  ],
  help: [
    { label: "NETGEAR: port forwarding", url: "https://kb.netgear.com/24290/" },
    { label: "NETGEAR: reserve an IP", url: "https://kb.netgear.com/25722/" },
  ],
};

export const ROUTERS: RouterGuide[] = [ASUS, NETGEAR, OTHER];

const fillIp = (s: string) => s.replaceAll("{ip}", '<span class="fill" data-fill="ip"></span>');

/** The panel for one router */
export function renderRouter(r: RouterGuide): string {
  const urls = r.urls
    .map((u) => `<a class="chip-link" href="${u.startsWith("http") ? u : `http://${u}`}" target="_blank" rel="noopener">${u.replace(/^https?:\/\//, "")}</a>`)
    .join("");
  const forms = r.forms
    .map(
      (f, i) => `
      <div class="rform" aria-label="${r.forms.length > 1 ? `Rule ${i + 1}: ` : ""}what to fill in">
        <div class="rform__bar"><span>${f.title}</span>${r.forms.length > 1 ? `<i>Rule ${i + 1} of ${r.forms.length}</i>` : ""}</div>
        <dl>${f.fields.map(([k, v]) => `<div><dt>${k}</dt><dd>${fillIp(v)}</dd></div>`).join("")}</dl>
      </div>`,
    )
    .join("");
  const list = (items: string[]) => `<ol class="sub">${items.map((s) => `<li>${fillIp(s)}</li>`).join("")}</ol>`;
  return `
    <div class="rpanel__part">
      <h3><span>A</span>Open your ${r.name} page</h3>
      <p>In a browser on a computer at home, go to <span class="chips chips--inline">${urls}</span></p>
      <p>${r.login}</p>
    </div>
    <div class="rpanel__part">
      <h3><span>B</span>Forward port 443 to your server</h3>
      ${list(r.forward)}
      <div class="rforms${r.forms.length > 1 ? " rforms--two" : ""}">${forms}</div>
    </div>
    <div class="rpanel__part">
      <h3><span>C</span>Keep the server on <span class="fill" data-fill="ip"></span></h3>
      ${list(r.reserve)}
    </div>
    ${r.notes?.length ? `<div class="note warn rpanel__notes"><b>Good to know on a ${r.name}</b><ul class="must">${r.notes.map((n) => `<li>${fillIp(n)}</li>`).join("")}</ul></div>` : ""}
    <p class="rpanel__help">Stuck on a screen that looks different? ${r.help
      .map((h) => `<a href="${h.url}" target="_blank" rel="noopener">${h.label} ↗</a>`)
      .join(" · ")}</p>`;
}
