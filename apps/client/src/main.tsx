import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
// Bricolage Grotesque (SIL OFL) – one family for headings, numbers and UI, with optical sizes
import "@fontsource-variable/bricolage-grotesque/standard.css";
import "@fontsource-variable/jetbrains-mono";
import "./styles/global.css";
import { App } from "./App";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
