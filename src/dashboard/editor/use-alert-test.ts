import { displayError, request } from "../data/api";
import { useWrite } from "../data/writes";
import { toast } from "../shell/toast";

/** Ein Test, der einen bestimmten gespeicherten Alert im Overlay abspielt. Wo er läuft, entscheidet der Server. */
export interface AlertTest {
  type: string;
  forceAlertId: number;
  forceAlertRecordId: string;
  forceMediaId?: number;
  fields?: Record<string, unknown>;
}

export const alertTestFailed = (error: unknown): void => toast(`Test konnte nicht gesendet werden: ${displayError(error)}`, "error");

/** Fragt bei laufendem Stream nach, außer `run` bekommt die Antwort schon mit. */
export function useAlertTest(channelId: string, onError: (error: unknown, test: AlertTest) => void = alertTestFailed) {
  return useWrite<AlertTest, unknown>({
    ask: "test",
    channelId,
    resource: "alert-test",
    fn: ({ type, forceAlertId, forceAlertRecordId, forceMediaId, fields }) =>
      request<unknown>(`/api/c/${encodeURIComponent(channelId)}/test`, {
        method: "POST",
        body: { type, force_alert_id: forceAlertId, force_alert_record_id: forceAlertRecordId,
          ...(forceMediaId !== undefined ? { force_media_id: forceMediaId } : {}), ...(fields ? { fields } : {}) }
      }),
    onError
  });
}
