import { isTikTokApp } from "../lib/tiktok";
import { AppWindow, Globe, Plus, Search, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Row, Sheet, Toggle } from "../components/ui";
import { engine, type InstalledApp } from "../lib/engine";
import { haptic } from "../lib/haptics";
import { addSites, appsSummary, CHINESE_APPS, removeSite, sitesSummary, type SiteList } from "../lib/routing";
import { useSettings, type SettingsState } from "../store/settings";

type Apply = (patch: Partial<SettingsState>) => void;

/** A value as it matters to the tunnel: the order of a list doesn't */
const comparable = (v: unknown) => (Array.isArray(v) ? [...v].sort() : v);

/**
 * Lists are saved as they're edited, but applied (a reconnect, when connected) once, when the
 * sheet closes (Android's Back closes it too), or when the screen goes away with it open:
 * picking five apps shouldn't restart the VPN five times. Lists are compared as sets.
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
  // The screen went away with the sheet open
  useEffect(() => () => commitRef.current(), []);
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
  const tiktok = useSettings((s) => s.tiktokMode);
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
        hint={appsSummary(tiktok ? excluded.filter((id) => !isTikTokApp(id)) : excluded, names)}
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
        fullHeight
      >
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
  const input = useRef<HTMLInputElement>(null);
  const search = (value: string) => {
    setQuery(value);
    input.current?.closest(".sheet__body")?.scrollTo({ top: 0, behavior: "auto" });
  };
  const set = new Set(excluded);
  const tiktok = useSettings((s) => s.tiktokMode);
  // Apps chosen before the sheet opened are listed first; switching one on or off doesn't move it,
  // so the next tap lands where the finger expects
  const [first] = useState(() => new Set(excluded));
  const toggle = (id: string, on: boolean) =>
    save({ excludedApps: on ? [...excluded.filter((x) => x !== id), id] : excluded.filter((x) => x !== id) });

  const installed = useMemo(() => new Set(apps.map((a) => a.id)), [apps]);
  const ordered = useMemo(() => apps.slice().sort((a, b) =>
    Number(first.has(b.id)) - Number(first.has(a.id)) || a.name.localeCompare(b.name)
  ), [apps, first]);
  const suggested = apps.filter((a) => CHINESE_APPS[a.id] && !set.has(a.id));
  // Chosen earlier but not on the phone any more: still listed, so they can be taken off
  const q = query.trim().toLowerCase();
  const missing = excluded.filter(id => !installed.has(id) &&
    (!q || id.toLowerCase().includes(q) || CHINESE_APPS[id]?.toLowerCase().includes(q)));
  const shown = q ? ordered.filter(a => a.name.toLowerCase().includes(q)
    || a.id.toLowerCase().includes(q) || CHINESE_APPS[a.id]?.toLowerCase().includes(q)) : ordered;

  return (
    <>
      {apps.length > 0 && (
        <div className="routing__search">
          <Search size={18} aria-hidden />
          <input
            className="field"
            ref={input}
            value={query}
            placeholder="Search apps"
            aria-label="Search apps"
            onChange={(e) => search(e.target.value)}
            spellCheck={false}
            autoCapitalize="off"
          />
          {query && (
            <button type="button" className="icon-btn" aria-label="Clear app search"
              onClick={() => { search(""); input.current?.focus(); }}>
              <X size={16} />
            </button>
          )}
        </div>
      )}
      {!q && (
        <>
          <p className="routing__intro">Switch on an app to let it connect directly. Changes apply when you close this list.</p>
          <details className="routing__help">
            <summary>Links, Android settings and DNS</summary>
            <p>Links follow the app they open in. Keep your browser on the VPN for Umbra’s own pages.</p>
            <p>Android’s “Block connections without VPN” blocks apps on this list. In China, use Automatic for Private DNS so apps can look up addresses.</p>
          </details>
        </>
      )}
      {suggested.length > 0 && !q && (
        <div className="routing__suggest">
          <span>
            Chinese apps on this phone include {suggested.slice(0, 3).map((a) => a.name).join(", ")}
            {suggested.length > 3 ? ` and ${suggested.length - 3} more` : ""}
          </span>
          <button
            type="button"
            className="btn btn--sm btn--primary"
            onClick={() => {
              save({ excludedApps: [...excluded, ...suggested.map((a) => a.id)] });
              haptic("toggleOn");
            }}
          >
            Let them skip it
          </button>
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
              <span>{a.name}{tiktok && isTikTokApp(a.id) && <span className="routing__hint"> · TikTok mode</span>}{a.id === "com.tencent.mm" && <span className="routing__hint"> · Includes Mini Programs</span>}</span>
              <span className="routing__hint mono">{a.id}</span>
            </span>
            <Toggle label={`${a.name} skips the VPN`} disabled={tiktok && isTikTokApp(a.id)} checked={set.has(a.id) && !(tiktok && isTikTokApp(a.id))} onChange={(on) => toggle(a.id, on)} />
          </li>
        ))}
        {shown.length === 0 && missing.length === 0 && apps.length > 0 && <li className="routing__empty" role="status">No apps match “{query}”</li>}
      </ul>
    </>
  );
}
