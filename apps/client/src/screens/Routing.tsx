import { AppWindow, Globe, Plus, Search, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Row, Sheet, Toggle } from "../components/ui";
import { engine, type InstalledApp } from "../lib/engine";
import { addSites, appsSummary, CHINESE_APPS, removeSite, sitesSummary, type SiteList } from "../lib/routing";
import { useSettings, type SettingsState } from "../store/settings";

type Apply = (patch: Partial<SettingsState>) => void;

/**
 * Lists are saved as they're edited, but applied (a reconnect, when connected) once, when the
 * sheet closes: picking five apps shouldn't restart the VPN five times.
 */
function useCommitOnClose(apply: Apply, keys: (keyof SettingsState)[]) {
  const before = useRef<string | null>(null);
  return {
    opened: () => {
      const st = useSettings.getState();
      before.current = JSON.stringify(keys.map((k) => st[k]));
    },
    closed: () => {
      const st = useSettings.getState();
      const now = keys.map((k) => st[k]);
      if (before.current !== null && JSON.stringify(now) !== before.current) {
        apply(Object.fromEntries(keys.map((k, i) => [k, now[i]])) as Partial<SettingsState>);
      }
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
              : "Everything goes through the VPN right now, so this list only matters with Smart routing."
          }
        />
        <SiteListEditor
          list="directSites"
          title="Always direct"
          hint="Never through the VPN, e.g. a site that only works from inside China, or your bank."
        />
      </Sheet>
    </>
  );
}

function SiteListEditor({ list, title, hint }: { list: SiteList; title: string; hint: string }) {
  const proxySites = useSettings((s) => s.proxySites);
  const directSites = useSettings((s) => s.directSites);
  const set = useSettings((s) => s.set);
  const lists = { proxySites, directSites };
  const [input, setInput] = useState("");
  const [errors, setErrors] = useState<string[]>([]);
  const [moved, setMoved] = useState<string[]>([]);

  const add = () => {
    if (!input.trim()) return;
    const r = addSites(lists, list, input);
    setErrors(r.errors);
    setMoved(r.moved);
    if (r.added.length) set(r.lists);
    // Keep what couldn't be added in the field, to fix it
    if (!r.errors.length) setInput("");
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
            setMoved([]);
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
      {errors.map((e) => (
        <p key={e} className="routing__error" role="alert">
          {e}
        </p>
      ))}
      {moved.length > 0 && (
        <p className="routing__hint" role="status">
          Moved here from the other list: {moved.join(", ")}
        </p>
      )}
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

  useEffect(() => {
    if (!open || apps) return;
    let gone = false;
    engine
      .installedApps()
      .then((list) => !gone && setApps(list))
      .catch(() => !gone && setFailed(true));
    return () => {
      gone = true;
    };
  }, [open, apps]);

  return (
    <>
      <Row
        icon={<AppWindow size={17} />}
        title="Apps that skip the VPN"
        hint={appsSummary(excluded, names)}
        onClick={() => {
          setFailed(false);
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
          on, the apps here can't connect at all.
        </p>
        {failed ? (
          <p className="routing__error" role="alert">
            Couldn't list the apps on this phone. Close this and try again.
          </p>
        ) : !apps ? (
          <p className="routing__hint">Looking at the apps on this phone…</p>
        ) : apps.length === 0 ? (
          <p className="routing__error" role="alert">
            Umbra can't see the apps on this phone. On some phones (Xiaomi, for one), allow Umbra to read the list of
            installed apps in its app settings, then open this again.
          </p>
        ) : (
          <AppPicker apps={apps} excluded={excluded} />
        )}
      </Sheet>
    </>
  );
}

function AppPicker({ apps, excluded }: { apps: InstalledApp[]; excluded: string[] }) {
  const save = useSettings((s) => s.set);
  const [query, setQuery] = useState("");
  const set = new Set(excluded);
  const toggle = (id: string, on: boolean) =>
    save({ excludedApps: on ? [...excluded.filter((x) => x !== id), id] : excluded.filter((x) => x !== id) });

  const installed = new Set(apps.map((a) => a.id));
  const suggested = apps.filter((a) => CHINESE_APPS[a.id] && !set.has(a.id));
  // Chosen earlier but not on the phone any more: still listed, so they can be taken off
  const missing = excluded.filter((id) => !installed.has(id));
  const q = query.trim().toLowerCase();
  const shown = (q ? apps.filter((a) => a.name.toLowerCase().includes(q) || a.id.toLowerCase().includes(q)) : apps)
    .slice()
    .sort((a, b) => Number(set.has(b.id)) - Number(set.has(a.id)) || a.name.localeCompare(b.name));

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
      <ul className="routing__apps">
        {missing.map((id) => (
          <li key={id} className="routing__app">
            <span className="routing__app-text">
              <span>{CHINESE_APPS[id] ?? id}</span>
              <span className="routing__hint">Not on this phone any more</span>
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
        {shown.length === 0 && <li className="routing__hint">No app matches "{query}"</li>}
      </ul>
    </>
  );
}
