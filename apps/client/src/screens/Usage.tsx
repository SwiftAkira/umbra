import { motion } from "motion/react";
import { ArrowDown, ArrowUp, Clock, History, Route, Trash2 } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { AnimatedAmount } from "../components/AnimatedValue";
import { Card, Segmented } from "../components/ui";
import { formatBytes, formatDurationWords } from "../lib/format";
import { haptic } from "../lib/haptics";
import { useReducedMotion } from "../lib/media";
import { lastDays, monthDays, sumDays, useUsage } from "../store/usage";
import "./Usage.css";

type Range = "7" | "30" | "month";

function Bars({ keys }: { keys: string[] }) {
  const days = useUsage((s) => s.days);
  const reduced = useReducedMotion();
  const [hover, setHover] = useState<number | null>(null);
  const scrub = useRef<{ id: number; x: number; y: number; day: number } | null>(null);
  const dates = useMemo(() => keys.map((key, i) => {
    // Day keys are local dates. Parsing a bare ISO date as UTC can shift it to yesterday.
    const date = new Date(key + "T12:00:00");
    const show = i === keys.length - 1 || (i % 5 === 0 && keys.length - i > 3);
    return {
      key,
      name: date.toLocaleDateString(undefined, { day: "numeric", month: "short" }),
      label: keys.length <= 7 ? date.toLocaleDateString(undefined, { weekday: "short" }) : show ? date.getDate() : "",
    };
  }), [keys]);
  const data = dates.map(d => ({ ...d, down: days[d.key]?.down ?? 0, up: days[d.key]?.up ?? 0 }));
  const max = Math.max(...data.map((d) => d.down + d.up), 1);
  const h = hover != null ? data[hover] : null;

  // Touch has implicit capture. Track the finger across the whole plot, including the gaps.
  const inspect = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!event.isPrimary) return;
    const { left, width } = event.currentTarget.getBoundingClientRect();
    const i = Math.floor((event.clientX - left) * keys.length / width);
    const day = Math.min(keys.length - 1, Math.max(0, i));
    setHover(day);
    if (event.pointerType === "mouse") return;
    if (event.type === "pointerdown") {
      scrub.current = { id: event.pointerId, x: event.clientX, y: event.clientY, day };
      return;
    }
    // Let a vertical swipe scroll in silence. Only tick on a change of day.
    const from = scrub.current;
    if (!from || event.pointerId !== from.id || from.day === day) return;
    if (Math.abs(event.clientX - from.x) < Math.max(6, Math.abs(event.clientY - from.y))) return;
    from.day = day;
    haptic("tick");
  };

  return (
    <div className="bars">
      <div className="bars__tip">
        {h ? (
          <span>
            <strong>{h.name}</strong>
            <span className="dot dot--down" /> {formatBytes(h.down)} <span className="dot dot--up" /> {formatBytes(h.up)}
          </span>
        ) : (
          <span className="faint">Select a day for details</span>
        )}
      </div>
      <div
        className="bars__plot"
        style={{ gridTemplateColumns: `repeat(${keys.length}, minmax(0, 1fr))` }}
        onPointerMove={inspect}
        onPointerDown={inspect}
        onPointerLeave={e => { if (e.pointerType === "mouse") setHover(null); }}
        onPointerUp={() => { scrub.current = null; }}
        onPointerCancel={() => { scrub.current = null; setHover(null); }}
      >
        {data.map((d, i) => {
          const total = d.down + d.up;
          const pct = (total / max) * 100;
          const upPct = total ? (d.up / total) * 100 : 0;
          return (
            <button
              type="button"
              key={d.key}
              className={`bars__col ${hover === i ? "bars__col--on" : ""}`}
              aria-label={`${d.name}, ${formatBytes(d.down)} downloaded, ${formatBytes(d.up)} uploaded`}
              tabIndex={(hover ?? data.length - 1) === i ? 0 : -1}
              onClick={e => { if (!e.detail) setHover(i); }}
              onFocus={() => setHover(i)}
              onBlur={() => setHover(null)}
              onKeyDown={e => {
                if (e.key === "ArrowRight") (e.currentTarget.nextElementSibling as HTMLElement | null)?.focus();
                if (e.key === "ArrowLeft") (e.currentTarget.previousElementSibling as HTMLElement | null)?.focus();
              }}
            >
              <span className="bars__track">
                <motion.span
                  className="bars__bar"
                  initial={reduced ? false : { height: 0 }}
                  animate={{ height: `${Math.max(pct, total ? 3 : 1.5)}%` }}
                  transition={reduced ? { duration: 0 } : { type: "spring", stiffness: 300, damping: 30, delay: i * 0.005 }}
                >
                  <span className="bars__up" style={{ height: `${upPct}%` }} />
                </motion.span>
              </span>
              <span className="bars__label">{d.label}</span>
            </button>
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
  const vpnShare = total + sum.direct > 0 ? total / (total + sum.direct) : null;

  return (
    <div className="page">
      <header className="page__head">
        <div>
          <h1 className="page__title">Usage</h1>
          <p className="page__sub">VPN traffic and time protected</p>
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
          <span className="eyebrow">VPN data</span>
          <div className="usage-total__value">
            <AnimatedAmount value={total} />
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
          <strong className="num">{sum.seconds ? formatDurationWords(sum.seconds * 1000) : "0 min"}</strong>
        </Card>
        <Card className="usage-mini">
          <span className="usage-mini__icon">
            <Route size={17} />
          </span>
          <span className="eyebrow">Through VPN</span>
          <strong className="num">{vpnShare == null ? "—" : `${Math.round(vpnShare * 100)}%`}</strong>
          <span className="share">
            <span className="share__fill" style={{ transform: `scaleX(${vpnShare ?? 0})` }} />
          </span>
          <span className="faint" style={{ fontSize: 11.5 }}>
            {formatBytes(sum.direct)} direct
          </span>
        </Card>
      </div>

      <Card title="Per day">
        <Bars key={range} keys={keys} />
      </Card>

      <Card
        title={
          <>
            <History size={14} /> Recent sessions
          </>
        }
        action={
          (sessions.length > 0 || Object.keys(days).length > 0) && (
            <button
              type="button"
              className="btn btn--ghost btn--sm"
              onClick={() => setConfirm(!confirm)}
            >
              {confirm ? "Cancel" : "Clear…"}
            </button>
          )
        }
      >
        {confirm && (
          <div className="sessions__confirm">
            <span>Delete all usage data and session history on this device?</span>
            <button type="button" className="btn btn--sm btn--danger" onClick={() => {
              clear();
              setConfirm(false);
            }}>
              <Trash2 size={14} /> Delete all
            </button>
          </div>
        )}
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
