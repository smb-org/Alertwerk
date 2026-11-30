import { validateUpload } from "./editor";
import { GOOGLE_TTS_VOICES } from "./shared/voice";

// API responses are JSON documents with route-specific shapes that are not generated from a schema.
/* eslint-disable @typescript-eslint/no-explicit-any */

type SettingsClientConfig = { channelId: string; eventTypes?: string[]; logTypes?: string[] };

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
  let eventLogAppliedFilters = "";

  async function requestAt(url: string, method = "GET", body?: unknown, headers?: Record<string, string>): Promise<any> {
    const response = await fetch(url, {
      method, credentials: "same-origin",
      headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
    const data: any = response.status === 204 ? null : await response.json();
    if (!response.ok) {
      const error = new Error(data?.error ?? "request_failed") as Error & { status: number; data: any };
      error.status = response.status; error.data = data; throw error;
    }
    return data;
  }

  function request(path: string, method = "GET", body?: unknown, headers?: Record<string, string>): Promise<any> {
    return requestAt(api + path, method, body, headers);
  }

  function requestGlobal(path: string, method = "GET", body?: unknown): Promise<any> {
    return requestAt(path, method, body);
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
    if (slot) { slot.textContent = text; slot.dataset.kind = error ? "error" : "ok"; }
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
    for (const button of sectionButtons) {
      const selected = button.dataset.section === name;
      button.setAttribute("aria-selected", String(selected));
      button.tabIndex = selected ? 0 : -1;
    }
    for (const panel of panels) panel.hidden = panel.dataset.panel !== name;
    const heading = $<HTMLElement>(`[data-panel-heading="${name}"]`);
    const title = $<HTMLElement>("[data-current-section]");
    if (title && heading) title.textContent = heading.textContent ?? "Einstellungen";
    if (focus) sectionButtons.find((button) => button.dataset.section === name)?.focus({ preventScroll: true });
    updateSaveBar();
    doc.dispatchEvent(new win.CustomEvent("alertwerk:section", { detail: { panel: name } }));
    if (name === "media") void loadMedia();
    if (name === "event-log") void loadEventLog(false);
  }

  function eventLogFilters(): string {
    const params = new URLSearchParams();
    const type = $<HTMLSelectElement>("[data-log-type]")?.value ?? "";
    const status = $<HTMLSelectElement>("[data-log-status]")?.value ?? "";
    const origin = $<HTMLSelectElement>("[data-log-origin]")?.value ?? "all";
    const from = $<HTMLInputElement>("[data-log-from]")?.value ?? "";
    const to = $<HTMLInputElement>("[data-log-to]")?.value ?? "";
    const user = $<HTMLInputElement>("[data-log-user]")?.value.trim() ?? "";
    if (type) params.set("type", type);
    if (status) params.set("status", status);
    if (origin !== "all") params.set("test", origin);
    if (from) params.set("from", String(Date.parse(from)));
    if (to) params.set("to", String(Date.parse(to) + 59_999));
    if (user) params.set("user", user);
    return params.toString();
  }

  function eventTime(value: unknown): string {
    if (typeof value !== "number" || !Number.isFinite(value)) return "–";
    return new Intl.DateTimeFormat("de-DE", { dateStyle: "short", timeStyle: "medium" }).format(new Date(value));
  }

  function eventLogState(text: string, error = false): void {
    const target = $<HTMLElement>("[data-event-log-state]");
    if (target) { target.textContent = text; target.dataset.kind = error ? "error" : "ok"; }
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
      for (const label of ["Zeit", "Typ / Nutzer", "Inhalt", "Regel", "Status"]) {
        const cell = doc.createElement("th"); cell.scope = "col"; cell.textContent = label; heading.appendChild(cell);
      }
      head.appendChild(heading); table.appendChild(head);
      const body = doc.createElement("tbody");
      for (const entry of eventLogEntries) {
        const row = doc.createElement("tr");
        const button = doc.createElement("button"); button.type = "button"; button.className = "event-log-row";
        button.dataset.eventSeq = String(entry.seq);
        button.setAttribute("aria-pressed", String(entry.seq === eventLogSelected));
        const values = [eventTime(entry.received_at), `${entry.type ?? "–"}${entry.user_name ? ` · ${entry.user_name}` : ""}`,
          entry.summary ?? "–", entry.rule_name ?? (entry.rule_id ? `Regel ${entry.rule_id}` : "–"),
          `${entry.status ?? "–"}${entry.is_test ? " · Test" : ""}${entry.replay_of ? " · Replay" : ""}`];
        const first = doc.createElement("td"); button.textContent = String(values[0]);
        button.setAttribute("aria-label", `Details zu ${values.slice(1).join(", ")}`);
        button.addEventListener("click", () => { void openEventLogDetail(entry.seq); });
        first.appendChild(button); row.appendChild(first);
        for (const value of values.slice(1)) { const cell = doc.createElement("td"); cell.textContent = String(value); row.appendChild(cell); }
        body.appendChild(row);
      }
      table.appendChild(body); list.appendChild(table);
    }
    const more = $<HTMLButtonElement>("[data-log-more]"); if (more) more.hidden = eventLogBefore === null;
    const count = $<HTMLElement>("[data-log-count]"); if (count) count.textContent = `${eventLogEntries.length} Ereignisse`;
  }

  async function loadEventLog(older: boolean, applyDraftFilters = false): Promise<void> {
    const token = ++eventLogRequest;
    if (!older) {
      if (applyDraftFilters) eventLogAppliedFilters = eventLogFilters();
      eventLogEntries = []; eventLogBefore = null;
      clearEventLogDetail(false);
      renderEventLogRows();
    }
    eventLogState("Ereignisse werden geladen …");
    try {
      const params = new URLSearchParams(eventLogAppliedFilters);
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
      const dd = doc.createElement("dd"); dd.textContent = value === null || value === undefined || value === "" ? "–" : String(value);
      dl.appendChild(dt); dl.appendChild(dd);
    }
    parent.appendChild(dl);
  }

  function appendEventJson(parent: HTMLElement, value: unknown): void {
    const pre = doc.createElement("pre"); pre.textContent = JSON.stringify(value ?? null, null, 2); parent.appendChild(pre);
  }

  function clearEventLogDetail(returnFocus: boolean): void {
    eventLogDetailRequest += 1;
    const detail = $<HTMLElement>("[data-event-log-detail]");
    const aside = detail?.closest<HTMLElement>("aside");
    const layout = detail?.closest<HTMLElement>(".event-log-layout");
    const replay = $<HTMLButtonElement>("[data-log-replay]");
    const previousSelection = eventLogSelected;
    eventLogSelected = null;
    if (detail) {
      detail.replaceChildren(Object.assign(doc.createElement("p"), { className: "muted", textContent: "Wähle ein Ereignis aus der Liste." }));
      detail.setAttribute("aria-busy", "false");
    }
    if (aside) aside.dataset.open = "false";
    if (layout) delete layout.dataset.detailOpen;
    if (replay) replay.disabled = true;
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
    if (!detail) return;
    if (aside) aside.dataset.open = "true";
    if (layout) layout.dataset.detailOpen = "true";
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
      appendEventPairs(input, [["Typ / Version", `${event.type ?? "–"} · ${event.version ?? "–"}`],
        ["message_id", event.message_id], ["Empfangen", eventTime(event.received_at)], ["Ereigniszeit", eventTime(event.occurred_at)],
        ["Nutzer", event.user_name ?? event.user_login], ["Quelle", event.is_test ? "Test" : "Echt"],
        ["Gesperrt", event.blocked ? "Ja" : "Nein"], ["Replay von", event.replay_of ?? null],
        ["Replay ausgelöst von", event.replayed_by ?? null]]);
      appendEventJson(input, event.payload);

      const routing = appendEventSection(detail, "Routing");
      appendEventPairs(routing, [["Grund", result.trace?.reason ?? "–"], ["Regel", event.rule_id ?? null],
        ["Choice", event.choice_index ?? null]]);
      const rules = Array.isArray(result.trace?.rules) ? result.trace.rules : [];
      if (rules.length === 0) { const empty = doc.createElement("p"); empty.className = "muted"; empty.textContent = "Keine Regel geprüft."; routing.appendChild(empty); }
      for (const rule of rules) {
        const article = doc.createElement("article");
        appendEventPairs(article, [["Regel", `${rule.position ?? "–"}. ${rule.name ?? "Unbenannt"}`], ["Ergebnis", rule.outcome],
          ["Cooldown", rule.cooldown ? `${rule.cooldown.state}${rule.cooldown.until ? ` · ${eventTime(rule.cooldown.until)}` : ""}` : null],
          ["Choice / Gewicht", rule.choice ? `${rule.choice.index} · ${rule.choice.weight_pct}%` : null]]);
        const conditions = Array.isArray(rule.conditions) ? rule.conditions : [];
        for (const condition of conditions) appendEventPairs(article, [[`${condition.field} ${condition.op}`, `${condition.result} · ${JSON.stringify(condition.actual)}`]]);
        routing.appendChild(article);
      }

      const play = appendEventSection(detail, "Abspielen");
      appendEventPairs(play, [["Status", `${event.status ?? "–"}${event.phase ? ` · ${event.phase}` : ""}`],
        ["delivery_id", playback.delivery_id ?? null], ["KI-Ursprung", playback.ai_origin], ["TTS-Text", playback.tts_text],
        ["Stimme", playback.tts_voice], ["Cache-Treffer", playback.cache_hit === null ? null : playback.cache_hit ? "Ja" : "Nein"]]);
      appendEventJson(play, playback.scene);
      for (const entry of Array.isArray(result.history) ? result.history : []) {
        const item = doc.createElement("p"); item.textContent = `${eventTime(entry.at)} · ${entry.state ?? entry.status}${entry.reason ? ` · ${entry.reason}` : ""}`; play.appendChild(item);
      }

      const actions = appendEventSection(detail, "Aktionen");
      if (!Array.isArray(result.actions) || result.actions.length === 0) { const empty = doc.createElement("p"); empty.className = "muted"; empty.textContent = "Keine Aktionen gespeichert."; actions.appendChild(empty); }
      else for (const action of result.actions) appendEventPairs(actions, [["Aktion", action.type], ["Zustand", action.state],
        ["Grund", action.reason], ["HTTP", action.http_status], ["Zeit", eventTime(action.at)]]);
      if (replay) replay.disabled = !playback.scene;
      detail.setAttribute("aria-busy", "false");
    } catch (error) {
      if (detailToken !== eventLogDetailRequest || eventLogSelected !== seq) return;
      detail.textContent = `Ereignisdetails konnten nicht geladen werden: ${(error as Error).message}`;
      detail.setAttribute("aria-busy", "false");
    }
  }

  function dirty(): boolean { return configDirty || voiceDirty || topfiDirty; }
  function updateSaveBar(): void {
    const save = $<HTMLButtonElement>("[data-page-save]");
    const discard = $<HTMLButtonElement>("[data-page-discard]");
    const state = $<HTMLElement>("[data-page-save-state]");
    if (!save || !discard) return;
    const sectionDirty = activePanel === "lists" ? configDirty : activePanel === "voice" ? voiceDirty :
      activePanel === "topfi" ? topfiDirty : false;
    save.dataset.settingsDirty = String(sectionDirty);
    save.dataset.activeSection = activePanel;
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
    configDirty = false; updateSaveBar();
  }

  function readTerms(): string[] {
    const input = $<HTMLTextAreaElement>("[data-block-terms]");
    return (input?.value ?? "").split(/[\n,]/u).map((term) => term.trim()).filter(Boolean);
  }

  function discardSection(): void {
    if (activePanel === "alerts") return;
    if (activePanel === "lists" && configDirty) {
      const field = $<HTMLTextAreaElement>("[data-block-terms]");
      config = copy(savedConfig); configDirty = false; blockTermsConflict = false;
      if (field) field.value = (Array.isArray(savedConfig.block_terms) ? savedConfig.block_terms : []).join("\n");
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
      const select = doc.createElement("button"); select.type = "button"; select.textContent = item.name;
      select.setAttribute("aria-pressed", String(activeList?.id === item.id));
      select.addEventListener("click", () => { activeList = item; memberCursor = 0; void loadMembers(); renderListCards(); });
      row.appendChild(select);
      if (item.system) {
        const system = doc.createElement("span"); system.className = "badge"; system.textContent = "System · nicht löschbar"; row.appendChild(system);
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
    const cursorAtRequest = memberCursor;
    const searchAtRequest = ($<HTMLInputElement>("[data-member-search]")?.value ?? "").trim();
    table.replaceChildren();
    if (!listAtRequest) { nextCursor = null; table.textContent = "Wähle eine Liste aus."; return; }
    try {
      const params = new URLSearchParams({ limit: "30", after: String(cursorAtRequest) });
      if (searchAtRequest) params.set("search", searchAtRequest);
      const data = await request(`/lists/${String(listAtRequest.id)}/members?${params}`);
      if (requestToken !== memberLoadToken || activeList?.id !== listAtRequest.id || memberCursor !== cursorAtRequest ||
          ($<HTMLInputElement>("[data-member-search]")?.value ?? "").trim() !== searchAtRequest) return;
      nextCursor = data.next_cursor;
      const members = data.members;
      if (!members.length) table.textContent = "Keine passenden Mitglieder.";
      for (const member of members) {
        const row = doc.createElement("div"); row.className = "member-row";
        const label = doc.createElement("span"); label.textContent = `${member.display_name} · @${member.login}`;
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
        row.appendChild(label); row.appendChild(remove); table.appendChild(row);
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
    if (!logins.length) { reserved("[data-list-state]", "Gib mindestens einen Login ein.", true); return; }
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
      reserved("[data-list-state]", `${result.added ?? logins.length} hinzugefügt.${missing}`, Boolean(result.not_found?.values?.length));
    } catch (error) {
      const issue = error as Error & { data?: any };
      const missing = issue.data?.fields?.find((field: any) => field.code === "user_not_found")?.values;
      reserved("[data-list-state]", missing ? `Nicht gefunden: ${missing.join(", ")}` : issue.message, true);
    }
  }

  function renderMedia(): void {
    const grid = $<HTMLElement>("[data-media-list]"); if (!grid) return;
    grid.replaceChildren();
    if (!mediaItems.length) { grid.textContent = "Noch keine Medien. Nutze die Upload-Zone oben."; return; }
    for (const item of mediaItems) {
      const card = doc.createElement("article"); card.className = "media-card";
      if (item.kind === "image" || item.kind === "video") {
        const preview = item.kind === "video" ? doc.createElement("video") : doc.createElement("img");
        preview.src = item.url; preview.className = "media-preview";
        if (preview instanceof HTMLVideoElement) { preview.muted = true; preview.playsInline = true; preview.controls = true; }
        else { preview.alt = item.name; }
        card.appendChild(preview);
      } else {
        const audio = doc.createElement("audio"); audio.src = item.url; audio.controls = true; audio.className = "media-preview"; card.appendChild(audio);
      }
      const name = doc.createElement("input"); name.value = item.name; name.setAttribute("aria-label", `Name von ${item.name}`);
      name.addEventListener("change", async () => {
        try { await request(`/media/${String(item.id)}`, "PATCH", { name: name.value }); item.name = name.value;
          doc.dispatchEvent(new win.CustomEvent("alertwerk:media-changed")); say("Medienname gespeichert."); }
        catch (error) { name.value = item.name; say((error as Error).message, "error"); }
      });
      const meta = doc.createElement("p"); meta.className = "muted";
      meta.textContent = `${item.kind} · ${(item.bytes / 1_048_576).toFixed(1)} MB${item.duration_ms ? ` · ${(item.duration_ms / 1000).toFixed(1)} s` : ""}${item.mime === "video/mp4" ? " · Kein Alpha" : ""}`;
      const used = doc.createElement("p"); used.className = "muted";
      used.textContent = item.used_by?.length ? `Benutzt von: ${item.used_by.map((entry: any) => entry.name).join(", ")}` : "Nicht verwendet";
      const remove = doc.createElement("button"); remove.type = "button"; remove.textContent = "Löschen";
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
              state.replaceChildren(doc.createTextNode(`${issue.message === "media_delete_failed" ? "Löschen in R2 fehlgeschlagen." : issue.message} `));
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
      const rows = $<HTMLElement>("[data-connection-details]"); if (!rows) return;
      rows.replaceChildren();
      const add = (title: string, detail: string) => { const row = doc.createElement("p"); row.textContent = `${title}: ${detail}`; rows.appendChild(row); };
      add("Status", state.unconfigured?.length ? `Teilweise verbunden · ${state.unconfigured.join(", ")}` : "Verbunden");
      add("EventSub", subs.subscriptions ? `${subs.subscriptions.ids?.length ?? 0} Abos` : subs.error ?? "Nicht verfügbar");
      add("Regel-Aktionen", Object.entries(state.configured ?? {}).filter(([, ready]) => !ready).map(([key]) => key).join(", ") || "bereit");
      const channel = me.channels?.find((entry: any) => entry.channel_id === cfg.channelId || entry.channelId === cfg.channelId);
      if (channel?.oauth) add("Twitch-Broadcaster", `${channel.login} · ${channel.oauth.status}${channel.oauth.scopes?.length ? ` · ${channel.oauth.scopes.length} Scopes` : ""}`);
      const sync = subs.sync?.status;
      if (sync) add("EventSub-Synchronisierung", sync);
      if (links.links) for (const [name, url] of Object.entries(links.links)) {
        const link = doc.createElement("a"); link.href = String(url); link.textContent = `${name}: ${String(url)}`; link.rel = "noreferrer"; rows.appendChild(link);
      }
      renderManagers(managerData.members);
      if (status) status.textContent = state.unconfigured?.length ? "Verbindung benötigt Aufmerksamkeit" : "Verbindung aktiv";
    } catch (error) { if (status) status.textContent = `Status nicht verfügbar: ${(error as Error).message}`; }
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
      const label = doc.createElement("span"); label.textContent = `@${member.login} · ${member.role === "owner" ? "Besitzer" : "Manager"}`;
      row.appendChild(label);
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
      try { const result = await request("/topfi/status"); topfiStatus.textContent = result.ready ? "Topfi bereit" : `Topfi inaktiv · ${result.reason ?? "nicht bereit"}`; }
      catch (error) { topfiStatus.textContent = `Topfi-Status: ${(error as Error).message}`; }
    }
  }

  for (const button of sectionButtons) button.addEventListener("click", () => setPanel(button.dataset.section ?? "rules"));
  const logType = $<HTMLSelectElement>("[data-log-type]");
  if (logType) for (const eventType of cfg.logTypes ?? cfg.eventTypes ?? []) {
    const option = doc.createElement("option"); option.value = eventType; option.textContent = eventType; logType.appendChild(option);
  }
  $<HTMLFormElement>("[data-event-log-filters]")?.addEventListener("submit", (event) => {
    event.preventDefault(); void loadEventLog(false, true);
  });
  $<HTMLButtonElement>("[data-log-reset]")?.addEventListener("click", () => {
    for (const selector of ["[data-log-type]", "[data-log-status]", "[data-log-origin]"]) {
      const input = $<HTMLSelectElement>(selector); if (input) input.selectedIndex = 0;
    }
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
      say("Erneute Wiedergabe wurde eingereiht.");
      await loadEventLog(false);
      if (Number.isSafeInteger(result.seq)) await openEventLogDetail(result.seq);
    } catch (error) {
      const message = (error as Error).message;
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
  $<HTMLButtonElement>("[data-page-save]")?.addEventListener("click", () => {
    if (activePanel === "alerts") doc.dispatchEvent(new win.CustomEvent("alertwerk:save-alerts"));
    else void saveSection();
  });
  $<HTMLButtonElement>("[data-page-discard]")?.addEventListener("click", () => {
    if (activePanel === "alerts") doc.dispatchEvent(new win.CustomEvent("alertwerk:discard-alerts"));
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
  $<HTMLTextAreaElement>("[data-block-terms]")?.addEventListener("input", () => { configDirty = true; updateSaveBar(); });
  $<HTMLSelectElement>("[data-default-voice]")?.addEventListener("change", (event) => {
    voice = (event.target as HTMLSelectElement).value; voiceDirty = true;
    updateSaveBar();
  });
  for (const selector of ["[data-topfi-x]", "[data-topfi-foot]", "[data-topfi-size]", "[data-topfi-subtitles]"]) {
    $<HTMLElement>(selector)?.addEventListener("change", () => { topfi = readTopfi(); topfiDirty = true; updateSaveBar(); });
  }
  $<HTMLButtonElement>("[data-topfi-check]")?.addEventListener("click", async () => {
    const target = $<HTMLElement>("[data-topfi-status]"); if (target) target.textContent = "Verbindung wird geprüft …";
    try { const result = await request("/topfi/status"); if (target) target.textContent = result.ready ? "Topfi bereit" : `Nicht bereit · ${result.reason ?? "unbekannt"}`; }
    catch (error) { if (target) target.textContent = `Prüfung fehlgeschlagen · ${(error as Error).message}`; }
  });
  $<HTMLButtonElement>("[data-refresh-connection]")?.addEventListener("click", () => { void loadConnection(); });
  $<HTMLButtonElement>("[data-manager-add]")?.addEventListener("click", () => { void addManager(); });
  $<HTMLButtonElement>("[data-voice-preview]")?.addEventListener("click", async () => {
    try {
      const text = $<HTMLInputElement>("[data-voice-text]")?.value ?? "Hallo, das ist eine Stimmprobe.";
      const result = await request("/voices/preview", "POST", { text, voice });
      const audio = $<HTMLAudioElement>("[data-voice-audio]"); if (audio) { audio.src = result.url; await audio.play(); }
      reserved("[data-voice-status]", "Vorhörprobe bereit.");
    } catch (error) { reserved("[data-voice-status]", (error as Error).message, true); }
  });
  $<HTMLButtonElement>("[data-test-send]")?.addEventListener("click", async () => {
    const button = $<HTMLButtonElement>("[data-test-send]"); if (!button) return;
    button.disabled = true; const oldText = button.textContent; button.textContent = "Wird gesendet …";
    try { await request("/test", "POST", { event_type: $<HTMLSelectElement>("[data-test-type]")?.value ?? "alertwerk.test" }); say("Test gesendet."); }
    catch (error) { say(`Test fehlgeschlagen: ${(error as Error).message}`, "error"); }
    finally { button.disabled = false; button.textContent = oldText; }
  });
  const fileInput = $<HTMLInputElement>("[data-media-upload]");
  fileInput?.addEventListener("change", () => { for (const file of [...(fileInput.files ?? [])]) enqueueUpload(file); fileInput.value = ""; });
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
