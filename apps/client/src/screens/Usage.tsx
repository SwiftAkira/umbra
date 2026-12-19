import { AnimatePresence, motion } from "motion/react";
import { ArrowDown, ArrowUp, Clock, History, Route, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import { AnimatedValue } from "../components/AnimatedValue";
import { Card, Segmented } from "../components/ui";
import { formatBytes, formatDurationWords, splitBytes } from "../lib/format";
import { lastDays, monthDays, sumDays, useUsage } from "../store/usage";
import "./Usage.css";

type Range = "7" | "30" | "month";

const shortDay = (key: string, n: number) => {
  const [y, m, d] = key.split("-").map(Number);
  const date = new Date(y!, m! - 1, d!);
  return n <= 7 ? date.toLocaleDateString(undefined, { weekday: "short" }) : String(d);
};

function Bars({ keys }: { keys: string[] }) {
  const days = useUsage((s) => s.days);
  const [hover, setHover] = useState<number | null>(null);
  const data = keys.map((k) => ({ key: k, down: days[k]?.down ?? 0, up: days[k]?.up ?? 0 }));
  const max = Math.max(...data.map((d) => d.down + d.up), 1);
  const showLabel = (i: number) => keys.length <= 7 || i % 5 === 0 || i === keys.length - 1;
  const h = hover != null ? data[hover] : null;

  return (
    <div className="bars" onPointerLeave={() => setHover(null)}>
      <div className="bars__tip">
        <AnimatePresence mode="wait">
          {h ? (
            <motion.span key={h.key} initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }}>
              <strong>{new Date(h.key).toLocaleDateString(undefined, { day: "numeric", month: "short" })}</strong> ·{" "}
              <span className="dot dot--down" /> {formatBytes(h.down)} <span className="dot dot--up" /> {formatBytes(h.up)}
            </motion.span>
          ) : (
            <motion.span key="hint" className="faint" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
              Touch a bar for details
            </motion.span>
          )}
        </AnimatePresence>
      </div>
      <div className="bars__plot" style={{ gridTemplateColumns: `repeat(${keys.length}, minmax(0, 1fr))` }}>
        {data.map((d, i) => {
          const total = d.down + d.up;
          const pct = (total / max) * 100;
          const upPct = total ? (d.up / total) * 100 : 0;
          return (
            <div
              key={d.key}
              className={`bars__col ${hover === i ? "bars__col--on" : ""}`}
              onPointerEnter={() => setHover(i)}
              onPointerDown={() => setHover(i)}
            >
              <div className="bars__track">
                <motion.div
                  className="bars__bar"
                  initial={{ height: 0 }}
                  animate={{ height: `${Math.max(pct, total ? 3 : 1.5)}%` }}
                  transition={{ type: "spring", stiffness: 220, damping: 26, delay: i * 0.008 }}
                >
                  <span className="bars__up" style={{ height: `${upPct}%` }} />
                </motion.div>
              </div>
              <span className="bars__label">{showLabel(i) ? shortDay(d.key, keys.length) : ""}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function Usage() {
  const [range, setRange] = useState<Range>("7");
  const days = useUsage((s) => s.days);
  const sessions = useUsage((s) => s.sessions);
  const clear = useUsage((s) => s.clear);
  const [confirm, setConfirm] = useState(false);

  const keys = useMemo(() => (range === "month" ? monthDays() : lastDays(Number(range))), [range]);
  const sum = sumDays(days, keys);
  const total = sum.up + sum.down;
  const vpnShare = total + sum.direct > 0 ? total / (total + sum.direct) : 1;

  return (
    <div className="page">
      <header className="page__head">
        <div>
          <h1 className="page__title">Usage</h1>
          <p className="page__sub">Data that went through your VPN</p>
        </div>
        <Segmented
          size="sm"
          value={range}
          onChange={setRange}
          options={[
            { value: "7", label: "7 days" },
            { value: "30", label: "30 days" },
            { value: "month", label: "Month" },
          ]}
        />
      </header>

      <div className="usage-top">
        <Card className="usage-total">
          <span className="eyebrow">Total</span>
          <div className="usage-total__value">
            <AnimatedValue className="num" value={total} format={(v) => splitBytes(v).value} />
            <span>{splitBytes(total).unit}</span>
          </div>
          <div className="usage-total__split">
            <span>
              <ArrowDown size={14} /> {formatBytes(sum.down)}
            </span>
            <span>
              <ArrowUp size={14} /> {formatBytes(sum.up)}
            </span>
          </div>
        </Card>
        <Card className="usage-mini">
          <span className="usage-mini__icon">
            <Clock size={17} />
          </span>
          <span className="eyebrow">Time protected</span>
          <strong className="num">{formatDurationWords(sum.seconds * 1000)}</strong>
        </Card>
        <Card className="usage-mini">
          <span className="usage-mini__icon">
            <Route size={17} />
          </span>
          <span className="eyebrow">Through VPN</span>
          <strong className="num">{Math.round(vpnShare * 100)}%</strong>
          <span className="share">
            <motion.span className="share__fill" initial={{ width: 0 }} animate={{ width: `${vpnShare * 100}%` }} />
          </span>
          <span className="faint" style={{ fontSize: 11.5 }}>
            {formatBytes(sum.direct)} went direct (China and your own sites)
          </span>
        </Card>
      </div>

      <Card title="Per day">
        <Bars keys={keys} />
      </Card>

      <Card
        title={
          <>
            <History size={14} /> Recent sessions
          </>
        }
        action={
          sessions.length > 0 && (
            <button
              type="button"
              className={`btn ${confirm ? "btn--danger" : "btn--ghost"}`}
              style={{ height: 32, fontSize: 12.5 }}
              onClick={() => {
                if (!confirm) return setConfirm(true);
                clear();
                setConfirm(false);
              }}
            >
              <Trash2 size={14} /> {confirm ? "Tap to confirm" : "Clear"}
            </button>
          )
        }
      >
        {sessions.length === 0 ? (
          <p className="faint" style={{ margin: "4px 0 8px", fontSize: 13.5 }}>
            Your connections will show up here.
          </p>
        ) : (
          <ul className="sessions">
            {sessions.slice(0, 20).map((s, i) => (
              <motion.li
                key={s.id}
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.25, delay: Math.min(i, 8) * 0.02 }}
              >
                <span className="sessions__name">{s.serverName}</span>
                <span className="faint">
                  {new Date(s.start).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}{" "}
                  · {formatDurationWords(s.end - s.start)}
                </span>
                <span className="sessions__data mono">{formatBytes(s.up + s.down)}</span>
              </motion.li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
