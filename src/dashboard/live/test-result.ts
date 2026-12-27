// Was aus einem Test wurde, nur aus dem, was der Server liefert: Ereignisstatus, Zustellung und Overlay-Verbindung.
import { request } from "../data/api";
import { getToastSnapshot, toast } from "../shell/toast";

export interface TestAccepted { accepted?: boolean; message_id?: string }
export interface TestRow { message_id?: unknown; status?: unknown; delivery_id?: unknown }

/** So lange wird nachgefragt; das Overlay meldet sich erst nach dem Abspielen. */
export const TEST_WAIT_MS = 20_000;
const POLL_MS = 1_000;
const NOTHING = "Kein Alert ausgelöst.";

/** `null`, solange nichts belegt ist. `connected` zählt nur, während das Ereignis wartet. */
export function testOutcome(row: TestRow, connected?: boolean): string | null {
  switch (row.status) {
    case "ignored":
    case "cooldown": return NOTHING;
    // Ohne Zustellung ging nichts an das Overlay, etwa bei einer Regel nur mit Aktionen.
    case "done": return typeof row.delivery_id === "string" ? "Im Overlay angekommen." : NOTHING;
    case "delegated": return "An Topfi gesendet.";
    case "failed": return "Alert fehlgeschlagen. Grund unter „Ereignisse“.";
    case "expired": return "Alert nicht abgespielt. Grund unter „Ereignisse“.";
    case "queued": return connected === false ? "Kein Overlay verbunden." : null;
    default: return null;
  }
}

let latest = 0;

/** Fragt dem Test nach und meldet das Ergebnis; ein neuerer Test löst den älteren ab. */
export async function reportTest(channelId: string, sent: TestAccepted | undefined): Promise<void> {
  const run = ++latest;
  if (!sent?.message_id) return;
  const api = `/api/c/${encodeURIComponent(channelId)}`;
  const until = Date.now() + TEST_WAIT_MS;
  let outcome: string | null = null;
  while (outcome === null && Date.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    if (run !== latest) return;
    if (sent.accepted === false) { outcome = NOTHING; break; }
    try {
      const { events } = await request<{ events?: TestRow[] }>(`${api}/events?limit=50`);
      const row = events?.find((entry) => entry.message_id === sent.message_id);
      if (!row) continue;
      const connected = row.status !== "queued" ? undefined
        : (await request<{ overlay_socket?: { connected?: boolean } }>(`${api}/status`)).overlay_socket?.connected;
      outcome = testOutcome(row, connected);
    } catch { /* Die nächste Runde fragt wieder. */ }
  }
  // Eine Meldung mit „Rückgängig“ wird nicht verdrängt.
  if (run === latest && !getToastSnapshot()?.action) toast(outcome ?? "Noch keine Rückmeldung.", outcome ? "status" : "hint");
}
