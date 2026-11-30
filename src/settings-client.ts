import { validateUpload } from "./editor";
import { GOOGLE_TTS_VOICES } from "./shared/voice";

// API responses are JSON documents with route-specific shapes that are not generated from a schema.
/* eslint-disable @typescript-eslint/no-explicit-any */

type SettingsClientConfig = {
  channelId: string;
  eventTypes?: string[];
  logTypes?: string[];
  eventLabels?: Record<string, string>;
  actionLabels?: Record<string, string>;
  catalog?: Record<string, Array<{ field: string; label: string }>>;
};

export function initSettingsPage(root: HTMLElement, cfg: SettingsClientConfig,
  checkUpload: typeof validateUpload, voiceOptions: readonly string[]): void {
  const doc = root.ownerDocument;
  const win = doc.defaultView!;
  const api = `/api/c/${encodeURIComponent(cfg.channelId)}`;
  const $ = <T>(selector: string): T | null => doc.querySelector(selector) as unknown as T | null;
  const toast = $<HTMLElement>("[data-toast]");
  const sectionButtons = [...doc.querySelectorAll<HTMLButtonElement>("[data-section]")];
  const panels = [...doc.querySelectorAll<HTMLElement>("[data-panel]")];
  let activePanel = "rules";
  let narrowSettingsLayout = win.innerWidth < 1280;
  let lists: Array<{ id: number; record_id: string; name: string; system: boolean; revision: number }> = [];
  let activeList: typeof lists[number] | null = null;
  let memberCursor = 0;
  let memberLoadToken = 0;
  let nextCursor: string | null = null;
  let mediaItems: Array<any> = [];
  let mediaLoadToken = 0;
  let config: Record<string, any> = {};
  let savedConfig: Record<string, any> = {};
  let configRevision = 1;
  let configDirty = false;
  let blockTermsConflict = false;
  let voice = voiceOptions[0] ?? "";
  let savedVoice = voiceOptions[0] ?? "";
  let voiceDirty = false;
  let rulesDirty = false;
  let rulesValid = true;
  let topfi: any = null;
  let savedTopfi: any = null;
  let topfiDirty = false;
  let toastTimer: number | undefined;
  let uploadQueue: Promise<void> = Promise.resolve();
  let uploadsPending = 0;
  let eventLogEntries: any[] = [];
  let eventLogBefore: number | null = null;
  let eventLogSelected: number | null = null;
  let eventLogRequest = 0;
  let eventLogDetailRequest = 0;
  let eventLogAppliedFilters: string | null = null;
  let eventLogAppliedPeriod: string | null = null;

  async function requestAt(url: string, method = "GET", body?: unknown, headers?: Record<string, string>): Promise<any> {
    const response = await fetch(url, {
      method, credentials: "same-origin",
      headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
    const data: any = response.status === 204 ? null : await response.json();
    if (!response.ok) {
      const code = String(data?.error ?? "request_failed");
      const error = new Error(displayError(code)) as Error & { status: number; data: any; code: string };
      error.status = response.status; error.data = data; error.code = code; throw error;
    }
    return data;
  }

  function request(path: string, method = "GET", body?: unknown, headers?: Record<string, string>): Promise<any> {
    return requestAt(api + path, method, body, headers);
  }

  function requestGlobal(path: string, method = "GET", body?: unknown): Promise<any> {
    return requestAt(path, method, body);
  }

  async function copyText(selector: string, message: string): Promise<void> {
    const element = $<HTMLElement>(selector);
    const value = element instanceof win.HTMLInputElement ? element.value : element?.textContent?.trim() ?? "";
    if (!value) return;
    try { await win.navigator.clipboard.writeText(value); say(message); }
    catch { say("Kopieren nicht möglich.", "error"); }
  }

  function copy<T>(value: T): T {
    return typeof structuredClone === "function" ? structuredClone(value) : JSON.parse(JSON.stringify(value)) as T;
  }

  function say(text: string, kind: "status" | "error" = "status"): void {
    if (!toast) return;
    toast.textContent = text; toast.dataset.kind = kind; toast.hidden = false;
    toast.setAttribute("role", kind === "error" ? "alert" : "status");
    toast.setAttribute("aria-live", kind === "error" ? "assertive" : "polite");
    if (toastTimer !== undefined) win.clearTimeout(toastTimer);
    toastTimer = win.setTimeout(() => { toast.hidden = true; toastTimer = undefined; }, 4_000);
  }

  const eventSubMessages: Record<string, { text: string; error?: boolean }> = {
    ok: { text: "Twitch wurde autorisiert und EventSub ist eingerichtet." },
    partial: { text: "Twitch wurde autorisiert, aber einige EventSub-Abos konnten nicht eingerichtet werden.", error: true },
    skipped_local: { text: "Twitch wurde autorisiert. Die EventSub-Einrichtung folgt beim Bereitstellen." },
    reconcile_failed: { text: "Twitch wurde autorisiert, aber die EventSub-Abos konnten nicht abgeglichen werden.", error: true }
  };

  function takeEventSubResult(): string | null {
    const params = new URLSearchParams(win.location.search);
    const status = params.get("eventsub");
    if (!status || !Object.hasOwn(eventSubMessages, status)) return null;
    params.delete("eventsub");
    const query = params.toString();
    win.history.replaceState(null, "", `${win.location.pathname}${query ? `?${query}` : ""}${win.location.hash}`);
    return status;
  }

  let pendingEventSubResult = takeEventSubResult();

  function showEventSubResult(sync: any, channel: any): void {
    const status = pendingEventSubResult;
    if (!status) return;
    pendingEventSubResult = null;
    const expectedSyncStatus: Record<string, string> = {
      ok: "ok", partial: "partial", skipped_local: "skipped_local", reconcile_failed: "failed"
    };
    const updatedAt = sync?.updatedAt;
    const age = Date.now() - updatedAt;
    if (sync?.status !== expectedSyncStatus[status] || !Number.isSafeInteger(updatedAt) || age < 0 ||
        age > 10 * 60 * 1_000 || channel?.oauth?.status !== "authorized") return;
    const result = eventSubMessages[status]!;
    say(result.text, result.error ? "error" : "status");
  }

  function showConfigConflict(): void {
    if (!toast) return;
    if (toastTimer !== undefined) win.clearTimeout(toastTimer);
    toastTimer = undefined;
    toast.replaceChildren(doc.createTextNode("Konflikt: Die Einstellungen wurden zwischenzeitlich geändert. "));
    const reload = doc.createElement("button");
    reload.type = "button"; reload.textContent = "Neu laden";
    reload.addEventListener("click", () => { void loadConfig().then(() => say("Aktuelle Einstellungen geladen.")); });
    toast.appendChild(reload);
    toast.dataset.kind = "error"; toast.setAttribute("role", "alert"); toast.setAttribute("aria-live", "assertive");
    toast.hidden = false;
  }

  function reserved(selector: string, text: string, error = false): void {
    const slot = $<HTMLElement>(selector);
    if (slot) {
      const isCode = /^[a-z][a-z0-9_]+$/u.test(text);
      slot.textContent = isCode ? displayError(text) : text;
      slot.dataset.kind = error ? "error" : "ok";
      slot.hidden = true;
    }
    say(/^[a-z][a-z0-9_]+$/u.test(text) ? displayError(text) : text, error ? "error" : "status");
  }

  function displayError(code: string): string {
    const messages: Record<string, string> = {
      not_authorized: "Twitch muss neu autorisiert werden.", topfi_not_configured: "Topfi ist nicht konfiguriert.",
      forbidden: "Du hast keine Berechtigung für diese Aktion.", list_not_found: "Die Liste ist nicht mehr verfügbar.",
      list_name_exists: "Dieser Listenname wird bereits verwendet.", user_not_found: "Ein Twitch-Konto wurde nicht gefunden.",
      request_failed: "Die Anfrage konnte nicht abgeschlossen werden.", upload_failed: "Der Upload ist fehlgeschlagen.",
      channel_unavailable: "Der Kanal ist gerade nicht verfügbar.", voice_policy_rejected: "Der Testsatz wurde von der Text-Richtlinie abgelehnt.",
      media_delete_failed: "Das Medium konnte nicht gelöscht werden.", alert_name_exists: "Ein Alert mit diesem Namen existiert bereits.",
      revision_conflict: "Die Einstellungen wurden zwischenzeitlich geändert.", record_identity_conflict: "Der Datensatz wurde zwischenzeitlich ersetzt.",
      unsupported_type: "Dieser Dateityp wird nicht unterstützt.", media_limit: "Der Medienspeicher dieses Kanals ist voll.",
      list_name_invalid: "Der Listenname ist ungültig.", member_not_found: "Das Mitglied wurde nicht gefunden."
    };
    return messages[code] ?? "Die Aktion konnte nicht abgeschlossen werden.";
  }

  function announceConfig(revision: number, nextConfig: Record<string, unknown>): void {
    const blockTerms = Array.isArray(nextConfig.block_terms) ? nextConfig.block_terms : [];
    doc.dispatchEvent(new win.CustomEvent("alertwerk:config-revision", {
      detail: { revision, config: nextConfig, block_terms: blockTerms }
    }));
  }

  function setPanel(name: string, focus = false): void {
    const editorDirty = $<HTMLElement>("[data-page-save]")?.dataset.editorDirty === "true";
    if (activePanel === "alerts" && name !== "alerts" && editorDirty &&
        !win.confirm("Im Alert-Editor gibt es ungespeicherte Änderungen. Trotzdem den Bereich wechseln?")) return;
    activePanel = name;
    const sectionLayout = $<HTMLElement>(".section-layout"); if (sectionLayout) sectionLayout.dataset.activePanel = name;
    for (const button of sectionButtons) {
      const selected = button.dataset.section === name;
      button.setAttribute("aria-selected", String(selected));
      button.tabIndex = selected ? 0 : -1;
    }
    for (const panel of panels) panel.hidden = panel.dataset.panel !== name;
    const heading = $<HTMLElement>(`[data-panel-heading="${name}"]`);
    const title = $<HTMLElement>("[data-current-section]");
    if (title && heading) title.textContent = heading.textContent ?? "Einstellungen";
    const aside = $<HTMLElement>("[data-settings-aside]"); if (aside) aside.hidden = name === "alerts" || name === "event-log";
    const asideDetails = aside?.querySelector<HTMLDetailsElement>("details");
    if (asideDetails) asideDetails.open = !narrowSettingsLayout;
    const ruleTest = $<HTMLElement>("[data-rule-test]"); if (ruleTest) ruleTest.hidden = name !== "rules";
    const genericTest = $<HTMLElement>("[data-generic-test]"); if (genericTest) genericTest.hidden = name === "rules" || name === "alerts";
    const savebar = $<HTMLElement>(".savebar");
    if (savebar) savebar.dataset.readonly = String(name === "event-log" || name === "connection");
    if (focus) sectionButtons.find((button) => button.dataset.section === name)?.focus({ preventScroll: true });
    updateSaveBar();
    doc.dispatchEvent(new win.CustomEvent("alertwerk:section", { detail: { panel: name } }));
    if (name === "media") void loadMedia();
    if (name === "event-log") void loadEventLog(false);
  }

  win.addEventListener("resize", () => {
    const nextNarrow = win.innerWidth < 1280;
    if (nextNarrow === narrowSettingsLayout) return;
    narrowSettingsLayout = nextNarrow;
    const details = $<HTMLDetailsElement>("[data-settings-aside] details");
    if (details) details.open = !nextNarrow;
  });

  function eventLogFilters(): string {
    const params = new URLSearchParams();
    const type = $<HTMLSelectElement>("[data-log-type]")?.value ?? "";
    const status = $<HTMLSelectElement>("[data-log-status]")?.value ?? "";
    const origin = $<HTMLSelectElement>("[data-log-origin]")?.value ?? "all";
    const period = $<HTMLSelectElement>("[data-log-period]")?.value ?? "today";
    const from = $<HTMLInputElement>("[data-log-from]")?.value ?? "";
    const to = $<HTMLInputElement>("[data-log-to]")?.value ?? "";
    const user = $<HTMLInputElement>("[data-log-user]")?.value.trim() ?? "";
    const now = Date.now();
    if (period === "today") {
      const start = new Date(); start.setHours(0, 0, 0, 0);
      params.set("from", String(start.getTime()));
    } else if (period === "24h") params.set("from", String(now - 24 * 60 * 60 * 1_000));
    else if (period === "7d") params.set("from", String(now - 7 * 24 * 60 * 60 * 1_000));
    else if (period === "custom") {
      if (from) params.set("from", String(Date.parse(from)));
      if (to) params.set("to", String(Date.parse(to) + 59_999));
    }
    if (type) params.set("type", type);
    if (status) params.set("status", status);
    if (origin !== "all") params.set("test", origin);
    if (user) params.set("user", user);
    return params.toString();
  }

  function refreshEventLogRange(): void {
    if (eventLogAppliedFilters === null) return;
    const params = new URLSearchParams(eventLogAppliedFilters);
    const now = Date.now();
    if (eventLogAppliedPeriod === "today") {
      const start = new Date(now); start.setHours(0, 0, 0, 0);
      params.set("from", String(start.getTime()));
    } else if (eventLogAppliedPeriod === "24h") params.set("from", String(now - 24 * 60 * 60 * 1_000));
    else if (eventLogAppliedPeriod === "7d") params.set("from", String(now - 7 * 24 * 60 * 60 * 1_000));
    eventLogAppliedFilters = params.toString();
  }

  function eventTime(value: unknown): string {
    if (typeof value !== "number" || !Number.isFinite(value)) return "–";
    return new Intl.DateTimeFormat("de-DE", { dateStyle: "short", timeStyle: "medium" }).format(new Date(value));
  }

  function eventClockTime(value: unknown): string {
    if (typeof value !== "number" || !Number.isFinite(value)) return "–";
    return new Intl.DateTimeFormat("de-DE", { hour: "2-digit", minute: "2-digit", second: "2-digit" }).format(new Date(value));
  }

  const eventStatusLabels: Record<string, string> = {
    queued: "In Warteschlange", playing: "Wird abgespielt", pending_eval: "Wird geprüft", done: "Abgeschlossen",
    expired: "Abgelaufen", failed: "Fehlgeschlagen", ignored: "Ignoriert", cooldown: "Cooldown aktiv",
    delegating: "Wird übergeben", delegated: "Übergeben", active: "Aktiv", enabled: "Aktiv", unknown: "Unbekannt"
  };
  const eventActionStateLabels: Record<string, string> = {
    pending: "Ausstehend", running: "Läuft", done: "Erledigt", failed: "Fehlgeschlagen", unknown: "Unbekannt", skipped: "Übersprungen"
  };
  const eventPhaseLabels: Record<string, string> = { prep: "Vorbereitung", sent: "Gestartet", stopping: "Wird beendet" };
  const eventReasonLabels: Record<string, string> = {
    no_rule: "Keine passende Regel", no_fallback: "Kein Rückfall-Alert verfügbar", blocked: "Durch Sperrliste blockiert",
    cooldown: "Cooldown aktiv", pending_eval: "Prüfung ausstehend", remote_eval_expired: "Prüfung abgelaufen",
    policy: "Durch Richtlinie blockiert", unavailable: "Nicht verfügbar", unconfigured: "Nicht konfiguriert",
    malformed_event: "Ereignisdaten ungültig", gift_recipient: "Geschenk-Empfänger", platform_gift: "Twitch-Geschenk",
    merged_user: "Mitgliedschaftsereignisse zusammengeführt", replay: "Wiedergabe", not_authorized: "Twitch muss neu autorisiert werden.",
    replay_scene_unavailable: "Keine gespeicherte Szene vorhanden", replay_blocked: "Durch Sperrliste oder Sperrbegriffe blockiert",
    replay_rate_limited: "Zu viele Wiedergaben. Bitte warte eine Minute.", replay_queue_full: "Die Wiedergabe-Warteschlange ist voll.",
    replay_event_not_found: "Ereignis nicht mehr verfügbar"
  };
  const eventOutcomeLabels: Record<string, string> = {
    miss: "Trifft nicht zu", matched: "Passt", cooldown: "Cooldown aktiv", pending: "Prüfung ausstehend", not_checked: "Nicht geprüft"
  };
  const eventOperatorLabels: Record<string, string> = {
    eq: "ist", neq: "ist nicht", gte: "mindestens", lte: "höchstens", between: "zwischen", in: "ist einer von",
    nin: "ist keiner von", contains: "enthält", in_list: "ist in Liste", not_in_list: "ist nicht in Liste"
  };

  function eventTypeLabel(value: unknown): string {
    return typeof value === "string" ? cfg.eventLabels?.[value] ?? "Weiteres Ereignis" : "Weiteres Ereignis";
  }

  function eventStatusLabel(value: unknown): string {
    return typeof value === "string" ? eventStatusLabels[value] ?? "Unbekannt" : "Unbekannt";
  }

  function eventReasonLabel(value: unknown): string {
    if (typeof value !== "string") return "–";
    if (cfg.eventLabels?.[value]) return cfg.eventLabels[value];
    if (eventReasonLabels[value]) return eventReasonLabels[value];
    return /^[a-z][a-z0-9_]{0,63}$/u.test(value) ? `Weitere Information (${value})` : "Weitere Information";
  }

  function eventActionLabel(value: unknown): string {
    return typeof value === "string" ? cfg.actionLabels?.[value] ?? "Weitere Aktion" : "Weitere Aktion";
  }

  function eventPhaseLabel(value: unknown): string {
    return typeof value === "string" ? eventPhaseLabels[value] ?? "Bearbeitung" : "";
  }

  function eventActionStateLabel(value: unknown): string {
    return typeof value === "string" ? eventActionStateLabels[value] ?? "Unbekannt" : "Unbekannt";
  }

  function eventHistoryLabel(value: unknown): string {
    if (typeof value !== "string") return "Unbekannt";
    const [status, phase] = value.split("/", 2);
    return `${eventStatusLabel(status)}${phase ? ` · ${eventPhaseLabel(phase)}` : ""}`;
  }

  function localizeEventPayload(value: unknown): unknown { return value; }

  function eventLogState(text: string, error = false): void {
    say(text, error ? "error" : "status");
  }

  function renderEventLogRows(): void {
    const list = $<HTMLElement>("[data-event-log-list]");
    if (!list) return;
    list.replaceChildren();
    if (eventLogEntries.length === 0) {
      const empty = doc.createElement("p"); empty.className = "muted"; empty.textContent = "Keine passenden Ereignisse.";
      list.appendChild(empty);
    } else {
      const table = doc.createElement("table"); table.className = "event-log-table";
      const head = doc.createElement("thead"); const heading = doc.createElement("tr");
      for (const label of ["Zeit", "Typ", "Nutzer · Inhalt", "Regel", "Status"]) {
        const cell = doc.createElement("th"); cell.scope = "col"; cell.textContent = label; heading.appendChild(cell);
      }
      head.appendChild(heading); table.appendChild(head);
      const body = doc.createElement("tbody");
      for (const entry of eventLogEntries) {
        const row = doc.createElement("tr");
        const button = doc.createElement("button"); button.type = "button"; button.className = "event-log-row";
        button.dataset.eventSeq = String(entry.seq);
        button.setAttribute("aria-pressed", String(entry.seq === eventLogSelected));
        const status = eventStatusLabel(entry.status);
        const values = [eventClockTime(entry.received_at), eventTypeLabel(entry.type),
          `${entry.user_name ? `${entry.user_name} · ` : ""}${entry.summary ?? "–"}`,
          entry.rule_name ?? (entry.rule_id ? "Regel zugeordnet" : "–"),
          `${status}${entry.is_test ? " · Test" : ""}${entry.replay_of ? " · Wiederholung" : ""}`];
        const first = doc.createElement("td"); first.className = "event-log-time mono";
        button.textContent = String(values[0]); button.title = eventTime(entry.received_at);
        button.setAttribute("aria-label", `Details zu ${values.slice(1).join(", ")}`);
        button.addEventListener("click", () => { void openEventLogDetail(entry.seq); });
        first.appendChild(button); row.appendChild(first);
        for (const [index, value] of values.slice(1).entries()) {
          const cell = doc.createElement("td");
          cell.title = String(value);
          if (index === 3) {
            const chip = doc.createElement("span"); chip.className = "status-chip";
            chip.dataset.state = entry.status === "done" || entry.status === "delegated" ? "ok" :
              entry.status === "failed" || entry.status === "expired" ? "error" : "warning";
            chip.textContent = String(value); chip.title = String(value); cell.appendChild(chip);
          } else cell.textContent = String(value);
          row.appendChild(cell);
        }
        body.appendChild(row);
      }
      table.appendChild(body); list.appendChild(table);
    }
    const more = $<HTMLButtonElement>("[data-log-more]"); if (more) more.hidden = eventLogBefore === null;
    const count = $<HTMLElement>("[data-log-count]");
    if (count) count.textContent = `${String(eventLogEntries.length)} ${eventLogEntries.length === 1 ? "Ereignis" : "Ereignisse"}`;
  }

  async function loadEventLog(older: boolean, applyDraft = false): Promise<void> {
    const token = ++eventLogRequest;
    if (!older) {
      if (applyDraft || eventLogAppliedFilters === null) {
        eventLogAppliedFilters = eventLogFilters();
        eventLogAppliedPeriod = $<HTMLSelectElement>("[data-log-period]")?.value ?? "today";
      } else refreshEventLogRange();
      eventLogEntries = []; eventLogBefore = null;
      clearEventLogDetail(false);
      renderEventLogRows();
    }
    eventLogState("Ereignisse werden geladen …");
    try {
      const params = new URLSearchParams(eventLogAppliedFilters ?? "");
      if (older && eventLogBefore !== null) params.set("before", String(eventLogBefore));
      const result = await request(`/events?${params.toString()}`);
      if (token !== eventLogRequest) return;
      const entries = Array.isArray(result.events) ? result.events : [];
      eventLogEntries = older ? [...eventLogEntries, ...entries] : entries;
      eventLogBefore = Number.isSafeInteger(result.next_before) ? result.next_before : null;
      renderEventLogRows();
      eventLogState(eventLogEntries.length ? "Ereignisse geladen." : "Keine passenden Ereignisse.");
    } catch (error) {
      if (token === eventLogRequest) eventLogState(`Event-Log konnte nicht geladen werden: ${(error as Error).message}`, true);
    }
  }

  function appendEventSection(parent: HTMLElement, title: string): HTMLElement {
    const heading = doc.createElement("h3"); heading.textContent = title; parent.appendChild(heading);
    const section = doc.createElement("section"); parent.appendChild(section); return section;
  }

  function appendEventPairs(parent: HTMLElement, pairs: Array<[string, unknown]>): void {
    const dl = doc.createElement("dl");
    for (const [label, value] of pairs) {
      const dt = doc.createElement("dt"); dt.textContent = label;
      const dd = doc.createElement("dd");
      const text = value === null || value === undefined || value === "" ? "–" : String(value);
      if (label === "Nachrichten-ID" && text !== "–") {
        dd.className = "event-message-id";
        const code = doc.createElement("code"); code.className = "mono"; code.title = text;
        code.textContent = text.length > 12 ? `${text.slice(0, 4)}…${text.slice(-4)}` : text;
        const copy = doc.createElement("button"); copy.type = "button"; copy.className = "event-copy-id";
        copy.dataset.messageIdCopy = "true"; copy.setAttribute("aria-label", "Nachrichten-ID kopieren");
        copy.title = "Nachrichten-ID kopieren"; copy.textContent = "Kopieren";
        copy.addEventListener("click", () => {
          void win.navigator.clipboard.writeText(text).then(() => say("Nachrichten-ID kopiert."))
            .catch(() => say("Kopieren nicht möglich.", "error"));
        });
        dd.appendChild(code); dd.appendChild(copy);
      } else {
        dd.textContent = text;
        if (["Empfangen", "Ereigniszeit", "Abgespielt um", "Abspiel-ID"].includes(label)) dd.classList.add("mono");
      }
      dl.appendChild(dt); dl.appendChild(dd);
    }
    parent.appendChild(dl);
  }

  function appendEventJson(parent: HTMLElement, value: unknown, label = "Payload anzeigen"): void {
    const details = doc.createElement("details"); details.className = "event-json";
    const summary = doc.createElement("summary"); summary.textContent = label;
    const pre = doc.createElement("pre"); pre.textContent = JSON.stringify(value ?? null, null, 2);
    details.appendChild(summary); details.appendChild(pre); parent.appendChild(details);
  }

  function clearEventLogDetail(returnFocus: boolean): void {
    eventLogDetailRequest += 1;
    const detail = $<HTMLElement>("[data-event-log-detail]");
    const aside = detail?.closest<HTMLElement>("aside");
    const layout = detail?.closest<HTMLElement>(".event-log-layout");
    const replay = $<HTMLButtonElement>("[data-log-replay]");
    const close = $<HTMLButtonElement>("[data-log-close]");
    const previousSelection = eventLogSelected;
    eventLogSelected = null;
    if (detail) {
      detail.replaceChildren(Object.assign(doc.createElement("p"), { className: "muted", textContent: "Wähle ein Ereignis aus der Liste." }));
      detail.setAttribute("aria-busy", "false");
    }
    if (aside) aside.dataset.open = "false";
    if (layout) delete layout.dataset.detailOpen;
    if (replay) replay.disabled = true;
    if (replay) replay.hidden = true;
    if (close) close.hidden = true;
    renderEventLogRows();
    if (returnFocus && previousSelection !== null) {
      $<HTMLButtonElement>(`button[data-event-seq="${String(previousSelection)}"]`)?.focus({ preventScroll: true });
    }
  }

  async function openEventLogDetail(seq: number): Promise<void> {
    const detailToken = ++eventLogDetailRequest;
    eventLogSelected = seq; renderEventLogRows();
    const detail = $<HTMLElement>("[data-event-log-detail]");
    const aside = detail?.closest<HTMLElement>("aside");
    const layout = detail?.closest<HTMLElement>(".event-log-layout");
    const replay = $<HTMLButtonElement>("[data-log-replay]");
    const close = $<HTMLButtonElement>("[data-log-close]");
    if (!detail) return;
    if (aside) aside.dataset.open = "true";
    if (layout) layout.dataset.detailOpen = "true";
    if (close) close.hidden = false;
    if (replay) replay.hidden = false;
    detail.textContent = "Ereignisdetails werden geladen …";
    detail.setAttribute("aria-busy", "true");
    if (replay) replay.disabled = true;
    $<HTMLElement>("[data-event-log-detail-heading]")?.focus({ preventScroll: true });
    try {
      const result = await request(`/events/${String(seq)}`);
      if (detailToken !== eventLogDetailRequest || eventLogSelected !== seq) return;
      const event = result.event ?? {};
      const playback = result.playback ?? {};
      detail.replaceChildren();
      const input = appendEventSection(detail, "Eingang");
      appendEventPairs(input, [["Quelle / Version", `${event.is_test ? "Test" : "Echt"} · ${event.version ?? "–"}`],
        ["Nachrichten-ID", event.message_id], ["Empfangen", eventTime(event.received_at)], ["Ereigniszeit", eventTime(event.occurred_at)],
        ["Nutzer", event.user_name ?? event.user_login], ["Quelle", event.is_test ? "Test" : "Echt"],
        ["Gesperrt", event.blocked ? "Ja" : "Nein"], ["Wiederholung von", event.replay_of ?? null],
        ["Ausgelöst von", event.replayed_by ?? null]]);
      appendEventJson(input, localizeEventPayload(event.payload));

      const routing = appendEventSection(detail, "Routing");
      const rules = Array.isArray(result.trace?.rules) ? result.trace.rules : [];
      const selectedRule = rules.find((rule: any) => rule.id === event.rule_id);
      const ruleName = selectedRule?.name ?? (event.rule_id ? "Regel zugeordnet" : "Keine passende Regel");
      appendEventPairs(routing, [["Grund", eventReasonLabel(result.trace?.reason)], ["Ausgewählte Regel", ruleName],
        ["Variante", event.choice_index ?? null]]);
      if (rules.length === 0) { const empty = doc.createElement("p"); empty.className = "muted"; empty.textContent = "Keine Regel geprüft."; routing.appendChild(empty); }
      for (const [index, rule] of rules.entries()) {
        const article = doc.createElement("article");
        const heading = doc.createElement("h4");
        const position = Number.isSafeInteger(rule.position) ? Number(rule.position) + 1 : index + 1;
        heading.textContent = `Schritt ${String(position)} · ${rule.name ?? "Unbenannt"}`;
        article.appendChild(heading);
        appendEventPairs(article, [["Ergebnis", eventOutcomeLabels[rule.outcome] ?? "Nicht geprüft"],
          ["Cooldown", rule.cooldown ? `${rule.cooldown.state === "clear" ? "Nicht aktiv" : rule.cooldown.state === "active" ? "Aktiv" : "Übersprungen"}${rule.cooldown.until ? ` · ${eventTime(rule.cooldown.until)}` : ""}` : null],
          ["Variante / Gewicht", rule.choice ? `${rule.choice.index} · ${rule.choice.weight_pct}%` : null]]);
        const conditions = Array.isArray(rule.conditions) ? rule.conditions : [];
        for (const condition of conditions) {
          const field = cfg.catalog?.[event.type]?.find((item) => item.field === condition.field)?.label ?? "Bedingung";
          const resultLabel = condition.result === "true" ? "Erfüllt" : condition.result === "false" ? "Nicht erfüllt" :
            condition.result === "pending" ? "Ausstehend" : condition.result === "failed" ? "Fehlgeschlagen" : "Nicht geprüft";
          const actualValue = localizeEventPayload(condition.actual);
          const actual = actualValue === undefined ? "–" : typeof actualValue === "string" ? actualValue : JSON.stringify(actualValue);
          appendEventPairs(article, [[`${field} ${eventOperatorLabels[condition.op] ?? "ist"}`, `${resultLabel} · ${actual}`]]);
        }
        routing.appendChild(article);
      }

      const play = appendEventSection(detail, "Abspielen");
      const originLabels: Record<string, string> = { template: "Vorlage", claude: "Claude", cache: "Zwischenspeicher" };
      const history = Array.isArray(result.history) ? result.history : [];
      const finished = [...history].reverse().find((entry: any) => ["done", "delegated", "failed", "expired"]
        .includes(String(entry.state ?? entry.status)));
      appendEventPairs(play, [["Status", `${eventStatusLabel(event.status)}${event.phase ? ` · ${eventPhaseLabel(event.phase)}` : ""}`],
        ["Abgespielt um", finished?.at ? eventTime(finished.at) : null],
        ["Abspiel-ID", playback.delivery_id ?? null], ["KI-Ursprung", originLabels[playback.ai_origin] ?? "Automatisch"], ["TTS-Text", playback.tts_text],
        ["Stimme", playback.tts_voice], ["Cache-Treffer", playback.cache_hit === null ? null : playback.cache_hit ? "Ja" : "Nein"]]);
      appendEventJson(play, playback.scene, "Szenen-Daten anzeigen");
      const replayNote = doc.createElement("p"); replayNote.className = "muted replay-note";
      replayNote.textContent = "Nur Overlay: Chat, Webhook, OBS und Zähler laufen nicht erneut.";
      play.appendChild(replayNote);
      for (const entry of history) {
        const item = doc.createElement("p"); item.textContent = `${eventTime(entry.at)} · ${eventHistoryLabel(entry.state ?? entry.status)}${entry.reason ? ` · ${eventReasonLabel(entry.reason)}` : ""}`; play.appendChild(item);
      }

      const actions = appendEventSection(detail, "Aktionen");
      if (!Array.isArray(result.actions) || result.actions.length === 0) { const empty = doc.createElement("p"); empty.className = "muted"; empty.textContent = "Keine Aktionen gespeichert."; actions.appendChild(empty); }
      else for (const action of result.actions) appendEventPairs(actions, [["Aktion", eventActionLabel(action.type)], ["Zustand", eventActionStateLabel(action.state)],
        ["Grund", action.reason ? eventReasonLabel(action.reason) : null], ["HTTP", action.http_status], ["Zeit", eventTime(action.at)]]);
      if (replay) replay.disabled = !playback.scene;
      detail.setAttribute("aria-busy", "false");
    } catch (error) {
      if (detailToken !== eventLogDetailRequest || eventLogSelected !== seq) return;
      detail.textContent = `Ereignisdetails konnten nicht geladen werden: ${(error as Error).message}`;
      detail.setAttribute("aria-busy", "false");
    }
  }

  function dirty(): boolean { return configDirty || voiceDirty || topfiDirty || rulesDirty; }
  function updateSaveBar(): void {
    const save = $<HTMLButtonElement>("[data-page-save]");
    const discard = $<HTMLButtonElement>("[data-page-discard]");
    const state = $<HTMLElement>("[data-page-save-state]");
    if (!save || !discard) return;
    const sectionDirty = activePanel === "rules" ? rulesDirty : activePanel === "lists" ? configDirty :
      activePanel === "voice" ? voiceDirty : activePanel === "topfi" ? topfiDirty : false;
    save.dataset.settingsDirty = String(sectionDirty);
    save.dataset.rulesDirty = String(rulesDirty);
    save.dataset.activeSection = activePanel;
    if (state) state.dataset.dirty = String(sectionDirty || save.dataset.editorDirty === "true" || rulesDirty);
    if (activePanel === "rules") {
      save.disabled = !rulesDirty || !rulesValid; discard.disabled = !rulesDirty;
      if (state) state.textContent = rulesDirty ? "Ungespeicherte Änderungen" : "Alle Änderungen gespeichert";
      return;
    }
    if (activePanel === "alerts") {
      const editorDirty = save.dataset.editorDirty === "true";
      save.disabled = !editorDirty; discard.disabled = !editorDirty;
      if (state) state.textContent = editorDirty ? "Ungespeicherte Änderungen" : "Alle Änderungen gespeichert";
      return;
    }
    save.disabled = !sectionDirty; discard.disabled = !sectionDirty;
    if (state) {
      const hiddenDraft = $<HTMLElement>("[data-page-save]")?.dataset.editorDirty === "true";
      const otherDraft = (configDirty && activePanel !== "lists") || (voiceDirty && activePanel !== "voice") ||
        (topfiDirty && activePanel !== "topfi");
      state.textContent = sectionDirty ? "Ungespeicherte Änderungen" : hiddenDraft ? "Ungespeicherte Änderungen in Alerts" :
        otherDraft ? "Ungespeicherte Änderungen in einem anderen Bereich" : "Alle Änderungen gespeichert";
    }
  }

  async function saveSection(): Promise<void> {
    const panel = activePanel;
    if (panel === "rules") { doc.dispatchEvent(new win.CustomEvent("alertwerk:save-rules")); return; }
    let didSave = false;
    try {
      if (panel === "lists" && configDirty) {
        if (blockTermsConflict) { showConfigConflict(); updateSaveBar(); return; }
        const submittedTerms = readTerms();
        let saved: any;
        try {
          saved = await request("/config", "PUT", { expected_revision: configRevision, block_terms: submittedTerms });
        } catch (error) {
          const issue = error as Error & { status?: number; data?: any };
          if (issue.status === 409 && issue.data?.error === "revision_conflict") {
            showConfigConflict(); updateSaveBar(); return;
          }
          throw error;
        }
        config = { ...(saved.config ?? {}), block_terms: saved.block_terms ?? submittedTerms };
        savedConfig = copy(config); configRevision = saved.revision ?? configRevision + 1;
        blockTermsConflict = false;
        announceConfig(configRevision, config);
        configDirty = JSON.stringify(readTerms()) !== JSON.stringify(submittedTerms);
        didSave = true;
      }
      if (panel === "voice" && voiceDirty) {
        const submittedVoice = voice;
        const saved = await request("/voices", "PUT", { voice: submittedVoice });
        savedVoice = saved.voice; if (voice === submittedVoice) voice = saved.voice;
        doc.dispatchEvent(new win.CustomEvent("alertwerk:default-voice", { detail: { voice: saved.voice } }));
        voiceDirty = voice !== savedVoice; didSave = true;
      }
      if (panel === "topfi" && topfiDirty) {
        const submittedTopfi = copy(topfi);
        savedTopfi = await request("/topfi", "PUT", submittedTopfi);
        topfiDirty = JSON.stringify(topfi) !== JSON.stringify(submittedTopfi); didSave = true;
      }
      if (didSave) say("Änderungen gespeichert.");
    } catch (error) { say((error as Error).message, "error"); }
    updateSaveBar();
  }

  async function loadConfig(): Promise<void> {
    const loaded = await request("/config");
    config = { ...(loaded.config ?? {}), block_terms: loaded.block_terms ?? [] };
    savedConfig = copy(config); configRevision = loaded.revision ?? configRevision;
    blockTermsConflict = false;
    announceConfig(configRevision, config);
    const field = $<HTMLTextAreaElement>("[data-block-terms]");
    if (field) field.value = config.block_terms.join("\n");
    renderBlockTermChips();
    configDirty = false; updateSaveBar();
  }

  function readTerms(): string[] {
    const input = $<HTMLTextAreaElement>("[data-block-terms]");
    return (input?.value ?? "").split(/[\n,]/u).map((term) => term.trim()).filter(Boolean);
  }

  function renderBlockTermChips(): void {
    const chips = $<HTMLElement>("[data-block-term-chips]");
    if (!chips) return;
    chips.replaceChildren();
    for (const term of readTerms()) {
      const chip = doc.createElement("span"); chip.className = "term-chip";
      const text = doc.createElement("span"); text.textContent = term;
      const remove = doc.createElement("button"); remove.type = "button"; remove.className = "term-chip-remove";
      remove.textContent = "×"; remove.setAttribute("aria-label", `Sperrbegriff „${term}“ entfernen`);
      remove.addEventListener("click", () => {
        const field = $<HTMLTextAreaElement>("[data-block-terms]");
        if (!field) return;
        field.value = readTerms().filter((value) => value !== term).join("\n");
        field.dispatchEvent(new win.Event("input", { bubbles: true }));
      });
      chip.appendChild(text); chip.appendChild(remove); chips.appendChild(chip);
    }
  }

  function addBlockTerm(): void {
    const entry = $<HTMLInputElement>("[data-block-term-input]");
    const field = $<HTMLTextAreaElement>("[data-block-terms]");
    const term = entry?.value.trim() ?? "";
    if (!entry || !field || !term) return;
    const terms = readTerms();
    if (terms.some((value) => value.toLocaleLowerCase("de-DE") === term.toLocaleLowerCase("de-DE"))) {
      entry.value = ""; return;
    }
    field.value = [...terms, term].join("\n"); entry.value = "";
    field.dispatchEvent(new win.Event("input", { bubbles: true }));
  }

  function shownListName(name: string): string {
    return name.toLowerCase() === "blocklist" ? "Sperrliste" : name;
  }

  function discardSection(): void {
    if (activePanel === "alerts") return;
    if (activePanel === "lists" && configDirty) {
      const field = $<HTMLTextAreaElement>("[data-block-terms]");
      config = copy(savedConfig); configDirty = false; blockTermsConflict = false;
      if (field) field.value = (Array.isArray(savedConfig.block_terms) ? savedConfig.block_terms : []).join("\n");
      renderBlockTermChips();
    }
    if (activePanel === "voice" && voiceDirty) {
      voice = savedVoice; voiceDirty = false;
      const select = $<HTMLSelectElement>("[data-default-voice]"); if (select) select.value = savedVoice;
    }
    if (activePanel === "topfi" && topfiDirty) { topfi = copy(savedTopfi); topfiDirty = false; renderTopfi(); }
    updateSaveBar();
    const target = activePanel === "lists" ? "[data-list-state]" : activePanel === "voice" ? "[data-voice-status]" : "[data-topfi-status]";
    reserved(target, "Änderungen verworfen.");
  }

  function renderListCards(): void {
    const list = $<HTMLElement>("[data-list-items]");
    if (!list) return;
    list.replaceChildren();
    if (!lists.length) { list.textContent = "Keine Listen vorhanden."; return; }
    for (const item of lists) {
      const row = doc.createElement("div"); row.className = "list-row";
      const select = doc.createElement("button"); select.type = "button"; select.textContent = shownListName(item.name);
      select.setAttribute("aria-pressed", String(activeList?.id === item.id));
      select.addEventListener("click", () => { activeList = item; memberCursor = 0; void loadMembers(); renderListCards(); });
      row.appendChild(select);
      if (item.system) {
        const system = doc.createElement("span"); system.className = "badge"; system.textContent = "Systemliste · nicht löschbar"; row.appendChild(system);
      } else {
        const rename = doc.createElement("button"); rename.type = "button"; rename.textContent = "Umbenennen";
        rename.addEventListener("click", async () => {
          const name = win.prompt("Listenname", item.name)?.trim(); if (!name || name === item.name) return;
          try {
            const saved = await request(`/lists/${String(item.id)}`, "PUT", { name, expected_revision: item.revision, expected_record_id: item.record_id });
            Object.assign(item, saved); renderListCards(); say("Liste umbenannt.");
          } catch (error) { say((error as Error).message, "error"); }
        });
        const remove = doc.createElement("button"); remove.type = "button"; remove.textContent = "Löschen";
        remove.addEventListener("click", async () => {
          if (!win.confirm(`Liste „${item.name}“ löschen?`)) return;
          try {
            await request(`/lists/${String(item.id)}`, "DELETE", { expected_revision: item.revision, expected_record_id: item.record_id });
            lists = lists.filter((entry) => entry.id !== item.id); activeList = lists[0] ?? null;
            renderListCards(); await loadMembers(); say("Liste gelöscht.");
          } catch (error) {
            const issue = error as Error & { data?: any };
            const refs = issue.data?.used_by?.map((entry: any) => entry.name).join(", ");
            say(refs ? `Liste wird noch verwendet: ${refs}` : issue.message, "error");
          }
        });
        row.appendChild(rename); row.appendChild(remove);
      }
      list.appendChild(row);
    }
  }

  async function loadLists(): Promise<void> {
    const data = await request("/lists"); lists = data.lists;
    activeList = lists.find((item: any) => item.id === activeList?.id) ?? lists[0] ?? null;
    renderListCards(); await loadMembers();
  }

  async function loadMembers(): Promise<void> {
    const table = $<HTMLElement>("[data-member-items]");
    if (!table) return;
    const requestToken = ++memberLoadToken;
    const listAtRequest = activeList;
    const blockTerms = $<HTMLElement>("[data-block-terms-wrap]");
    if (blockTerms) blockTerms.hidden = activeList?.name.toLowerCase() !== "blocklist";
    const membersTitle = $<HTMLElement>("[data-members-title]");
    if (membersTitle) membersTitle.textContent = activeList ? `Mitglieder von ${shownListName(activeList.name)}` : "Mitglieder";
    const cursorAtRequest = memberCursor;
    const searchAtRequest = ($<HTMLInputElement>("[data-member-search]")?.value ?? "").trim();
    table.replaceChildren();
    if (!listAtRequest) {
      nextCursor = null;
      const row = doc.createElement("tr"); const cell = doc.createElement("td"); cell.colSpan = 2;
      cell.className = "member-empty"; cell.textContent = "Wähle eine Liste aus."; row.appendChild(cell); table.appendChild(row); return;
    }
    try {
      const params = new URLSearchParams({ limit: "30", after: String(cursorAtRequest) });
      if (searchAtRequest) params.set("search", searchAtRequest);
      const data = await request(`/lists/${String(listAtRequest.id)}/members?${params}`);
      if (requestToken !== memberLoadToken || activeList?.id !== listAtRequest.id || memberCursor !== cursorAtRequest ||
          ($<HTMLInputElement>("[data-member-search]")?.value ?? "").trim() !== searchAtRequest) return;
      nextCursor = data.next_cursor;
      const members = data.members;
      if (!members.length) {
        const row = doc.createElement("tr"); const cell = doc.createElement("td"); cell.colSpan = 2;
        cell.className = "member-empty"; cell.textContent = "Keine passenden Mitglieder."; row.appendChild(cell); table.appendChild(row);
      }
      for (const member of members) {
        const row = doc.createElement("tr"); row.className = "member-row";
        const label = doc.createElement("td"); label.textContent = `${member.display_name} · @${member.login}`;
        const remove = doc.createElement("button"); remove.type = "button"; remove.textContent = "Entfernen";
        remove.addEventListener("click", async () => {
          try {
            const result = await request(`/lists/${String(listAtRequest.id)}/members/${encodeURIComponent(member.user_id)}`, "DELETE",
              { expected_revision: listAtRequest.revision, expected_record_id: listAtRequest.record_id });
            const updatedList = lists.find((item) => item.id === listAtRequest.id);
            if (updatedList) updatedList.revision = result?.revision ?? listAtRequest.revision + 1;
            if (activeList?.id === listAtRequest.id) { activeList = updatedList ?? activeList; await loadMembers(); }
            say("Mitglied entfernt.");
          } catch (error) { say((error as Error).message, "error"); }
        });
        const action = doc.createElement("td"); action.appendChild(remove);
        row.appendChild(label); row.appendChild(action); table.appendChild(row);
      }
      const page = $<HTMLElement>("[data-member-page]"); if (page) page.textContent = `Seite ${Math.floor(memberCursor / 30) + 1} · ${String(data.total ?? members.length)} Treffer`;
      const previous = $<HTMLButtonElement>("[data-member-previous]"); if (previous) previous.disabled = memberCursor === 0;
      const next = $<HTMLButtonElement>("[data-member-next]"); if (next) next.disabled = !nextCursor;
    } catch (error) {
      if (requestToken === memberLoadToken && activeList?.id === listAtRequest.id) {
        table.textContent = `Mitglieder konnten nicht geladen werden: ${(error as Error).message}`;
      }
    }
  }

  async function createList(): Promise<void> {
    const input = $<HTMLInputElement>("[data-list-name]"); const name = input?.value.trim() ?? "";
    if (!name) { reserved("[data-list-state]", "Gib einen Listennamen ein.", true); return; }
    try {
      const list = await request("/lists", "POST", { name, expected_revision: 0 });
      lists.push(list); activeList = list; if (input) input.value = ""; renderListCards(); await loadMembers(); say("Liste angelegt.");
    } catch (error) { reserved("[data-list-state]", (error as Error).message, true); }
  }

  async function addMembers(): Promise<void> {
    if (!activeList) return;
    const listAtRequest = activeList;
    const input = $<HTMLTextAreaElement>("[data-member-logins]");
    const logins = (input?.value ?? "").split(/[\s,;]+/u).map((value) => value.trim().replace(/^@/u, "")).filter(Boolean);
    if (!logins.length) { reserved("[data-member-state]", "Gib mindestens einen Login ein.", true); return; }
    try {
      const result = await request(`/lists/${String(listAtRequest.id)}/members`, "POST", {
        logins, expected_revision: listAtRequest.revision, expected_record_id: listAtRequest.record_id
      });
      const updatedList = lists.find((item) => item.id === listAtRequest.id);
      if (updatedList) updatedList.revision = result.revision ?? listAtRequest.revision + 1;
      if (activeList?.id === listAtRequest.id) {
        activeList = updatedList ?? activeList;
        if (input) input.value = "";
        await loadMembers();
      }
      renderListCards();
      const missing = result.not_found?.values?.length ? ` Nicht gefunden: ${result.not_found.values.join(", ")}.` : "";
      reserved("[data-member-state]", `${result.added ?? logins.length} hinzugefügt.${missing}`, Boolean(result.not_found?.values?.length));
    } catch (error) {
      const issue = error as Error & { data?: any };
      const missing = issue.data?.fields?.find((field: any) => field.code === "user_not_found")?.values;
      reserved("[data-member-state]", missing ? `Nicht gefunden: ${missing.join(", ")}` : displayError(issue.message), true);
    }
  }

  function renderMedia(): void {
    const grid = $<HTMLElement>("[data-media-list]"); if (!grid) return;
    grid.replaceChildren();
    if (!mediaItems.length) { const empty = doc.createElement("p"); empty.className = "media-empty"; empty.textContent = "Noch keine Medien. Nutze die Upload-Zone oben."; grid.appendChild(empty); return; }
    for (const item of mediaItems) {
      const card = doc.createElement("article"); card.className = "media-card";
      card.dataset.kind = item.kind;
      if (item.kind === "image" || item.kind === "video") {
        const preview = item.kind === "video" ? doc.createElement("video") : doc.createElement("img");
        preview.src = item.url; preview.className = "media-preview";
        if (preview instanceof HTMLVideoElement) { preview.muted = true; preview.playsInline = true; preview.controls = true; }
        else { preview.alt = item.name; }
        card.appendChild(preview);
      } else {
        const preview = doc.createElement("div"); preview.className = "media-preview media-audio-preview";
        preview.setAttribute("aria-label", "Audio-Vorschau");
        const wave = doc.createElement("span"); wave.className = "media-audio-wave"; wave.setAttribute("aria-hidden", "true");
        const speaker = doc.createElementNS("http://www.w3.org/2000/svg", "svg"); speaker.setAttribute("viewBox", "0 0 48 48");
        const speakerPath = doc.createElementNS("http://www.w3.org/2000/svg", "path");
        speakerPath.setAttribute("d", "M8 19h8l10-8v26l-10-8H8zM32 18a9 9 0 0 1 0 12m4-17a16 16 0 0 1 0 22");
        speaker.appendChild(speakerPath); wave.appendChild(speaker);
        const play = doc.createElement("button"); play.type = "button"; play.className = "media-audio-play";
        const audio = doc.createElement("audio"); audio.src = item.url; audio.preload = "none";
        const setPlayState = (playing: boolean) => {
          play.replaceChildren();
          const icon = doc.createElementNS("http://www.w3.org/2000/svg", "svg"); icon.setAttribute("viewBox", "0 0 24 24");
          if (playing) {
            const pause = doc.createElementNS("http://www.w3.org/2000/svg", "path"); pause.setAttribute("d", "M8 6h3v12H8zM14 6h3v12h-3z"); icon.appendChild(pause);
          } else {
            const triangle = doc.createElementNS("http://www.w3.org/2000/svg", "path"); triangle.setAttribute("d", "m8 5 12 7-12 7z"); icon.appendChild(triangle);
          }
          play.appendChild(icon); play.setAttribute("aria-label", playing ? "Anhalten" : "Abspielen");
          play.title = playing ? "Anhalten" : "Abspielen"; play.setAttribute("aria-pressed", String(playing));
        };
        setPlayState(false);
        play.addEventListener("click", async () => {
          if (audio.paused) { try { await audio.play(); setPlayState(true); } catch { say("Audio konnte nicht abgespielt werden.", "error"); } }
          else { audio.pause(); setPlayState(false); }
        });
        audio.addEventListener("ended", () => { setPlayState(false); });
        preview.appendChild(wave); preview.appendChild(play); preview.appendChild(audio); card.appendChild(preview);
      }
      const name = doc.createElement("input"); name.className = "media-card-name"; name.value = item.name; name.setAttribute("aria-label", `Name von ${item.name}`);
      name.addEventListener("change", async () => {
        try { await request(`/media/${String(item.id)}`, "PATCH", { name: name.value }); item.name = name.value;
          doc.dispatchEvent(new win.CustomEvent("alertwerk:media-changed")); say("Medienname gespeichert."); }
        catch (error) { name.value = item.name; say((error as Error).message, "error"); }
      });
      const kindLabels: Record<string, string> = { audio: "Audio", image: "Bild", video: "Video" };
      const meta = doc.createElement("p"); meta.className = "media-meta muted";
      const kind = doc.createElement("span"); kind.className = "media-kind"; kind.textContent = kindLabels[item.kind] ?? "Medium";
      const number = (value: number) => new Intl.NumberFormat("de-DE", { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(value);
      const size = item.bytes < 1_048_576 ? `${String(Math.max(1, Math.round(item.bytes / 1024)))} kB` : `${number(item.bytes / 1_048_576)} MB`;
      const detail = doc.createElement("span"); detail.textContent = `${size}${item.duration_ms ? ` · ${number(item.duration_ms / 1_000)} s` : ""}${item.mime === "video/mp4" ? " · Kein Alpha" : ""}`;
      meta.appendChild(kind); meta.appendChild(detail);
      const used = doc.createElement("p"); used.className = "muted";
      used.textContent = item.used_by?.length ? `Benutzt von: ${item.used_by.map((entry: any) => entry.name).join(", ")}` : "Nicht verwendet";
      const remove = doc.createElement("button"); remove.type = "button"; remove.className = "media-card-delete"; remove.textContent = "×"; remove.setAttribute("aria-label", `Medium ${item.name} löschen`);
      let retryConfirmed = false;
      remove.addEventListener("click", async () => {
        if (!retryConfirmed && !win.confirm(`Medium „${item.name}“ löschen?`)) return;
        retryConfirmed = false;
        remove.disabled = true;
        try {
          await request(`/media/${String(item.id)}`, "DELETE", {});
          mediaItems = mediaItems.filter((entry) => entry.id !== item.id); renderMedia();
          doc.dispatchEvent(new win.CustomEvent("alertwerk:media-changed")); say("Medium gelöscht.");
        }
        catch (error) {
          const issue = error as Error & { data?: any };
          const refs = issue.data?.used_by?.map((entry: any) => entry.name).join(", ");
          if (refs) say(`Medium wird noch verwendet: ${refs}`, "error");
          else {
            const state = $<HTMLElement>("[data-media-status]");
            if (state) {
              state.hidden = false;
              state.dataset.kind = "error";
              state.replaceChildren(doc.createTextNode(`${(issue as Error & { code?: string }).code === "media_delete_failed" ? "Medium konnte nicht gelöscht werden." : issue.message} `));
              const retry = doc.createElement("button"); retry.type = "button"; retry.textContent = "Erneut versuchen";
              retry.addEventListener("click", () => { retryConfirmed = true; remove.click(); }); state.appendChild(retry);
            }
          }
          remove.disabled = false;
        }
      });
      card.appendChild(name); card.appendChild(meta); card.appendChild(used); card.appendChild(remove); grid.appendChild(card);
    }
  }

  async function loadMedia(): Promise<void> {
    const token = ++mediaLoadToken;
    const loaded = (await request("/media")).media;
    if (token !== mediaLoadToken) return;
    mediaItems = loaded; renderMedia();
    doc.dispatchEvent(new win.CustomEvent("alertwerk:media-changed"));
  }

  async function uploadFile(file: File): Promise<void> {
    const validation = checkUpload(file);
    if (validation) { reserved("[data-media-status]", validation === "too_large" ? "Datei ist größer als 50 MB." : "Dateityp wird nicht unterstützt.", true); return; }
    const status = $<HTMLElement>("[data-media-status]");
    if (status) status.textContent = `Lade ${file.name} hoch …`;
    const progress = $<HTMLProgressElement>("[data-upload-progress]"); if (progress) { progress.hidden = false; progress.value = 0; }
    let duration = 0;
    if (file.type.startsWith("video/") || file.type.startsWith("audio/")) {
      duration = await new Promise<number>((resolve) => {
        const media = file.type.startsWith("video/") ? doc.createElement("video") : doc.createElement("audio");
        const url = URL.createObjectURL(file); media.preload = "metadata"; media.onloadedmetadata = () => { URL.revokeObjectURL(url); resolve(Number.isFinite(media.duration) ? Math.round(media.duration * 1000) : 0); };
        media.onerror = () => { URL.revokeObjectURL(url); resolve(0); }; media.src = url;
      });
    }
    await new Promise<void>((resolve, reject) => {
      const xhr = new XMLHttpRequest(); xhr.open("POST", `${api}/media`); xhr.withCredentials = true;
      xhr.setRequestHeader("content-type", file.type);
      xhr.setRequestHeader("x-aw-name", encodeURIComponent(file.name));
      if (duration) xhr.setRequestHeader("x-aw-duration-ms", String(Math.min(60_000, duration)));
      xhr.upload.onprogress = (event) => { if (progress && event.lengthComputable) progress.value = event.loaded / event.total * 100; };
      xhr.onload = () => { if (xhr.status >= 200 && xhr.status < 300) resolve(); else { try { reject(new Error(JSON.parse(xhr.responseText).error ?? "upload_failed")); } catch { reject(new Error("upload_failed")); } } };
      xhr.onerror = () => reject(new Error("upload_failed")); xhr.send(file);
    }).then(async () => { await loadMedia(); reserved("[data-media-status]", "Medium hochgeladen."); })
      .catch((error: Error) => {
        const messages: Record<string, string> = { upload_too_large: "Datei ist größer als 50 MB.", unsupported_type: "Dateityp wird nicht unterstützt.",
          upload_length_mismatch: "Die übertragene Dateigröße stimmt nicht mit der angekündigten Größe überein.", media_limit: "Der Medienspeicher dieses Kanals ist voll.",
          media_storage_failed: "Das Medium konnte gerade nicht gespeichert werden. Bitte erneut versuchen.", media_metadata_failed: "Die Dateiinformationen konnten nicht gespeichert werden." };
        reserved("[data-media-status]", messages[error.message] ?? "Upload fehlgeschlagen. Bitte Dateityp und Verbindung prüfen.", true);
      });
  }

  function enqueueUpload(file: File): void {
    uploadsPending += 1;
    uploadQueue = uploadQueue.then(async () => {
      const progress = $<HTMLProgressElement>("[data-upload-progress]");
      if (progress) { progress.hidden = false; progress.value = 0; }
      await uploadFile(file);
    }).finally(() => {
      uploadsPending -= 1;
      if (uploadsPending === 0) {
        const progress = $<HTMLProgressElement>("[data-upload-progress]"); if (progress) progress.hidden = true;
      }
    });
  }

  function renderTopfi(): void {
    if (!topfi) return;
    const enabled = $<HTMLInputElement>("[data-topfi-enabled]"); if (enabled) { enabled.checked = false; enabled.disabled = true; }
    const embed = topfi.embed ?? {};
    for (const [key, selector] of [["x", "[data-topfi-x]"], ["foot", "[data-topfi-foot]"], ["size", "[data-topfi-size]"]] as const) {
      const input = $(selector) as HTMLInputElement | null; if (input) input.value = String(embed[key] ?? 0);
    }
    const subtitles = $<HTMLInputElement>("[data-topfi-subtitles]"); if (subtitles) subtitles.checked = embed.subtitles !== false;
  }

  function readTopfi(): any {
    return { enabled: false, embed: {
      x: Number($<HTMLInputElement>("[data-topfi-x]")?.value), foot: Number($<HTMLInputElement>("[data-topfi-foot]")?.value),
      size: Number($<HTMLInputElement>("[data-topfi-size]")?.value), subtitles: Boolean($<HTMLInputElement>("[data-topfi-subtitles]")?.checked)
    } };
  }

  async function loadConnection(): Promise<void> {
    const status = $<HTMLElement>("[data-connection-status]");
    try {
      const [state, subs, links, me, managerData] = await Promise.all([
        request("/status"), request("/subscriptions").catch((error) => ({ error: (error as Error).message })),
        request("/links").catch((error) => ({ error: (error as Error).message })),
        requestGlobal("/auth/me").catch((error) => ({ error: (error as Error).message })),
        request("/members").catch((error) => ({ error: (error as Error).message }))
      ]);
      const overlayUrl = $<HTMLInputElement>("[data-overlay-url]");
      if (overlayUrl && typeof links.links?.overlay === "string") overlayUrl.value = links.links.overlay;
      const rows = $<HTMLElement>("[data-connection-details]"); if (!rows) return;
      rows.replaceChildren();
      const add = (title: string, detail: string, stateName?: "ok" | "error" | "warning") => {
        const row = doc.createElement("div"); row.className = "status-line";
        const label = doc.createElement("span"); label.textContent = title;
        const value = doc.createElement("span"); value.textContent = detail; if (title.includes("Abos")) value.className = "mono";
        if (stateName) { value.className = `status-chip${title.includes("Abos") ? " mono" : ""}`; value.dataset.state = stateName; }
        row.appendChild(label); row.appendChild(value); rows.appendChild(row);
      };
      const authLabels: Record<string, string> = { authorized: "Verbunden", active: "Verbunden", not_authorized: "Nicht autorisiert", missing_scopes: "Berechtigung fehlt" };
      const login = me.channels?.find((entry: any) => entry.channel_id === cfg.channelId || entry.channelId === cfg.channelId)?.login;
      const channel = me.channels?.find((entry: any) => entry.channel_id === cfg.channelId || entry.channelId === cfg.channelId);
      const oauth = channel?.oauth;
      add("Kanalinhaber", typeof login === "string" ? login : "Kanal verbunden");
      const auth = oauth?.status ?? (state.unconfigured?.length ? "missing_scopes" : "authorized");
      add("Autorisierung", authLabels[auth] ?? "Prüfen erforderlich", auth === "not_authorized" || auth === "missing_scopes" ? "error" : "ok");
      const eventSubCount = subs.subscriptions?.ids?.length;
      add("EventSub-Abos", Number.isFinite(eventSubCount) ? `${String(eventSubCount)} / ${String(cfg.eventTypes?.length ?? 0)}` : "Nicht verfügbar");
      add("Aktionen", Object.values(state.configured ?? {}).every(Boolean) ? "Bereit" : "Teilweise verfügbar",
        Object.values(state.configured ?? {}).every(Boolean) ? "ok" : "warning");
      const sync = subs.sync?.status;
    if (sync) {
      const syncLabels: Record<string, string> = { ok: "Aktuell", partial: "Teilweise synchronisiert",
        failed: "Synchronisierung fehlgeschlagen" };
      add("EventSub-Synchronisierung", syncLabels[sync] ?? "Status nicht verfügbar",
        sync === "ok" ? "ok" : sync === "failed" ? "error" : "warning");
    }
      showEventSubResult(subs.sync, channel);
      if (channel?.oauth?.scopes?.length) add("Berechtigungen", `${String(channel.oauth.scopes.length)} aktiv`);
      renderManagers(managerData.members);
      if (status) { status.textContent = state.unconfigured?.length ? "Verbindung benötigt Aufmerksamkeit" : "Verbunden"; status.dataset.state = state.unconfigured?.length ? "warning" : "ok"; }
      const shellStatus = $<HTMLElement>("[data-shell-status]");
      if (shellStatus) {
        const socket = state.overlay_socket;
        const connected = typeof socket?.connected === "boolean" ? socket.connected : null;
        const count = Number.isSafeInteger(socket?.count) ? socket.count as number : null;
        shellStatus.textContent = connected === true ? `Overlay verbunden${count === null ? "" : ` · ${String(count)}`}` : connected === false ? "Overlay getrennt" :
          "Overlay-Status nicht verfügbar";
        shellStatus.dataset.state = connected === true ? "ok" : connected === false ? "error" : "muted";
      }
      const liveStatus = $<HTMLElement>("[data-live-status]");
      const liveSince = Number(state.live_since);
      if (liveStatus) {
        liveStatus.hidden = !Number.isSafeInteger(liveSince) || liveSince <= 0;
        if (!liveStatus.hidden) liveStatus.textContent = `Live seit ${new Intl.DateTimeFormat("de-DE", {
          hour: "2-digit", minute: "2-digit"
        }).format(liveSince)}`;
      }
      const asideEventSub = $<HTMLElement>("[data-aside-eventsub]"); if (asideEventSub) asideEventSub.textContent = Number.isFinite(eventSubCount) ? String(eventSubCount) : "—";
      const asideQueue = $<HTMLElement>("[data-aside-queue]"); if (asideQueue) asideQueue.textContent = Number.isFinite(state.queue_size) ? String(state.queue_size) : "—";
      const asideLast = $<HTMLElement>("[data-aside-last-alert]");
      if (asideLast) {
        const last = state.last_alert;
        if (typeof last === "string") asideLast.textContent = last;
        else if (last && Number.isSafeInteger(last.at) && typeof last.type === "string") {
          const label = cfg.eventLabels?.[last.type] ?? "Weiteres Ereignis";
          const time = new Intl.DateTimeFormat("de-DE", { hour: "2-digit", minute: "2-digit" }).format(new Date(last.at));
          asideLast.textContent = `${label} · ${time}`;
        } else asideLast.textContent = "—";
      }
      for (const [key, label] of [["overlay", "Overlay"], ["stage", "Stage"], ["goal", "Goal"]] as const) {
        const url = links.links?.[key];
        if (typeof url !== "string") continue;
        const row = doc.createElement("div"); row.className = "status-line connection-source-line";
        const title = doc.createElement("span"); title.textContent = `${label}-Browserquelle`;
        const controls = doc.createElement("div");
        const input = doc.createElement("input"); input.type = "text"; input.readOnly = true; input.value = url;
        const inputAttribute = key === "overlay" ? "data-connection-overlay-url" : `data-${key}-url`;
        const inputSelector = key === "overlay" ? "[data-connection-overlay-url]" : `[data-${key}-url]`;
        const copyAttribute = key === "overlay" ? "data-copy-connection-overlay-url" : `data-copy-${key}-url`;
        input.setAttribute(inputAttribute, ""); input.setAttribute("aria-label", `${label}-Browserquellen-URL`);
        const copy = doc.createElement("button"); copy.type = "button"; copy.className = "btn-small"; copy.textContent = "URL kopieren";
        copy.setAttribute(copyAttribute, "");
        copy.addEventListener("click", () => { void copyText(inputSelector, `${label}-Browserquellen-URL kopiert.`); });
        controls.appendChild(input); controls.appendChild(copy); row.appendChild(title); row.appendChild(controls); rows.appendChild(row);
      }
    } catch { if (status) { status.textContent = "Verbindungsstatus nicht verfügbar"; status.dataset.state = "error"; } }
  }

  function renderManagers(members: any): void {
    const list = $<HTMLElement>("[data-manager-list]");
    const panel = list?.closest<HTMLElement>(".editor-column");
    if (!list) return;
    if (!Array.isArray(members)) { if (panel) panel.hidden = true; return; }
    if (panel) panel.hidden = false;
    list.replaceChildren();
    for (const member of members) {
      const row = doc.createElement("div"); row.className = "member-row";
      const label = doc.createElement("span"); label.className = "member-login"; label.textContent = `@${member.login}`;
      row.appendChild(label);
      const role = doc.createElement("span"); role.className = "chip";
      role.textContent = member.role === "owner" ? "Besitzer" : "Manager";
      row.appendChild(role);
      if (member.role === "manager") {
        const remove = doc.createElement("button"); remove.type = "button"; remove.textContent = "Entfernen";
        remove.addEventListener("click", async () => {
          if (!win.confirm(`Manager @${member.login} entfernen?`)) return;
          try { await request(`/members/${encodeURIComponent(member.userId)}`, "DELETE", {}); await loadConnection(); say("Manager entfernt."); }
          catch (error) { reserved("[data-manager-state]", (error as Error).message, true); }
        });
        row.appendChild(remove);
      }
      list.appendChild(row);
    }
  }

  async function addManager(): Promise<void> {
    const input = $<HTMLInputElement>("[data-manager-login]"); const login = input?.value.trim().replace(/^@/u, "") ?? "";
    if (!login) { reserved("[data-manager-state]", "Gib einen Twitch-Login ein.", true); return; }
    try {
      await request("/members", "POST", { login }); if (input) input.value = "";
      await loadConnection(); reserved("[data-manager-state]", "Manager eingeladen.");
    } catch (error) { reserved("[data-manager-state]", (error as Error).message, true); }
  }

  async function load(): Promise<void> {
    const [configData, voiceData, topfiData] = await Promise.all([
      request("/config"), request("/voices"), request("/topfi")
    ]);
    config = { ...(configData.config ?? {}), block_terms: configData.block_terms ?? [] };
    savedConfig = copy(config);
    configRevision = configData.revision ?? 1;
    announceConfig(configRevision, config);
    const terms = $<HTMLTextAreaElement>("[data-block-terms]"); if (terms) terms.value = config.block_terms.join("\n");
    voice = voiceData.voice; savedVoice = voice;
    doc.dispatchEvent(new win.CustomEvent("alertwerk:default-voice", { detail: { voice } }));
    const voiceSelect = $<HTMLSelectElement>("[data-default-voice]"); if (voiceSelect) voiceSelect.value = voice;
    topfi = topfiData; savedTopfi = copy(topfi); renderTopfi();
    await Promise.all([loadLists(), loadMedia(), loadConnection()]);
    const topfiStatus = $<HTMLElement>("[data-topfi-status]");
    if (topfiStatus) {
      try { const result = await request("/topfi/status"); topfiStatus.textContent = result.ready ? "Verbunden" : "Nicht konfiguriert"; topfiStatus.dataset.state = result.ready ? "ok" : "warning"; }
      catch { topfiStatus.textContent = "Nicht konfiguriert"; topfiStatus.dataset.state = "warning"; }
    }
  }

  for (const button of sectionButtons) button.addEventListener("click", () => setPanel(button.dataset.section ?? "rules"));
  const logType = $<HTMLSelectElement>("[data-log-type]");
  if (logType) for (const eventType of cfg.logTypes ?? cfg.eventTypes ?? []) {
    const option = doc.createElement("option"); option.value = eventType;
    option.textContent = cfg.eventLabels?.[eventType] ?? "Weiteres Ereignis"; logType.appendChild(option);
  }
  $<HTMLFormElement>("[data-event-log-filters]")?.addEventListener("change", (event) => {
    const target = event.target as HTMLInputElement | HTMLSelectElement;
    if (target.matches("[data-log-period]")) {
      const custom = $<HTMLDetailsElement>("[data-log-custom-range]");
      if (custom) custom.open = target.value === "custom";
    }
    void loadEventLog(false, true);
  });
  $<HTMLFormElement>("[data-event-log-filters]")?.addEventListener("submit", (event) => {
    event.preventDefault(); void loadEventLog(false, true);
  });
  $<HTMLButtonElement>("[data-log-reset]")?.addEventListener("click", () => {
    for (const selector of ["[data-log-type]", "[data-log-status]", "[data-log-origin]"]) {
      const input = $<HTMLSelectElement>(selector); if (input) input.selectedIndex = 0;
    }
    const period = $<HTMLSelectElement>("[data-log-period]"); if (period) period.value = "today";
    const custom = $<HTMLDetailsElement>("[data-log-custom-range]"); if (custom) custom.open = false;
    for (const selector of ["[data-log-from]", "[data-log-to]", "[data-log-user]"]) {
      const input = $<HTMLInputElement>(selector); if (input) input.value = "";
    }
    void loadEventLog(false, true);
  });
  $<HTMLButtonElement>("[data-log-more]")?.addEventListener("click", () => { void loadEventLog(true); });
  $<HTMLButtonElement>("[data-log-close]")?.addEventListener("click", () => {
    clearEventLogDetail(true);
  });
  doc.addEventListener("keydown", (event) => {
    if ((event as KeyboardEvent).key !== "Escape" || eventLogSelected === null) return;
    clearEventLogDetail(true);
  });
  $<HTMLButtonElement>("[data-log-replay]")?.addEventListener("click", async (event) => {
    const button = event.currentTarget as HTMLButtonElement;
    if (eventLogSelected === null || button.disabled) return;
    button.disabled = true;
    try {
      const result = await request(`/events/${String(eventLogSelected)}/replay`, "POST", {});
      await loadEventLog(false);
      if (Number.isSafeInteger(result.seq)) await openEventLogDetail(result.seq);
        say("Wiedergabe wurde eingereiht.");
    } catch (error) {
      const message = (error as Error & { code?: string }).code ?? (error as Error).message;
      const replayMessages: Record<string, string> = {
        replay_scene_unavailable: "Für dieses Ereignis ist keine gespeicherte Szene vorhanden.",
        replay_blocked: "Dieses Ereignis ist inzwischen durch Sperrliste oder Sperrbegriffe blockiert.",
        replay_rate_limited: "Zu viele Wiedergaben. Bitte warte eine Minute.",
        replay_queue_full: "Die Wiedergabe-Warteschlange ist voll.",
        replay_event_not_found: "Dieses Ereignis ist nicht mehr verfügbar."
      };
      say(replayMessages[message] ?? "Wiedergabe fehlgeschlagen.", "error");
      button.disabled = false;
    }
  });
  $<HTMLButtonElement>("[data-copy-size]")?.addEventListener("click", () => {
    const value = $<HTMLElement>("[data-obs-size]")?.textContent?.trim() ?? "";
    if (!value) return;
    void win.navigator.clipboard.writeText(value).then(() => say("OBS-Quellgröße kopiert."))
      .catch(() => say("Kopieren nicht möglich.", "error"));
  });
  $<HTMLButtonElement>("[data-copy-overlay-url]")?.addEventListener("click", () => { void copyText("[data-overlay-url]", "Browserquellen-URL kopiert."); });
  $<HTMLButtonElement>("[data-logout]")?.addEventListener("click", async (event) => {
    const button = event.currentTarget as HTMLButtonElement;
    button.disabled = true;
    try {
      const response = await win.fetch("/auth/logout", { method: "POST", credentials: "same-origin",
        headers: { "content-type": "application/json" }, body: JSON.stringify({}) });
      if (!response.ok) throw new Error("logout_failed");
      win.location.assign(win.location.pathname);
    } catch {
      button.disabled = false;
      say("Abmelden fehlgeschlagen. Bitte erneut versuchen.", "error");
    }
  });
  doc.addEventListener("alertwerk:config-revision", (event) => {
    const detail = (event as CustomEvent<{ revision?: number; config?: Record<string, unknown>; block_terms?: unknown }>).detail;
    if (!Number.isSafeInteger(detail?.revision) || !detail.config) return;
    const incomingTerms = Array.isArray(detail.block_terms) ? detail.block_terms :
      Array.isArray(detail.config.block_terms) ? detail.config.block_terms : null;
    const previousTerms = Array.isArray(savedConfig.block_terms) ? savedConfig.block_terms : [];
    const termsChangedRemotely = incomingTerms !== null && JSON.stringify(incomingTerms) !== JSON.stringify(previousTerms);
    config = { ...detail.config, block_terms: incomingTerms ?? previousTerms };
    savedConfig = copy(config);
    configRevision = detail.revision!;
    const field = $<HTMLTextAreaElement>("[data-block-terms]");
    if (field && !configDirty) field.value = (savedConfig.block_terms as string[]).join("\n");
    if (!configDirty) renderBlockTermChips();
    configDirty = JSON.stringify(readTerms()) !== JSON.stringify(savedConfig.block_terms);
    blockTermsConflict = configDirty && termsChangedRemotely;
    if (blockTermsConflict) showConfigConflict();
    updateSaveBar();
  });
  doc.addEventListener("alertwerk:alerts-changed", () => {
    if (activePanel === "media") void loadMedia();
  });
  root.addEventListener("keydown", (event) => {
    if (!sectionButtons.includes(event.target as HTMLButtonElement) ||
        !["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const index = sectionButtons.indexOf(event.target as HTMLButtonElement);
    const target = event.key === "Home" ? 0 : event.key === "End" ? sectionButtons.length - 1 :
      (index + (["ArrowDown", "ArrowRight"].includes(event.key) ? 1 : -1) + sectionButtons.length) % sectionButtons.length;
    setPanel(sectionButtons[target]!.dataset.section ?? "rules", true);
  });
  doc.addEventListener("alertwerk:rules-dirty", (event) => {
    const detail = (event as CustomEvent<{ dirty?: boolean; valid?: boolean }>).detail;
    rulesDirty = detail?.dirty === true; rulesValid = detail?.valid !== false; updateSaveBar();
  });
  $<HTMLButtonElement>("[data-page-save]")?.addEventListener("click", () => {
    if (activePanel === "alerts") doc.dispatchEvent(new win.CustomEvent("alertwerk:save-alerts"));
    else if (activePanel === "rules") doc.dispatchEvent(new win.CustomEvent("alertwerk:save-rules"));
    else void saveSection();
  });
  $<HTMLButtonElement>("[data-page-discard]")?.addEventListener("click", () => {
    if (activePanel === "alerts") doc.dispatchEvent(new win.CustomEvent("alertwerk:discard-alerts"));
    else if (activePanel === "rules") doc.dispatchEvent(new win.CustomEvent("alertwerk:discard-rules"));
    else discardSection();
  });
  win.addEventListener("beforeunload", (event) => {
    const editorDirty = $<HTMLElement>("[data-page-save]")?.dataset.editorDirty === "true";
    if (!dirty() && !editorDirty) return;
    event.preventDefault();
    event.returnValue = "";
  });
  $<HTMLButtonElement>("[data-list-create]")?.addEventListener("click", () => { void createList(); });
  $<HTMLButtonElement>("[data-member-add]")?.addEventListener("click", () => { void addMembers(); });
  $<HTMLButtonElement>("[data-member-previous]")?.addEventListener("click", () => { memberCursor = Math.max(0, memberCursor - 30); void loadMembers(); });
  $<HTMLButtonElement>("[data-member-next]")?.addEventListener("click", () => { memberCursor = Number(nextCursor ?? 0); void loadMembers(); });
  $<HTMLInputElement>("[data-member-search]")?.addEventListener("input", () => { memberCursor = 0; void loadMembers(); });
  $<HTMLTextAreaElement>("[data-block-terms]")?.addEventListener("input", () => { renderBlockTermChips(); configDirty = true; updateSaveBar(); });
  $<HTMLButtonElement>("[data-block-term-add]")?.addEventListener("click", addBlockTerm);
  $<HTMLInputElement>("[data-block-term-input]")?.addEventListener("keydown", (event) => {
    if (event.key !== "Enter") return;
    event.preventDefault(); addBlockTerm();
  });
  $<HTMLSelectElement>("[data-default-voice]")?.addEventListener("change", (event) => {
    voice = (event.target as HTMLSelectElement).value; voiceDirty = true;
    updateSaveBar();
  });
  for (const selector of ["[data-topfi-x]", "[data-topfi-foot]", "[data-topfi-size]", "[data-topfi-subtitles]"]) {
    $<HTMLElement>(selector)?.addEventListener("change", () => { topfi = readTopfi(); topfiDirty = true; updateSaveBar(); });
  }
  $<HTMLButtonElement>("[data-topfi-check]")?.addEventListener("click", async () => {
    const target = $<HTMLElement>("[data-topfi-status]"); if (target) { target.textContent = "Verbindung wird geprüft …"; target.dataset.state = "warning"; }
      try { const result = await request("/topfi/status"); if (target) { target.textContent = result.ready ? "Verbunden" : "Nicht konfiguriert"; target.dataset.state = result.ready ? "ok" : "warning"; } }
      catch { if (target) { target.textContent = "Verbindung nicht verfügbar"; target.dataset.state = "error"; } }
  });
  $<HTMLButtonElement>("[data-refresh-connection]")?.addEventListener("click", () => { void loadConnection(); });
  $<HTMLButtonElement>("[data-manager-add]")?.addEventListener("click", () => { void addManager(); });
  const voicePreviewButton = $<HTMLButtonElement>("[data-voice-preview]");
  const voiceAudio = $<HTMLAudioElement>("[data-voice-audio]");
  const setVoicePreviewState = (playing: boolean) => {
    if (!voicePreviewButton) return;
    voicePreviewButton.textContent = playing ? "Anhalten" : "Vorhören";
    voicePreviewButton.setAttribute("aria-pressed", String(playing));
  };
  voiceAudio?.addEventListener("ended", () => setVoicePreviewState(false));
  voicePreviewButton?.addEventListener("click", async () => {
    if (!voiceAudio || !voicePreviewButton) return;
    if (!voiceAudio.paused) { voiceAudio.pause(); setVoicePreviewState(false); return; }
    voicePreviewButton.disabled = true; voicePreviewButton.setAttribute("aria-busy", "true");
    try {
      const text = $<HTMLInputElement>("[data-voice-text]")?.value ?? "Hallo, das ist eine Stimmprobe.";
      const result = await request("/voices/preview", "POST", { text, voice });
      voiceAudio.src = result.url; await voiceAudio.play(); setVoicePreviewState(true);
      reserved("[data-voice-status]", "Vorhörprobe bereit.");
    } catch (error) { reserved("[data-voice-status]", (error as Error).message, true); }
    finally { voicePreviewButton.disabled = false; voicePreviewButton.removeAttribute("aria-busy"); }
  });
  $<HTMLButtonElement>("[data-generic-test] [data-test-send]")?.addEventListener("click", async (event) => {
    const button = event.currentTarget as HTMLButtonElement;
    button.disabled = true; const oldText = button.textContent; button.textContent = "Wird gesendet …";
    try { await request("/test", "POST", { event_type: $<HTMLSelectElement>("[data-test-type]")?.value ?? "alertwerk.test" }); say("Test gesendet."); }
    catch (error) { say(`Test konnte nicht gesendet werden: ${displayError((error as Error).message)}`, "error"); }
    finally { button.disabled = false; button.textContent = oldText; }
  });
  $<HTMLButtonElement>("[data-editor-test-send]")?.addEventListener("click", async (event) => {
    const button = event.currentTarget as HTMLButtonElement;
    if (button.disabled) return;
    button.disabled = true;
    try {
      const type = $<HTMLSelectElement>("[data-preview-type]")?.value ?? "alertwerk.test";
      await request("/test", "POST", { event_type: type });
      say("Test gesendet.");
    } catch (error) { say(`Test konnte nicht gesendet werden: ${displayError((error as Error).message)}`, "error"); }
    finally { button.disabled = false; }
  });
  const fileInput = $<HTMLInputElement>("[data-media-upload]");
  fileInput?.addEventListener("change", () => { for (const file of [...(fileInput.files ?? [])]) enqueueUpload(file); fileInput.value = ""; });
  const testType = $<HTMLSelectElement>("[data-test-type]");
  if (testType) for (const eventType of cfg.eventTypes ?? []) {
    const option = doc.createElement("option"); option.value = eventType;
    option.textContent = cfg.eventLabels?.[eventType] ?? "Ereignis"; testType.appendChild(option);
  }
  const drop = $<HTMLElement>("[data-media-drop]");
  drop?.addEventListener("dragover", (event) => { event.preventDefault(); drop.dataset.dragging = "true"; });
  drop?.addEventListener("dragleave", () => { delete drop.dataset.dragging; });
  drop?.addEventListener("drop", (event) => { event.preventDefault(); delete drop.dataset.dragging; for (const file of [...(event as DragEvent).dataTransfer?.files ?? []]) enqueueUpload(file); });
  setPanel("rules");
  void load().catch((error) => say(`Einstellungen konnten nicht geladen werden: ${(error as Error).message}`, "error"));
}

export function settingsPageClientScript(): string {
  return `(()=>{const check=${validateUpload.toString()};const voiceOptions=${JSON.stringify(GOOGLE_TTS_VOICES)};` +
    `(${initSettingsPage.toString()})(document.body,JSON.parse(document.getElementById('settings-data').textContent),check,voiceOptions);})();`;
}
