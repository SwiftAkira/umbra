/** The "add this device" page: shows the code from the QR code, and where to get the app */
import "@fontsource-variable/bricolage-grotesque/standard.css";
import "@fontsource-variable/jetbrains-mono";
import "./base.css";
import "./checkout.css";
import { detectOs, readLinkCode } from "./link-params";

const code = readLinkCode(location.hash);
const codeEl = document.getElementById("code")!;
const status = document.getElementById("status")!;
if (code) {
  codeEl.textContent = code;
  codeEl.hidden = false;
} else {
  status.textContent = "This link has no code in it. On the phone or computer that's signed in, tap Add a phone or computer again.";
}

// The download for this device first
const os = detectOs(navigator.userAgent);
const cards = [...document.querySelectorAll<HTMLAnchorElement>(".dl__card")];
const mine = cards.find((c) => c.dataset.os === os);
if (mine) {
  mine.classList.add("is-mine");
  mine.parentElement!.prepend(mine);
}
