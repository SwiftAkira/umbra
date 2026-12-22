const BYTE_UNITS = ["B", "KB", "MB", "GB", "TB"] as const;

/** Splits a byte count into a display value and unit, e.g. 1536 -> { value: 1.5, unit: "KB" } */
export function splitBytes(bytes: number, decimals?: number): { value: string; unit: string } {
  if (!Number.isFinite(bytes) || bytes <= 0) return { value: "0", unit: "B" };
  const i = Math.min(BYTE_UNITS.length - 1, Math.max(0, Math.floor(Math.log(bytes) / Math.log(1024))));
  const v = bytes / 1024 ** i;
  const d = decimals ?? (i === 0 ? 0 : v >= 100 ? 0 : v >= 10 ? 1 : 2);
  return { value: v.toFixed(d), unit: BYTE_UNITS[i] ?? "B" };
}

export function formatBytes(bytes: number, decimals?: number): string {
  const { value, unit } = splitBytes(bytes, decimals);
  return `${value} ${unit}`;
}

/** Speed in bytes/s split for display. Uses bits? No – people compare to "MB/s" in download managers. */
export function splitSpeed(bytesPerSec: number): { value: string; unit: string } {
  const { value, unit } = splitBytes(bytesPerSec);
  return { value, unit: `${unit}/s` };
}

export function formatSpeed(bytesPerSec: number): string {
  const { value, unit } = splitSpeed(bytesPerSec);
  return `${value} ${unit}`;
}

/** Megabits per second – shown as a secondary hint next to MB/s */
export function toMbps(bytesPerSec: number): number {
  return (bytesPerSec * 8) / 1_000_000;
}

/** 52.7 Mbps · 612 Mbps · 4.81 Gbps */
export function formatMbps(mbps: number): string {
  if (mbps >= 1000) return `${(mbps / 1000).toFixed(2)} Gbps`;
  return `${mbps.toFixed(mbps >= 100 ? 0 : 1)} Mbps`;
}

export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

export function formatDurationWords(ms: number): string {
  const mins = Math.round(ms / 60000);
  if (mins < 1) return "under a minute";
  if (mins < 60) return `${mins} min`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

export type LatencyGrade = "excellent" | "good" | "fair" | "poor" | "down";

export function gradeLatency(ms: number | null | undefined): LatencyGrade {
  if (ms == null || ms < 0) return "down";
  if (ms < 90) return "excellent";
  if (ms < 180) return "good";
  if (ms < 320) return "fair";
  return "poor";
}

export const LATENCY_LABEL: Record<LatencyGrade, string> = {
  excellent: "Excellent",
  good: "Good",
  fair: "Fair",
  poor: "Slow",
  down: "Unreachable",
};

export function dayKey(d = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function relativeTime(ts: number): string {
  const diff = Date.now() - ts;
  const mins = Math.round(diff / 60000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  return days === 1 ? "yesterday" : `${days} days ago`;
}

export function maskIp(ip: string): string {
  if (ip.includes(":")) return ip.split(":").slice(0, 2).join(":") + ":••••";
  const parts = ip.split(".");
  return parts.length === 4 ? `${parts[0]}.${parts[1]}.•••.•••` : ip;
}
