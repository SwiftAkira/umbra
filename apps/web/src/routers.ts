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

const FRITZ: RouterGuide = {
  id: "fritz",
  name: "FRITZ!Box",
  covers: "AVM / FRITZ!",
  urls: ["fritz.box", "192.168.178.1"],
  login:
    "The password is on the label underneath the FRITZ!Box, next to <i>FRITZ!Box password</i> (unless you changed it).",
  forward: [
    "Go to <b>Internet → Permit Access</b> and open the <b>Port Sharing</b> tab.",
    "Click <b>Add Device for Sharing</b> and pick the server under <b>Device</b>. Not in the list? Choose <i>Enter the IP address manually</i> and type {ip}.",
    "Click <b>New Sharing</b>, choose <b>Port Sharing</b>, set <b>Application</b> to <b>Other application</b> and fill in rule 1. Make sure the sharing is switched on, then click <b>OK</b>.",
    "A FRITZ!Box can't do TCP and UDP in one rule, so click <b>New Sharing</b> again and fill in rule 2, the same but with <b>UDP</b>. Then click <b>Apply</b>.",
  ],
  forms: [
    {
      title: "New Sharing · Port Sharing",
      fields: [
        ["Application", "Other application"],
        ["Name", "umbra-tcp"],
        ["Protocol", "TCP"],
        ["Port to device", "443"],
        ["through port", "443"],
        ["Port requested externally (IPv4)", "443"],
      ],
    },
    {
      title: "New Sharing · Port Sharing",
      fields: [
        ["Application", "Other application"],
        ["Name", "umbra-udp"],
        ["Protocol", "UDP"],
        ["Port to device", "443"],
        ["through port", "443"],
        ["Port requested externally (IPv4)", "443"],
      ],
    },
  ],
  reserve: [
    "Go to <b>Home Network → Network</b>, open the <b>Network Connections</b> tab and click <b>✎</b> (Edit) next to the server.",
    "On the <b>Home Network</b> tab, tick <b>Assign permanent IPv4 address</b> (older FRITZ!OS: <i>Always assign this network device the same IPv4 address</i>), check it says {ip}, and click <b>Apply</b>.",
  ],
  notes: [
    "A yellow <b>!</b> next to <i>Port assigned externally</i> means 443 was already taken, usually by the FRITZ!Box itself. Check <i>Internet → Permit Access → FRITZ!Box Services → TCP port for HTTPS</i>: if it says 443, change it to another number, then delete and re-add the two umbra rules.",
    "Leave <i>Permit independent port sharing</i> off. Umbra doesn't need it.",
    "Port sharing needs a <b>public IPv4 address</b>. Some cable and fibre lines (called <i>DS-Lite</i>) don't have one: ask your provider for a full IPv4 address. <code>sudo umbra doctor</code> warns you about this.",
  ],
  help: [
    {
      label: "FRITZ!: port sharing",
      url: "https://uk.fritz.com/service/knowledge-base/dok/FRITZ-Box-7690/893_Configuring-static-port-sharing-in-the-FRITZ-Box/",
    },
    {
      label: "FRITZ!: same IP address every time",
      url: "https://uk.fritz.com/service/knowledge-base/dok/FRITZ-Box-7690/201_Configuring-FRITZ-Box-to-always-assign-the-same-IP-address-to-a-network-device/",
    },
  ],
};

const TPLINK: RouterGuide = {
  id: "tplink",
  name: "TP-Link",
  covers: "Archer and Deco",
  urls: ["tplinkwifi.net", "192.168.0.1"],
  login:
    "Log in with the password you chose when you first set it up (or your TP-Link ID). Very old models: <i>admin</i> / <i>admin</i>. Have a <b>Deco</b>? Use the Deco app instead: see below.",
  forward: [
    "Go to <b>Advanced → NAT Forwarding → Port Forwarding</b> and click <b>Add</b>. On some models it's called <b>Virtual Servers</b>, in the same menu.",
    "Fill it in like this, tick <b>Enable This Entry</b> and click <b>Save</b>. <i>ALL</i> covers TCP and UDP, so one rule is enough.",
  ],
  forms: [
    {
      title: "Port Forwarding · Add",
      fields: [
        ["Service Name", "umbra"],
        ["Device IP Address", "{ip}"],
        ["External Port", "443"],
        ["Internal Port", "443"],
        ["Protocol", "ALL"],
      ],
    },
  ],
  reserve: [
    "Go to <b>Advanced → Network → DHCP Server</b>, find <b>Address Reservation</b> and click <b>Add</b>.",
    "Enter the server's <b>MAC Address</b> (it's next to the server in the router's list of connected devices) and {ip} as the <b>IP Address</b>. Make sure it's enabled, then save.",
  ],
  notes: [
    "<b>Deco mesh:</b> in the Deco app, go to <i>More → Advanced → NAT Forwarding → Port Forwarding → +</i>, pick the server as <i>Internal IP</i> and enter 443 for both ports (if it asks for a protocol, choose all or both). To reserve its address: <i>More → Advanced → Address Reservation → +</i>.",
    "Leave <b>Remote Management</b> off (<i>Advanced → System → Administration</i>): when it's on, it can use port 443 itself.",
    "TP-Link routers hand out <b>192.168.0.x</b> addresses, so your server's IP probably starts with 192.168.0.",
    BEHIND_A_BOX,
  ],
  help: [
    { label: "TP-Link: port forwarding", url: "https://www.tp-link.com/us/support/faq/1379/" },
    { label: "reserve an IP", url: "https://www.tp-link.com/us/support/faq/1554/" },
    { label: "Deco port forwarding", url: "https://www.tp-link.com/us/support/faq/1797/" },
  ],
};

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

const ZIGGO: RouterGuide = {
  id: "ziggo",
  name: "Ziggo modem",
  label: "Ziggo",
  covers: "SmartWifi modem, Connectbox",
  urls: ["https://smartwifiweb.ziggo.nl", "192.168.178.1"],
  login:
    "Easiest is <b>SmartWifi web</b> (the first link): log in with your <i>Mijn Ziggo</i> e-mail and password, plus a code by text message. At home you can also use 192.168.178.1 with the password on the sticker underneath (<i>Settings password</i>); click past the browser's certificate warning. Pick one of the two and stick with it: rules made in one don't show up in the other. The pages are in Dutch, so the English is in brackets.",
  forward: [
    "Click <b>Port Forwarding</b> in the menu on the left, then <b>Nieuwe regel aanmaken</b> (create a new rule).",
    "Fill it in like this and click <b>Regel toevoegen</b> (add rule). The IP field only wants the <b>last number</b> of your server's address. <i>UDP/TCP</i> covers both, so it's one rule: don't add a second one, the modem refuses it as <i>Overlappende regel</i>.",
  ],
  forms: [
    {
      title: "Port Forwarding · Nieuwe regel",
      fields: [
        ["IP-adres", "{last}"],
        ["Lokale startpoort", "443"],
        ["Lokale eindpoort", "443"],
        ["Externe startpoort", "443"],
        ["Externe eindpoort", "443"],
        ["Protocol", "UDP/TCP"],
        ["Ingeschakeld", "Aan"],
      ],
    },
  ],
  reserve: [
    "Go to <b>Geavanceerde instellingen → DHCP</b> (advanced settings), scroll down to <b>Lijst IPv4 gereserveerd</b> (reserved list) and click <b>Apparaat toevoegen</b> (add device).",
    "Pick the server from the list (or type just the last number, {last}), click <b>Apparaat toevoegen</b>, then <b>Wijzigingen toepassen</b> (apply changes).",
  ],
  notes: [
    "Using the page at 192.168.178.1 instead? On a Connectbox it's <i>Geavanceerde instellingen → Beveiliging → Poort forwarding → Voeg nieuwe regel toe</i>, with the same ports and protocol <i>Alle</i> (all).",
    "Error <i>Overlappende regel</i> (overlapping rule)? Turn off UPnP (<i>Geavanceerde instellingen → UPnP</i>) and delete any rule it made for 443.",
    "No <i>Port Forwarding</i> menu? After a restart it can take about 30 minutes to appear. If it never does, check your public IP: one starting with 213.127 is an old DS-Lite connection without its own IPv4 address. Ask Ziggo to switch you to a regular one.",
    "Is the modem in <b>bridge mode</b> because you have your own router behind it? Then do this on your own router instead: pick its brand above.",
  ],
  help: [
    {
      label: "Ziggo Community: port forwarding",
      url: "https://community.vodafoneziggo.nl/t5/Producttips-Updates/Port-forwarding-op-het-SmartWifi-modem-voorheen-Connectbox/ba-p/653799",
    },
    { label: "Ziggo: logging in to your modem", url: "https://www.ziggo.nl/klantenservice/internet-wifi/modem-inloggen" },
  ],
};

const KPN: RouterGuide = {
  id: "kpn",
  name: "KPN Box",
  label: "KPN",
  covers: "KPN Box 12 and 14, Experia Box",
  urls: ["mijnmodem.kpn", "192.168.2.254"],
  login:
    "The user name <i>admin</i> is already filled in. The password is the <b>Admin password</b> on the sticker on the back (unless you changed it). The pages are in Dutch, so the English is in brackets.",
  forward: [
    "Click <b>Beveiliging</b> (security) in the menu on the left, then <b>Port forwarding</b> along the top. It opens on IPv4, which is the one you want.",
    "Choose <b>Nieuw</b> (new) as the service, fill it in like this and click <b>Opslaan</b> (save). <i>Both</i> covers TCP and UDP, so one rule is enough.",
  ],
  forms: [
    {
      title: "Port forwarding · Nieuw",
      fields: [
        ["Service", "Nieuw, named umbra"],
        ["Protocol", "Both"],
        ["Internet IP adres", "leave empty"],
        ["Internet poort nummer", "443"],
        ["Doel IP-adres", "{ip}"],
        ["Doel poort nummer", "443"],
      ],
    },
  ],
  reserve: [
    "Click <b>Thuisnetwerk</b> (home network) on the left, then <b>IP-adres reserveren</b> (reserve IP address) along the top.",
    "Pick the server in the drop-down: its IP and MAC address fill in by themselves. Check it says {ip}, then click <b>Toevoegen</b> (add).",
  ],
  notes: [
    "KPN boxes hand out <b>192.168.2.x</b> addresses, and the box itself is <b>192.168.2.254</b>, not .1. If you gave the server a fixed address by hand, its gateway has to be 192.168.2.254 or the forwarding quietly fails. Easier: let the box reserve the address, as in C.",
    "Rules stopped working after the box updated itself? KPN's advice is a factory reset, then adding the rules again.",
  ],
  help: [
    {
      label: "KPN: port forwarding",
      url: "https://community.kpn.com/kennisbank-modem-instellingen-171/modems-met-kpn-software-port-forward-instellen-upnp-aanzetten-593715",
    },
    {
      label: "KPN: reserve an IP",
      url: "https://community.kpn.com/kennisbank-modem-instellingen-171/modems-met-kpn-software-dhcp-binding-vast-ip-instellen-593711",
    },
  ],
};

export const ROUTERS: RouterGuide[] = [FRITZ, TPLINK, ASUS, NETGEAR, ZIGGO, KPN, OTHER];

const fillIp = (s: string) =>
  s
    .replaceAll("{ip}", '<span class="fill" data-fill="ip"></span>')
    .replaceAll("{last}", '<span class="fill" data-fill="last"></span>');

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
