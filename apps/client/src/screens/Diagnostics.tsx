import { Activity } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Row, Sheet } from "../components/ui";
import { writeClipboard } from "../lib/clipboard";
import { DAY, readReport, record, recordingStart, setRecording } from "../lib/diagnostics";
import type { EngineCapabilities } from "../lib/engine";
import { recordSnapshot } from "../store/connection";
import { toast } from "../store/toast";

export function DiagnosticsRow({ caps }: { caps: EngineCapabilities }) {
  const [open, setOpen] = useState(false);
  const [start, setStart] = useState(recordingStart);
  const [now, setNow] = useState(Date.now);
  const [preview, setPreview] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const active = !!start && now < start + DAY;

  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, [active]);

  const request = useRef(0);
  const load = async () => {
    const id = ++request.current;
    try {
      const text = await readReport(caps);
      if (id === request.current) setPreview(text);
    } catch {
      if (id !== request.current) return;
      setPreview("");
      toast({ kind: "error", title: "Couldn't read the recording" });
    }
  };

  useEffect(() => {
    if (!open || !start) return;
    const resume = () => {
      if (!document.hidden) {
        setNow(Date.now());
        void load();
      }
    };
    document.addEventListener("visibilitychange", resume);
    if (!active) void load();
    return () => document.removeEventListener("visibilitychange", resume);
  }, [open, start, active]);

  const change = async (since: number) => {
    request.current++;
    setBusy(true);
    try {
      await setRecording(caps, since);
      setStart(since);
      setNow(Date.now());
      setPreview("");
      if (since) {
        recordSnapshot();
        await load();
      }
    } catch {
      toast({ kind: "error", title: since ? "Couldn't start recording" : "Couldn't clear the recording" });
    } finally {
      setConfirm(false);
      setBusy(false);
    }
  };

  const copy = async () => {
    try {
      await writeClipboard(preview);
      toast({ kind: "success", title: "Report copied" });
    } catch {
      toast({ kind: "error", title: "Couldn't copy. Select the report text to copy it manually." });
    }
  };

  const title = "Connection diagnostics";
  const hint = active ? "Recording until " + new Date(start + DAY).toLocaleString()
    : start ? "Recording complete · Report ready" : "Record a day of connection checks and reconnects";
  return (
    <>
      <Row icon={<Activity size={17} />} title={title} hint={hint} onClick={() => {
        setOpen(true);
        setNow(Date.now());
        if (active) void load();
      }} />
      <Sheet open={open} onClose={() => { request.current++; setOpen(false); setConfirm(false); setPreview(""); }} title={title}>
        <div className="diagnostics">
          <strong>{start ? hint : "Find out when your VPN slows down or drops"}</strong>
          <p>Records existing latency checks, whether the VPN was busy, connection mode, network changes and reconnects for 24 hours. No websites, IP addresses, server names or credentials. The report stays here until you clear it. Nothing is sent automatically.</p>
          {!start ? (
            <button type="button" className="btn btn--primary" disabled={busy} onClick={() => void change(Date.now())}>Start 24-hour recording</button>
          ) : (
            <>
              {active && <button type="button" className="btn btn--ghost" disabled={busy} onClick={() => {
                if (record("MARK")) {
                  toast({ kind: "success", title: "Problem marked in the report" });
                  void load();
                } else toast({ kind: "error", title: "Couldn't add a mark" });
              }}>Mark a problem now</button>}
              <div className="diagnostics__heading">
                <strong>Report preview</strong>
                <button type="button" className="btn btn--sm btn--ghost" disabled={busy} onClick={() => void load()}>Refresh</button>
              </div>
              <pre className="logs mono">{preview || "No report loaded"}</pre>
              <button type="button" className="btn btn--primary" disabled={!preview || busy} onClick={() => void copy()}>Copy report</button>
              <button type="button" className="btn btn--ghost" disabled={busy} onClick={() => confirm ? void change(0) : setConfirm(true)}>
                {confirm ? "Tap again to delete recording" : active ? "Stop and clear" : "Clear recording"}
              </button>
            </>
          )}
        </div>
      </Sheet>
    </>
  );
}
