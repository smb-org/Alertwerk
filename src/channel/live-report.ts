import { isRecord, parseJson } from "./helpers";

/** Back-off after a failed report to the directory. */
const LIVE_REPORT_RETRY_MS = 60_000;

export interface LiveReportContext {
  readKv(key: string): string | null;
  writeKv(key: string, value: string): void;
  openSessionStartedAt(): number | null;
  active(): boolean;
  directory(): { setLiveState(channelId: string, liveSince: number | null, checkedAt: number): Promise<unknown> };
}

/**
 * What the directory does not know yet. A change of the stream start is reported once; while live, every refresh of
 * the live state is reported too, because the directory drops reports that grow old.
 */
function pendingReport(context: LiveReportContext): { liveSince: number | null; checkedAt: number } | null {
  const state = parseJson(context.readKv("channel_state"));
  // Without an id nothing can be sent, and a report that stays due would wake the scheduler forever.
  if (!context.readKv("channel_id") || !isRecord(state) || !Number.isSafeInteger(state.fetched_at)) return null;
  const liveSince = state.live === true && context.active() ? context.openSessionStartedAt() : null;
  const checkedAt = state.fetched_at as number;
  const reported = parseJson(context.readKv("directory_live"));
  const reportedSince = isRecord(reported) ? reported.liveSince : null;
  if (liveSince === reportedSince && (liveSince === null || isRecord(reported) && reported.checkedAt === checkedAt)) {
    return null;
  }
  return { liveSince, checkedAt };
}

/** When the scheduler has to wake for a report, or null. */
export function liveReportAt(context: LiveReportContext, now: number): number | null {
  if (!pendingReport(context)) return null;
  return Math.max(now, Number(context.readKv("directory_live_retry_at")) || 0);
}

/** Network; only called from the alarm tick. */
export async function reportLiveState(context: LiveReportContext, now: number): Promise<void> {
  const report = pendingReport(context);
  const channelId = context.readKv("channel_id");
  if (!report || !channelId || (Number(context.readKv("directory_live_retry_at")) || 0) > now) return;
  try {
    await context.directory().setLiveState(channelId, report.liveSince, report.checkedAt);
    context.writeKv("directory_live", JSON.stringify(report));
    context.writeKv("directory_live_retry_at", "0");
  } catch {
    context.writeKv("directory_live_retry_at", String(now + LIVE_REPORT_RETRY_MS));
  }
}
