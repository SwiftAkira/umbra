import { AppWindow, Globe, Plus, Search, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Row, Sheet, Toggle } from "../components/ui";
import { engine, type InstalledApp } from "../lib/engine";
import { addSites, appsSummary, CHINESE_APPS, removeSite, sitesSummary, type SiteList } from "../lib/routing";
import { useSettings, type SettingsState } from "../store/settings";

type Apply = (patch: Partial<SettingsState>) => void;

/** A value as it matters to the tunnel: the order of a list doesn't */
const comparable = (v: unknown) => (Array.isArray(v) ? [...v].sort() : v);

/**
 * Lists are saved as they're edited, but applied (a reconnect, when connected) once, when the
 * sheet closes: picking five apps shouldn't restart the VPN five times. Leaving the app with the
 * sheet still open (Home, another app) applies them too, and so does the screen going away, so
 * the running tunnel never lags behind what Settings shows.
 */
function useCommitOnClose(apply: Apply, keys: (keyof SettingsState)[]) {
  const before = useRef<string | null>(null);
  const latest = useRef({ apply, keys });
  latest.current = { apply, keys };
  const snapshot = () => {
    const st = useSettings.getState();
    return JSON.stringify(latest.current.keys.map((k) => comparable(st[k])));
  };
  const commit = () => {
    if (before.current === null) return;
    const now = snapshot();
    if (now === before.current) return;
    before.current = now;
    const st = useSettings.getState();
    latest.current.apply(Object.fromEntries(latest.current.keys.map((k) => [k, st[k]])) as Partial<SettingsState>);
  };
  const commitRef = useRef(commit);
  commitRef.current = commit;
  useEffect(() => {
    const onHidden = () => document.visibilityState === "hidden" && commitRef.current();
    const onLeave = () => commitRef.current();
    document.addEventListener("visibilitychange", onHidden);
    window.addEventListener("blur", onLeave);
    window.addEventListener("pagehide", onLeave);
    return () => {
      document.removeEventListener("visibilitychange", onHidden);
      window.removeEventListener("blur", onLeave);
      window.removeEventListener("pagehide", onLeave);
      commitRef.current(); // the screen went away with the sheet open
    };
  }, []);
  return {
    opened: () => {
      before.current = snapshot();
    },
    closed: () => {
      commit();
      before.current = null;
    },
  };
}

/* ------------------------------------------------------------------ */
/* websites                                                            */
/* ------------------------------------------------------------------ */

/** Settings row + sheet: websites that always go direct, or always through the VPN */
export function SitesRow({ apply }: { apply: Apply }) {
  const proxySites = useSettings((s) => s.proxySites);
  const directSites = useSettings((s) => s.directSites);
  const routing = useSettings((s) => s.routing);
  const [open, setOpen] = useState(false);
  const commit = useCommitOnClose(apply, ["proxySites", "directSites"]);
  // What's typed in each field but not added yet: closing the sheet adds it, as Done would
  const typed = useRef<Record<SiteList, string>>({ proxySites: "", directSites: "" });
  const addTyped = () => {
    for (const list of ["proxySites", "directSites"] as const) {
      const text = typed.current[list];
      typed.current[list] = "";
      if (!text.trim()) continue;
      const st = useSettings.getState();
      const r = addSites({ proxySites: st.proxySites, directSites: st.directSites }, list, text);
      if (r.added.length) st.set(r.lists);
    }
  };
  return (
    <>
      <Row
        icon={<Globe size={17} />}
        title="Your own websites"
        hint={sitesSummary({ proxySites, directSites }, routing)}
        onClick={() => {
          commit.opened();
          setOpen(true);
        }}
      />
      <Sheet
        open={open}
        onClose={() => {
          addTyped();
          setOpen(false);
          commit.closed();
        }}
        title="Your own websites"
      >
        <p className="routing__intro">
          Exceptions to the rule above. Each one covers the whole site, all of its subdomains included.
        </p>
        <SiteListEditor
          list="proxySites"
          title="Always through the VPN"
          hint={
            routing === "smart"
              ? "Even when Smart routing would send them directly, e.g. a Chinese site you want to visit privately."
              : "With Everything on, sites go through the VPN anyway, unless your always-direct list covers them."
          }
          typed={typed}
        />
        <SiteListEditor
          list="directSites"
          title="Always direct"
          hint="Never through the VPN, e.g. a site that only works from inside China, or your bank."
          typed={typed}
        />
        <p className="routing__hint">
          A site inside one on the other list wins: dl.google.com always direct works even with google.com always
          through the VPN.
        </p>
      </Sheet>
    </>
  );
}

function SiteListEditor({
  list,
  title,
  hint,
  typed,
}: {
  list: SiteList;
  title: string;
  hint: string;
  typed: { current: Record<SiteList, string> };
}) {
  const proxySites = useSettings((s) => s.proxySites);
  const directSites = useSettings((s) => s.directSites);
  const set = useSettings((s) => s.set);
  const lists = { proxySites, directSites };
  const [input, setInputState] = useState("");
  const [errors, setErrors] = useState<string[]>([]);
  const [notes, setNotes] = useState<string[]>([]);
  const setInput = (v: string) => {
    setInputState(v);
    typed.current[list] = v;
  };

  const add = () => {
    if (!input.trim()) return;
    const r = addSites(lists, list, input);
    setErrors(r.errors);
    setNotes([
      ...(r.moved.length ? [`Moved here from the other list: ${r.moved.join(", ")}`] : []),
      ...(r.already.length ? [`Already in this list: ${r.already.join(", ")}`] : []),
    ]);
    if (r.added.length) set(r.lists);
    // Only what couldn't be added stays in the field, to fix it
    setInput(r.rejected.join(" "));
  };

  return (
    <section className="routing__list" data-list={list}>
      <h3 className="routing__title">{title}</h3>
      <p className="routing__hint">{hint}</p>
      <div className="routing__add">
        <input
          className="field field--sm"
          value={input}
          placeholder="bilibili.com"
          aria-label={`Add a website: ${title}`}
          onChange={(e) => {
            setInput(e.target.value);
            setErrors([]);
            setNotes([]);
          }}
          onKeyDown={(e) => e.key === "Enter" && add()}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          inputMode="url"
        />
        <button type="button" className="btn btn--sm" onClick={add} disabled={!input.trim()} aria-label={`Add to ${title}`}>
          <Plus size={15} /> Add
        </button>
      </div>
      {errors.map((e, i) => (
        <p key={`${i}:${e}`} className="routing__error" role="alert">
          {e}
        </p>
      ))}
      {notes.map((n) => (
        <p key={n} className="routing__hint" role="status">
          {n}
        </p>
      ))}
      {lists[list].length > 0 && (
        <ul className="routing__items">
          {lists[list].map((site) => (
            <li key={site} className="routing__item">
              <span className="mono">{site}</span>
              <button
                type="button"
                className="routing__remove"
                aria-label={`Remove ${site}`}
                onClick={() => set(removeSite(lists, list, site))}
              >
                <X size={15} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* apps (Android)                                                      */
/* ------------------------------------------------------------------ */

/** Settings row + sheet (Android): apps that don't use the VPN at all */
export function AppsRow({ apply }: { apply: Apply }) {
  const excluded = useSettings((s) => s.excludedApps);
  const [open, setOpen] = useState(false);
  const commit = useCommitOnClose(apply, ["excludedApps"]);
  const [apps, setApps] = useState<InstalledApp[] | null>(null);
  const [failed, setFailed] = useState(false);
  const names = useMemo(() => Object.fromEntries((apps ?? []).map((a) => [a.id, a.name])), [apps]);
  const loaded = useRef(false);
  loaded.current = apps !== null;

  // Asked again every time the sheet opens: apps come and go, and a phone that wouldn't show the
  // list may show it once Umbra is allowed to. The last list stays on screen meanwhile.
  useEffect(() => {
    if (!open) return;
    let gone = false;
    setFailed(false);
    engine
      .installedApps()
      .then((list) => !gone && setApps(list))
      .catch(() => !gone && !loaded.current && setFailed(true));
    return () => {
      gone = true;
    };
  }, [open]);

  return (
    <>
      <Row
        icon={<AppWindow size={17} />}
        title="Apps that skip the VPN"
        hint={appsSummary(excluded, names)}
        onClick={() => {
          commit.opened();
          setOpen(true);
        }}
      />
      <Sheet
        open={open}
        onClose={() => {
          setOpen(false);
          commit.closed();
        }}
        title="Apps that skip the VPN"
      >
        <p className="routing__intro">
          These apps connect as if Umbra were off, and your own websites don't apply to them. Smart routing already
          sends Chinese apps' traffic direct; this is for apps that won't work while a VPN is on, like some payment
          and banking apps.
        </p>
        <p className="routing__hint">
          Keep your browser on the VPN: Umbra's own pages open in it. If Android's "Block connections without VPN" is
          on, the apps here can't connect at all. In China, set Android's Private DNS to Automatic: a provider such as
          dns.google is blocked there, and the apps here couldn't look anything up.
        </p>
        {failed ? (
          <p className="routing__error" role="alert">
            Couldn't list the apps on this phone. Close this and try again.
          </p>
        ) : !apps ? (
          <p className="routing__hint">Looking at the apps on this phone…</p>
        ) : (
          <>
            {apps.length === 0 && (
              <p className="routing__error" role="alert">
                Umbra can't see the apps on this phone. On some phones (Xiaomi, for one), allow Umbra to read the list
                of installed apps in its app settings, then open this again.
              </p>
            )}
            {(apps.length > 0 || excluded.length > 0) && <AppPicker apps={apps} excluded={excluded} />}
          </>
        )}
      </Sheet>
    </>
  );
}

function AppPicker({ apps, excluded }: { apps: InstalledApp[]; excluded: string[] }) {
  const save = useSettings((s) => s.set);
  const [query, setQuery] = useState("");
  const set = new Set(excluded);
  // Apps chosen before the sheet opened are listed first; switching one on or off doesn't move it,
  // so the next tap lands where the finger expects
  const [first] = useState(() => new Set(excluded));
  const toggle = (id: string, on: boolean) =>
    save({ excludedApps: on ? [...excluded.filter((x) => x !== id), id] : excluded.filter((x) => x !== id) });

  const installed = new Set(apps.map((a) => a.id));
  const suggested = apps.filter((a) => CHINESE_APPS[a.id] && !set.has(a.id));
  // Chosen earlier but not on the phone any more: still listed, so they can be taken off
  const missing = excluded.filter((id) => !installed.has(id));
  const q = query.trim().toLowerCase();
  const shown = (q ? apps.filter((a) => a.name.toLowerCase().includes(q) || a.id.toLowerCase().includes(q)) : apps)
    .slice()
    .sort((a, b) => Number(first.has(b.id)) - Number(first.has(a.id)) || a.name.localeCompare(b.name));

  return (
    <>
      {suggested.length > 0 && !q && (
        <div className="routing__suggest">
          <span>
            Chinese apps on this phone: {suggested.slice(0, 3).map((a) => a.name).join(", ")}
            {suggested.length > 3 ? ` and ${suggested.length - 3} more` : ""}
          </span>
          <button
            type="button"
            className="btn btn--sm btn--primary"
            onClick={() => save({ excludedApps: [...excluded, ...suggested.map((a) => a.id)] })}
          >
            Let them skip it
          </button>
        </div>
      )}
      {apps.length > 0 && (
        <div className="routing__search">
          <Search size={15} />
          <input
            className="field field--sm"
            value={query}
            placeholder="Search apps"
            aria-label="Search apps"
            onChange={(e) => setQuery(e.target.value)}
            spellCheck={false}
            autoCapitalize="off"
          />
        </div>
      )}
      <ul className="routing__apps">
        {missing.map((id) => (
          <li key={id} className="routing__app">
            <span className="routing__app-text">
              <span>{CHINESE_APPS[id] ?? id}</span>
              <span className="routing__hint">{apps.length ? "Not on this phone any more" : "Chosen earlier"}</span>
            </span>
            <Toggle label={`${CHINESE_APPS[id] ?? id} skips the VPN`} checked onChange={() => toggle(id, false)} />
          </li>
        ))}
        {shown.map((a) => (
          <li key={a.id} className="routing__app">
            <span className="routing__app-text">
              <span>{a.name}</span>
              <span className="routing__hint mono">{a.id}</span>
            </span>
            <Toggle label={`${a.name} skips the VPN`} checked={set.has(a.id)} onChange={(on) => toggle(a.id, on)} />
          </li>
        ))}
        {shown.length === 0 && apps.length > 0 && <li className="routing__hint">No app matches "{query}"</li>}
      </ul>
    </>
  );
}
