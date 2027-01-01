export interface ApiErrorData {
  error?: string;
  fields?: Array<{ field?: string; code?: string; values?: string[] }>;
  [key: string]: unknown;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly data: ApiErrorData | null;

  constructor(status: number, code: string, data: ApiErrorData | null = null) {
    super(code);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.data = data;
  }
}

/** Auch mit 5xx ist bei diesen Codes sicher, dass nichts gespeichert ist. */
export const refusedCodes: ReadonlySet<string> = new Set(["change_log_failed", "authorization_unavailable"]);

export type ApiRequestInit = Omit<RequestInit, "body"> & { body?: unknown };

export async function request<T = unknown>(path: string, init: ApiRequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  let body = init.body as BodyInit | null | undefined;
  if (body !== undefined && typeof body !== "string" && !(body instanceof FormData) &&
      !(body instanceof Blob) && !(body instanceof URLSearchParams) && !(body instanceof ArrayBuffer)) {
    headers.set("content-type", "application/json");
    body = JSON.stringify(body);
  }
  const response = await fetch(path, {
    ...init,
    body,
    headers,
    credentials: init.credentials ?? "same-origin"
  });
  if (response.status === 204) return null as T;
  const text = await response.text();
  let data: unknown = null;
  if (text) {
    try { data = JSON.parse(text) as unknown; }
    catch { data = { message: text }; }
  }
  if (!response.ok) {
    const errorData = isRecord(data) ? data as ApiErrorData : null;
    throw new ApiError(response.status, errorData?.error ?? "request_failed", errorData);
  }
  return data as T;
}

const historyMessages: Record<string, string> = {
  change_history_full: "Der Änderungsverlauf ist voll, deshalb wurde nichts geändert. Löschen und Entfernen geht wieder, " +
    "sobald ältere Einträge nach 90 Tagen ablaufen.",
  change_log_failed: "Die Änderung ließ sich nicht im Änderungsverlauf festhalten und wurde deshalb nicht ausgeführt. " +
    "Bitte erneut versuchen."
};

/** Why the change history refused a change; undefined for any other error. For places that have a text of their own. */
export function historyError(error: unknown): string | undefined {
  return error instanceof ApiError ? historyMessages[error.code] : undefined;
}

export function displayError(error: unknown): string {
  const apiError = error instanceof ApiError ? error : null;
  const code = apiError?.code ?? "request_failed";
  const messages: Record<string, string> = {
    ...historyMessages,
    unauthorized: "Melde dich an, um fortzufahren.",
    forbidden: "Du darfst diese Änderung nicht vornehmen.",
    not_authorized: "Für diese Aktion fehlt die Twitch-Autorisierung.",
    revision_conflict: "Die Einstellungen wurden zwischenzeitlich geändert.",
    record_identity_conflict: "Der Eintrag wurde zwischenzeitlich ersetzt.",
    alert_limit: "Die maximale Anzahl an Alerts ist erreicht.",
    alert_name_exists: "Ein Alert mit diesem Namen existiert bereits.",
    in_use: "Der Eintrag wird noch verwendet.",
    list_limit: "Die maximale Anzahl an Listen ist erreicht.",
    list_member_limit: "Die maximale Anzahl an Listeneinträgen ist erreicht.",
    list_name_exists: "Eine Liste mit diesem Namen existiert bereits.",
    delete_locked: "Löschen und Entfernen ist vorübergehend gesperrt. Bitte später erneut versuchen.",
    media_delete_pending: "Das Medium ist bereits gelöscht.",
    media_not_in_trash: "Das Medium liegt nicht mehr im Papierkorb.",
    change_not_found: "Der Eintrag im Verlauf ist abgelaufen.",
    authorization_unavailable: "Die Berechtigung ließ sich gerade nicht prüfen. Bitte erneut versuchen.",
    channel_suspended: "Der Kanal ist gesperrt. Es wird nichts gesendet.",
    invalid_test_event: "Der Test konnte nicht zusammengestellt werden.",
    replay_blocked: "Dieses Event kann nicht erneut abgespielt werden.",
    replay_scene_unavailable: "Die Alert-Szene ist nicht verfügbar.",
    replay_overlay_gone: "Der Alert ist gelöscht, und die Szenen, in denen er lief, gibt es nicht mehr.",
    alert_not_in_scene: "Dieser Alert ist in keiner Szene eingeschaltet.",
    rule_limit: "Die maximale Anzahl an Regeln ist erreicht.",
    topfi_integration_unavailable: "Die Topfi-Integration ist derzeit nicht verfügbar.",
    request_failed: "Die Anfrage konnte nicht abgeschlossen werden.",
    network_error: "Die Anfrage konnte nicht abgeschlossen werden. Bitte erneut versuchen."
  };
  if (messages[code]) return messages[code]!;
  const firstField = apiError?.data?.fields?.[0];
  if (firstField?.code === "user_not_found" && Array.isArray(firstField.values)) {
    return `Nicht gefunden: ${firstField.values.join(", ")}.`;
  }
  if (firstField?.code === "counter_deleted") {
    return "Diese Regel verweist auf einen gelöschten Zähler. Wähle einen bestehenden Zähler oder entferne die Aktion.";
  }
  if (firstField?.field === "force_alert_id" && firstField.code === "not_found") {
    return "Dieser Alert ist nicht gespeichert oder wurde gelöscht oder ersetzt. Lade die Alerts neu oder speichere ihn, bevor du ihn testest.";
  }
  if (firstField?.field === "force_media_id" && firstField.code === "not_in_list") {
    return "Das gewählte Medium steht nicht in der gespeicherten Liste. Speichere den Alert und teste erneut.";
  }
  if (firstField?.code === "range") return "Ein Zahlenwert liegt außerhalb des erlaubten Bereichs.";
  if (firstField?.code === "twitch_id") return "Die Twitch-Nutzer-ID darf nur aus Ziffern bestehen.";
  if (firstField?.code === "text") return "Bitte prüfe den Namen oder Text.";
  return "Die Änderung konnte nicht gespeichert werden.";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
