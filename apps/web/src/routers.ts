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

export const ROUTERS: RouterGuide[] = [OTHER];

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
