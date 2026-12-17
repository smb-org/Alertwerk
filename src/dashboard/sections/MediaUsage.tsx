import { MAX_CHANNEL_MEDIA_BYTES, MAX_CHANNEL_MEDIA_COUNT, type MediaUsage as Usage } from "../../shared/media-limits";

const bytesPerMb = 1024 * 1024;
/** From this share of either limit on, the display warns. */
const lowShare = 0.9;

export interface MediaUsageDescription {
  count: string;
  storage: string;
  /** Share of the tighter limit, the one that stops the next upload. */
  percent: number;
  level: "ok" | "low" | "full";
  hint: string;
}

export function describeMediaUsage(usage: Usage): MediaUsageDescription {
  const free = Math.max(0, usage.max_bytes - usage.bytes);
  const share = Math.max(usage.count / usage.max_count, usage.bytes / usage.max_bytes);
  const hints: string[] = [];
  let level: MediaUsageDescription["level"] = "ok";
  if (usage.count >= usage.max_count) {
    level = "full";
    hints.push(`Voll: Mehr als ${String(usage.max_count)} eigene Medien sind nicht möglich. Lösche Medien, die du nicht brauchst.`);
  } else if (free === 0) {
    level = "full";
    hints.push("Voll: Der Speicher ist belegt. Lösche Medien, die du nicht brauchst.");
  } else if (share >= lowShare) {
    level = "low";
    hints.push("Fast voll.");
  }
  if (usage.deleting > 0) hints.push(`${String(usage.deleting)} davon ${usage.deleting === 1 ? "wird" : "werden"} noch gelöscht.`);
  return {
    count: `${String(usage.count)} von ${String(usage.max_count)} eigenen Medien`,
    storage: `${usedText(usage.bytes)} von ${megabytes(usage.max_bytes)} MB belegt · ${freeText(free)} frei`,
    percent: Math.min(100, share * 100),
    level,
    hint: hints.join(" ")
  };
}

/** `usage` is missing while loading, after a failed request and with a worker that does not report it yet. */
export function MediaUsage({ usage }: { usage: Usage | undefined }) {
  if (!usage) return <div className="media-usage" data-media-usage>
    <p className="media-usage-text">
      <span>Bis zu {MAX_CHANNEL_MEDIA_COUNT} eigene Medien · {megabytes(MAX_CHANNEL_MEDIA_BYTES)} MB je Kanal</span>
    </p>
    <div className="media-usage-bar" />
  </div>;
  const { count, storage, percent, level, hint } = describeMediaUsage(usage);
  return <div className="media-usage" data-media-usage data-level={level}>
    <p className="media-usage-text">
      <span>{count}<span className="media-usage-dot"> · </span></span>
      <span>{storage}</span>
      {hint && <span className="media-usage-hint">{hint}</span>}
    </p>
    <div className="media-usage-bar" role="meter" aria-label="Belegung der Medien" aria-valuemin={0} aria-valuemax={100}
      aria-valuenow={Math.round(percent)} aria-valuetext={`${count}, ${storage}`}>
      <span style={{ width: `${String(percent)}%` }} />
    </div>
  </div>;
}

function usedText(bytes: number): string {
  if (bytes === 0) return "0";
  if (bytes < bytesPerMb) return `${String(Math.max(1, Math.round(bytes / 1024)))} kB`;
  return megabytes(bytes);
}

/** Rounded down, so that nobody picks a file that then does not fit. */
function freeText(bytes: number): string {
  if (bytes > 0 && bytes < bytesPerMb) return `${String(Math.floor(bytes / 1024))} kB`;
  return `${megabytes(Math.floor(bytes / bytesPerMb * 10) / 10 * bytesPerMb)} MB`;
}

function megabytes(bytes: number): string {
  return new Intl.NumberFormat("de-DE", { maximumFractionDigits: 1 }).format(bytes / bytesPerMb);
}
