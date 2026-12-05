import { createPortal } from "react-dom";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { RULE_EVENT_TYPES, type ConditionOperator, type RuleEventType, type Rule, type RuleAction,
  type RuleCondition } from "../../shared/types";
import { concreteSubType } from "../../shared/subscription";
import type { FieldDescriptor } from "../../shared/catalog";
import { TOPFI_TYPES } from "../../topfi";
import { request } from "../data/api";
import { keys } from "../data/keys";
import { actionLabels, catalog, enumValueLabels, eventLabels, operatorLabels } from "../labels";
import { useWrite } from "../data/writes";
import { useDraft } from "../shell/drafts";
import { toast } from "../shell/toast";
import { Icon } from "../editor/AlertOverview";
import { topfiStatusLabel, useTopfiStatus } from "../editor/topfi-status";

const eventTypes = RULE_EVENT_TYPES;
interface AlertChoice { id: number; name: string }
interface RuleList { rules: Rule[] }
interface RuleCounts { counts: Record<string, number> }
interface CounterOption { name: string; label: string; value: number; goal: number | null }
const noAlerts: AlertChoice[] = [];
const noRules: Rule[] = [];
type ActionDraft = { type: string; [key: string]: unknown };
type MutationVariables =
  | { kind: "save"; eventType: RuleEventType; event_type: RuleEventType; draft: Rule }
  | { kind: "toggle"; eventType: RuleEventType; event_type: RuleEventType; rule: Rule; body: Record<string, unknown> }
  | { kind: "delete"; eventType: RuleEventType; event_type: RuleEventType; rule: Rule }
  | { kind: "reorder"; eventType: RuleEventType; event_type: RuleEventType; ids: number[]; expectedRevisions: Record<string, number>;
      expectedRecordIds: Record<string, string | undefined> };
interface MutationResult { saved?: Rule; rules?: Rule[] }

export function RulesSection({ channelId, active = true, asideMount = null, onPreviewCaption }: {
  channelId: string; active?: boolean; asideMount?: HTMLElement | null; onPreviewCaption?: (caption: string | null) => void;
}) {
  const queryClient = useQueryClient();
  const [eventType, setEventType] = useState<RuleEventType>("channel.raid");
  const [selectedRuleState, setSelectedRuleState] = useState<Rule | null>(null);
  const [creating, setCreating] = useState(false);
  const [rulesLoadingAnnounced, setRulesLoadingAnnounced] = useState(false);
  const [status, setStatus] = useState("");
  const [preview, setPreview] = useState<{ conditions: Array<{ field: string; matched: boolean }>; text: string; matched: boolean } | null>(null);
  const [forceChoice, setForceChoice] = useState("");
  const [runActions, setRunActions] = useState(false);
  const selectionGeneration = useRef(0);
  const ruleCheckGeneration = useRef(0);
  const testInFlight = useRef(new Set<number>());
  const [testingRules, setTestingRules] = useState<ReadonlySet<number>>(() => new Set());
  const api = "/api/c/" + encodeURIComponent(channelId);

  useEffect(() => { onPreviewCaption?.(preview?.text ?? null); }, [onPreviewCaption, preview?.text]);

  const rulesQuery = useQuery<RuleList>({
    queryKey: keys.rules(channelId, eventType),
    queryFn: ({ signal }) => request<RuleList>(api + "/rules?event_type=" + encodeURIComponent(eventType), { signal }),
    enabled: active,
    staleTime: 0,
    placeholderData: () => undefined
  });
  const countsQuery = useQuery<RuleCounts>({
    queryKey: keys.ruleCounts(channelId),
    queryFn: ({ signal }) => request<RuleCounts>(api + "/rules/counts", { signal }),
    enabled: active
  });
  const alertsQuery = useQuery<{ alerts: AlertChoice[] }>({
    queryKey: keys.alerts(channelId),
    queryFn: ({ signal }) => request<{ alerts: AlertChoice[] }>(api + "/alerts", { signal }),
    enabled: active
  });
  const countersQuery = useQuery<{ counters: CounterOption[] }>({
    queryKey: keys.counters(channelId),
    queryFn: ({ signal }) => request<{ counters: CounterOption[] }>(api + "/counters", { signal }),
    enabled: active
  });
  useEffect(() => {
    if (!rulesQuery.isPending) return;
    const timer = window.setTimeout(() => setRulesLoadingAnnounced(true), 0);
    return () => window.clearTimeout(timer);
  }, [rulesQuery.isPending]);

  const rules = rulesQuery.data?.rules ?? noRules;
  const alerts = alertsQuery.data?.alerts ?? noAlerts;
  const counters = countersQuery.data?.counters ?? [];
  const topfiStatusQuery = useTopfiStatus(channelId, active);
  const topfiLabel = topfiStatusLabel(topfiStatusQuery.data, topfiStatusQuery.isPending, topfiStatusQuery.error);
  const selectedRule = useMemo(() => {
    if (creating) return null;
    const selected = selectedRuleState?.event_type === eventType ? selectedRuleState : null;
    if (!rulesQuery.data) return selected;
    const preferred = selected ? rules.find((rule) => rule.id === selected.id) : undefined;
    return preferred ?? rules.find((rule) => !rule.is_fallback) ?? rules.find((rule) => rule.is_fallback) ?? null;
  }, [creating, eventType, rules, rulesQuery.data, selectedRuleState]);

  const write = useWrite<MutationVariables, MutationResult>({
    channelId,
    resource: "rules",
    fn: (variables) => performRuleWrite(api, variables),
    onSaved: (result, variables) => {
      queryClient.setQueryData<RuleList>(keys.rules(channelId, variables.eventType), (previous) =>
        applyWriteResult(previous, variables, result));
      const saved = result.saved;
      if (saved) setSelectedRuleState((current) => current?.id === saved.id ? saved : current);
    }
  });

  const firstAlertId = alerts[0]?.id ?? 0;
  const blankRule = useMemo(() => makeBlankRule(eventType, firstAlertId), [eventType, firstAlertId]);
  const serverValue = selectedRule?.event_type === eventType ? selectedRule : blankRule;
  const draftController = useDraft("rules", serverValue, {
    validate: (value) => !write.isPending && value.name.trim().length > 0 &&
      (value.choices.length === 0 || value.choices.reduce((sum, choice) => sum + choice.weight_pct, 0) === 100),
    save: async (submitted) => {
      if (write.isPending) throw new Error("write_pending");
      const generation = selectionGeneration.current;
      const result = await write.run({ kind: "save", eventType: submitted.event_type, event_type: submitted.event_type, draft: submitted });
      if (!result?.saved) return undefined;
      if (selectionGeneration.current === generation && eventType === submitted.event_type) {
        const current = draftRef.current;
        if (submitted.id === 0 && current.id === submitted.id && current.event_type === submitted.event_type) {
          const adopted = JSON.stringify(current) === JSON.stringify(submitted) ? result.saved :
            { ...current, id: result.saved.id, record_id: result.saved.record_id, revision: result.saved.revision };
          commitDraft(adopted);
        }
        setSelectedRuleState(result.saved);
        setCreating(false);
      }
      toast("Regel gespeichert.");
      return result.saved;
    }
  });
  const { draft, dirty, discard, setDraft: commitDraft } = draftController;
  const draftRef = useRef(draft);
  useLayoutEffect(() => { draftRef.current = draft; }, [draft]);
  const setDraft = useCallback((next: Rule) => {
    ruleCheckGeneration.current += 1;
    commitDraft(next);
    setPreview(null);
    setStatus("");
  }, [commitDraft]);
  const fields = catalog[eventType];
  const confirmed = rulesQuery.isSuccess && !rulesQuery.isFetching;
  const selectedSaved = selectedRule?.event_type === eventType ? selectedRule : null;
  const choicesSaved = selectedSaved !== null && JSON.stringify(draft.choices) === JSON.stringify(selectedSaved.choices ?? []);
  const testReady = !dirty && confirmed && Boolean(selectedSaved && selectedSaved.id > 0) && choicesSaved;
  function updateDraft(patch: Partial<Rule>): void {
    setDraft({ ...draft, ...patch });
  }

  function updateCondition(index: number, condition: RuleCondition): void {
    updateDraft({ conditions: { ...draft.conditions, all: draft.conditions.all.map((item, at) => at === index ? condition : item) } });
  }

  function updateAction(list: "always_actions" | "choices", index: number, action: ActionDraft, choiceIndex?: number): void {
    if (list === "always_actions") {
      updateDraft({ always_actions: draft.always_actions.map((item, at) => at === index ? toRuleAction(action) : item) });
      return;
    }
    updateDraft({
      choices: draft.choices.map((choice, at) => at !== choiceIndex ? choice : {
        ...choice,
        actions: choice.actions.map((item, actionAt) => actionAt === index ? toRuleAction(action) : item)
      })
    });
  }

  function updateChoice(index: number, patch: Partial<Rule["choices"][number]>): void {
    updateDraft({ choices: draft.choices.map((choice, at) => at === index ? { ...choice, ...patch } : choice) });
  }

  function clearPreview(): void {
    setPreview(null);
    setStatus("");
  }

  function switchType(next: RuleEventType): void {
    if (next === eventType) return;
    if (dirty && !window.confirm("Ungespeicherte Regeländerungen verwerfen?")) return;
    if (dirty) discard();
    selectionGeneration.current += 1;
    setEventType(next);
    setSelectedRuleState(null);
    setCreating(false);
    setForceChoice("");
    clearPreview();
  }

  function selectRule(rule: Rule): void {
    if (dirty && selectedRule?.id === rule.id) return;
    if (dirty && selectedRule && selectedRule.id !== rule.id &&
        !window.confirm("Ungespeicherte Regeländerungen verwerfen?")) return;
    if (dirty) discard();
    selectionGeneration.current += 1;
    setSelectedRuleState(rule);
    setDraft(rule);
    setCreating(false);
    setForceChoice("");
    clearPreview();
  }

  function startNewRule(): void {
    if (dirty && !window.confirm("Ungespeicherte Regeländerungen verwerfen?")) return;
    if (dirty) discard();
    selectionGeneration.current += 1;
    setSelectedRuleState(null);
    setCreating(true);
    setDraft(blankRule);
    setForceChoice("");
    clearPreview();
  }

  function addCondition(condition?: RuleCondition): void {
    if (draft.conditions.all.length >= (eventType === "alertwerk.sub" ? 13 : 12)) return;
    const descriptor = fields[0];
    const next = condition ?? { field: descriptor?.field ?? "ctx.blocked", op: descriptor?.operators[0] ?? "eq", value: "" };
    updateDraft({ conditions: { ...draft.conditions, all: [...draft.conditions.all, next] } });
  }

  function removeCondition(index: number): void {
    updateDraft({ conditions: { ...draft.conditions, all: draft.conditions.all.filter((_, at) => at !== index) } });
  }

  function addAlwaysAction(): void {
    updateDraft({ always_actions: [...draft.always_actions, { type: "ignore", count_as: null }] });
  }

  function addChoice(): void {
    updateDraft({ choices: [...draft.choices, { weight_pct: 0, actions: [{ type: "alert", alert_id: alerts[0]?.id ?? 0 }] }] });
  }

  function addChoiceAction(choiceIndex: number): void {
    const choice = draft.choices[choiceIndex]!;
    updateChoice(choiceIndex, {
      actions: [...choice.actions, choice.actions.some(isPlaybackAction) ? { type: "ignore", count_as: null }
        : { type: "alert", alert_id: alerts[0]?.id ?? 0 }]
    });
  }

  function makeTemplate(kind: string): boolean {
    if (kind === "Stammraider" && eventType !== "channel.raid") return false;
    if (kind === "Erster Sub" && eventType !== "alertwerk.sub") return false;
    if (kind === "Upgrade" && eventType !== "alertwerk.sub") return false;
    if (kind === "Topfi teilweise" && eventType !== "alertwerk.sub") return false;
    if (dirty && !window.confirm("Ungespeicherte Regeländerungen verwerfen?")) return false;
    const next = makeBlankRule(eventType, alerts[0]?.id ?? 0);
    next.name = kind;
    if (kind === "Bot-Schutz") {
      next.conditions.all = [{ field: "ctx.blocked", op: "eq", value: true }];
      next.always_actions = [{ type: "ignore", count_as: null }];
      next.choices = [];
    } else if (kind === "Erster Sub") {
      next.conditions.all = [
        { field: "ctx.sub_kind", op: "eq", value: "new" },
        { field: "ctx.first_sub", op: "eq", value: true }
      ];
    } else if (kind === "Upgrade") {
      next.conditions.all = [
        { field: "ctx.sub_kind", op: "eq", value: "new" },
        { field: "ctx.upgrade", op: "eq", value: true }
      ];
    } else if (kind === "Topfi teilweise") {
      next.conditions.all = [{ field: "ctx.sub_kind", op: "eq", value: "new" }];
      next.always_actions = [];
      next.choices = [
        { weight_pct: 30, actions: [{ type: "topfi", fallback_alert_id: alerts[0]?.id ?? 0, after_busy: "fallback" }] },
        { weight_pct: 70, actions: [{ type: "alert", alert_id: alerts[0]?.id ?? 0 }] }
      ];
    } else {
      next.conditions.all = [{ field: "twitch.viewers", op: "gte", value: 10 }];
    }
    if (dirty) discard();
    selectionGeneration.current += 1;
    setSelectedRuleState(null);
    setCreating(true);
    setDraft(next);
    setStatus("");
    return true;
  }

  async function moveRule(rule: Rule, offset: -1 | 1): Promise<void> {
    if (write.isPending) return;
    const currentRules = queryClient.getQueryData<RuleList>(keys.rules(channelId, eventType))?.rules ?? rules;
    const movable = currentRules.filter((item) => !item.is_fallback && !item.is_legacy_fallback);
    const index = movable.findIndex((item) => item.id === rule.id);
    const target = index + offset;
    if (index < 0 || target < 0 || target >= movable.length) return;
    const reordered = [...movable];
    [reordered[index], reordered[target]] = [reordered[target]!, reordered[index]!];
    const expectedRevisions = Object.fromEntries(currentRules.map((item) => [String(item.id), item.revision]));
    const expectedRecordIds = Object.fromEntries(currentRules.map((item) => [String(item.id), item.record_id]));
    const selectedId = selectedSaved?.id;
    const selectedGeneration = selectionGeneration.current;
    const submittedDraftRevision = draftRef.current.revision;
    const submittedDraftRecordId = draftRef.current.record_id;
    const result = await write.run({
      kind: "reorder", eventType, event_type: eventType, ids: reordered.map((item) => item.id), expectedRevisions, expectedRecordIds
    });
    if (!result?.rules || selectedId === undefined || selectionGeneration.current !== selectedGeneration) return;
    const updated = result.rules.find((item) => item.id === selectedId);
    if (!updated) return;
    if (draftRef.current.id === selectedId && draftRef.current.revision === submittedDraftRevision &&
        submittedDraftRevision === expectedRevisions[String(selectedId)] &&
        draftRef.current.record_id === submittedDraftRecordId &&
        submittedDraftRecordId === expectedRecordIds[String(selectedId)]) {
      setDraft({ ...draftRef.current, revision: updated.revision });
    }
  }

  async function toggleRule(rule: Rule): Promise<void> {
    if (write.isPending || rule.is_fallback) return;
    if (dirty) {
      if (!window.confirm("Ungespeicherte Regeländerungen verwerfen?")) return;
      discard();
    }
    const body: Record<string, unknown> = {
      ...rule, event_type: eventType, enabled: !rule.enabled,
      expected_revision: rule.revision, expected_record_id: rule.record_id
    };
    for (const key of ["id", "record_id", "position", "is_fallback", "is_legacy_fallback", "needs_remote",
      "updated_at", "revision"]) delete body[key];
    await write.run({ kind: "toggle", eventType, event_type: eventType, rule, body });
  }

  async function deleteRule(rule: Rule): Promise<void> {
    if (write.isPending || rule.is_fallback || !window.confirm("Regel „" + rule.name + "“ löschen?")) return;
    if (dirty) {
      if (!window.confirm("Ungespeicherte Regeländerungen verwerfen?")) return;
      discard();
    }
    await write.run({ kind: "delete", eventType, event_type: eventType, rule });
  }

  async function checkRule(): Promise<void> {
    if (!selectedSaved || !confirmed || dirty) {
      setStatus(dirty ? "Speichere die Regel zuerst, um sie zu prüfen." : "Regeln werden gerade aktualisiert.");
      return;
    }
    const ruleId = selectedSaved.id;
    const currentEventType = eventType;
    const generation = selectionGeneration.current;
    const checkGeneration = ++ruleCheckGeneration.current;
    const choice = forceChoice === "" ? {} : { force_choice: Number(forceChoice) };
    clearPreview();
    try {
      const result = await request<{ matched: boolean; delegated_to_topfi?: boolean;
        conditions: Array<{ field: string; matched: boolean }>; text?: string }>(
        api + "/rules/" + ruleId + "/preview", {
          method: "POST", body: { ...choice, fields: ruleTestFields(selectedSaved, fields) }
        });
      if (checkGeneration !== ruleCheckGeneration.current || generation !== selectionGeneration.current || currentEventType !== eventType || dirty ||
          selectedSaved?.id !== ruleId) return;
      setPreview({ conditions: result.conditions ?? [], text: result.text ?? "Keine passende Variante", matched: result.matched });
      setStatus(result.matched ? result.delegated_to_topfi
        ? "Regel passt auf das Testereignis. Aktion wird an Topfi gegeben."
        : "Regel passt auf das Testereignis."
        : "Mindestens eine Bedingung trifft nicht zu.");
    } catch (error) {
      if (checkGeneration === ruleCheckGeneration.current && generation === selectionGeneration.current && currentEventType === eventType) {
        setStatus(ruleError(error));
      }
    }
  }

  async function sendRuleTest(): Promise<void> {
    if (!testReady || !selectedSaved) {
      setStatus("Speichere die Regel und ihre Varianten zuerst, um diesen Test zu senden.");
      return;
    }
    const ruleId = selectedSaved.id;
    if (testInFlight.current.has(ruleId)) return;
    if (runActions && !window.confirm("Die Aktionen können echte Nebenwirkungen auslösen. Test senden?")) return;
    const fields = ruleTestFields(selectedSaved, catalog[eventType]);
    const incomingType = eventType === "alertwerk.sub" ? concreteSubType({ payload: fields }) : eventType;
    const body: Record<string, unknown> = {
      type: incomingType, fields, run_fx: runActions, force_rule_id: selectedSaved.id
    };
    if (forceChoice !== "") body.force_choice = Number(forceChoice);
    testInFlight.current.add(ruleId);
    setTestingRules(new Set(testInFlight.current));
    try {
      await request(api + "/test", { method: "POST", body });
      toast("Test gesendet.");
    } catch (error) {
      setStatus(ruleError(error));
    } finally {
      testInFlight.current.delete(ruleId);
      setTestingRules(new Set(testInFlight.current));
    }
  }

  function updateField(field: keyof Rule, value: Rule[keyof Rule]): void {
    setDraft({ ...draft, [field]: value } as Rule);
  }

  const showList = rulesQuery.data !== undefined;
  const editorTitle = selectedSaved ? "Regel „" + selectedSaved.name + "“" : "Neue Regel";
  const choiceSum = draft.choices.reduce((sum, choice) => sum + Number(choice.weight_pct || 0), 0);
  const weightsValid = draft.choices.length === 0 || choiceSum === 100;
  const eventLabel = eventLabels[eventType] ?? "Ereignis";

  const form = <>
    <div>
      <h1 className="panel-title" data-panel-heading="rules">Regeln</h1>
      <p className="panel-intro">Jede Regel prüft ihre Bedingungen von oben nach unten. Die erste passende spielt, sonst greift „Sonst“.</p>
    </div>
    <div className="rule-layout">
      <div className="event-tabs" role="tablist" aria-label="Ereignistypen" data-rule-tabs>
        {eventTypes.map((type) => <button
          key={type}
          type="button"
          role="tab"
          data-event={type}
          aria-pressed={type === eventType}
          aria-selected={type === eventType}
          tabIndex={type === eventType ? 0 : -1}
          onClick={() => switchType(type)}
          onKeyDown={(event) => {
            if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
            const index = eventTypes.indexOf(type);
            const offset = event.key === "ArrowRight" ? 1 : -1;
            const next = eventTypes[(index + offset + eventTypes.length) % eventTypes.length]!;
            document.querySelector<HTMLButtonElement>('[data-rule-tabs] [data-event="' + next + '"]')?.focus();
            switchType(next);
            event.preventDefault();
          }}
        >{eventLabels[type] ?? "Ereignis"}<span className="mono">
          {countsQuery.data?.counts ? String(countsQuery.data.counts[type] ?? 0) : "—"}
        </span></button>)}
      </div>
      <select id="event-type" defaultValue={eventType} hidden aria-hidden="true">
        {eventTypes.map((type) => <option key={type} value={type}>{eventLabels[type]}</option>)}
      </select>
      <section className="card rules-list">
        <div className="card-head">
          <h2 data-rule-event-label>{eventLabel}</h2>
          <div className="action-row">
            <div className="rule-template-control">
              <button type="button" className="btn-small" data-rule-template onClick={(event) => {
                const menu = event.currentTarget.parentElement?.querySelector<HTMLElement>("[data-rule-template-menu]");
                if (menu) menu.hidden = !menu.hidden;
              }}>Aus Vorlage</button>
              <div className="rule-template-menu" data-rule-template-menu hidden>
                {["Bot-Schutz", "Stammraider", "Erster Sub", "Upgrade", "Topfi teilweise"].map((kind) => <button
                  key={kind}
                  type="button"
                  data-template-kind={kind}
                  disabled={(kind === "Stammraider" && eventType !== "channel.raid") ||
                    ((kind === "Erster Sub" || kind === "Upgrade" || kind === "Topfi teilweise") &&
                      eventType !== "alertwerk.sub")}
                  onClick={(event) => {
                    if (makeTemplate(kind)) {
                      const menu = event.currentTarget.closest<HTMLElement>("[data-rule-template-menu]");
                      if (menu) menu.hidden = true;
                    }
                  }}
                >{kind}</button>)}
              </div>
            </div>
            <button type="button" className="btn-small" data-new-rule onClick={startNewRule}>+ Regel hinzufügen</button>
          </div>
        </div>
        <div id="rules" className="rules rules-reserved" aria-live="polite"
          aria-busy={rulesQuery.isFetching && !rulesQuery.isPending} data-rule-list-event={eventType}>
          <span className="sr-only" role="status">{rulesLoadingAnnounced && rulesQuery.isPending ? "Regeln werden geladen …" : ""}</span>
          {rulesQuery.isPending && <>
            {[0, 1, 2].map((row) => <div className="rules-skeleton-row" aria-hidden="true" key={row}>
              <span className="rules-skeleton-marker" />
              <span className="rules-skeleton-toggle" />
              <span className="rules-skeleton-copy" />
              <span className="rules-skeleton-actions" />
            </div>)}
          </>}
          {rulesQuery.isError && <p className="muted rules-message">{ruleError(rulesQuery.error)}</p>}
          {showList && rules.map((rule) => <RuleRow
            key={eventType + ":" + rule.id}
            rule={rule}
            selected={selectedSaved?.id === rule.id}
            rules={rules}
            busy={write.isPending}
            alerts={alerts}
            onSelect={() => selectRule(rule)}
            onToggle={() => { void toggleRule(rule); }}
            onDelete={() => { void deleteRule(rule); }}
            onMove={(offset) => { void moveRule(rule, offset); }}
          />)}
          {showList && rules.length === 0 && !rulesQuery.isError &&
            <p className="muted rules-message rules-empty-message">Noch keine Regeln für diesen Ereignistyp.</p>}
        </div>
      </section>
      <section className="card rule-editor">
        <form id="rule-form" noValidate data-dirty={String(dirty)} onSubmit={(event) => event.preventDefault()}>
          <input id="rule-id" type="hidden" value={selectedSaved?.id ?? ""} readOnly />
          <input id="revision" type="hidden" value={draft.revision} readOnly />
          <div className="rule-editor-head">
            <h2 data-rule-editor-title>{editorTitle}</h2>
            <span className="mono muted" data-rule-revision>{selectedSaved ? "Revision " + String(draft.revision) : ""}</span>
          </div>
          <div className="rule-fields">
            <label className="name-field">Name<input id="name" maxLength={80} required value={draft.name}
              onChange={(event) => updateField("name", event.currentTarget.value)} /></label>
            <div className="cooldown-pair">
              <label>Cooldown (s)<input id="cooldown" type="number" min="0" max="86400" value={draft.cooldown_s}
                className="mono" onChange={(event) => updateField("cooldown_s", Number(event.currentTarget.value))} /></label>
              <label>Gilt je<select id="cooldown-scope" value={draft.cooldown_scope}
                onChange={(event) => updateField("cooldown_scope", event.currentTarget.value as Rule["cooldown_scope"])}>
                <option value="rule">Regel</option><option value="user">Nutzer</option>
              </select></label>
            </div>
            <label>Priorität<select id="priority" value={draft.priority}
              onChange={(event) => updateField("priority", Number(event.currentTarget.value) as Rule["priority"])}>
              <option value="0">Normal</option><option value="1">Hoch</option>
            </select></label>
            <label>Text vorlesen<select id="tts-user-text" value={draft.tts_user_text == null ? "" : String(draft.tts_user_text)}
              onChange={(event) => updateField("tts_user_text", event.currentTarget.value === ""
                ? null : event.currentTarget.value === "true")}>
              <option value="">Wie im Alert</option><option value="true">Ja</option><option value="false">Nein</option>
            </select></label>
            <label>Eigener Text<input id="text-override" maxLength={500} value={draft.text_override ?? ""}
              onChange={(event) => updateField("text_override", event.currentTarget.value || null)} /></label>
          </div>
          <div className="rule-section" hidden={Boolean(selectedSaved?.is_fallback)}>
            <h3>Bedingungen · alle müssen zutreffen</h3>
            <div id="conditions" className="conditions">
              {draft.conditions.all.map((condition, index) => <ConditionEditor
                key={(selectedSaved?.id ?? "new") + ":" + eventType + ":" + index}
                condition={condition}
                fields={fields}
                onChange={(next) => updateCondition(index, next)}
                onRemove={() => removeCondition(index)}
              />)}
            </div>
            <button type="button" className="btn-quiet" id="add-condition" hidden={Boolean(selectedSaved?.is_fallback)}
              disabled={draft.conditions.all.length >= (eventType === "alertwerk.sub" ? 13 : 12)}
              onClick={() => addCondition()}>+ Bedingung</button>
          </div>
          <div className="rule-section">
            <h3>Immer ausführen</h3>
            <div className="action-list" data-always-actions>
              {draft.always_actions.map((action, index) => <ActionEditor
                key={(selectedSaved?.id ?? "new") + ":" + eventType + ":always:" + index}
                action={toActionDraft(action)}
                alerts={alerts}
                counters={counters}
                eventType={eventType}
                allowPlayback={false}
                playbackConflictTitle="Pro Variante ist nur eine Abspiel-Aktion möglich (zusammen mit „Immer ausführen“)."
                hasPlaybackAction={false}
                topfiStatus={topfiLabel}
                onChange={(next) => updateAction("always_actions", index, next)}
                onRemove={() => updateDraft({ always_actions: draft.always_actions.filter((_, at) => at !== index) })}
              />)}
            </div>
            <button type="button" className="btn-quiet" data-add-always onClick={addAlwaysAction}>+ Aktion</button>
          </div>
          <div className="rule-section">
            <h3>Varianten</h3>
            <div className="choice-list" data-choices>
              {draft.choices.map((choice, choiceIndex) => <div className="choice-row choice-card" data-choice-row data-choice-card
                key={(selectedSaved?.id ?? "new") + ":" + eventType + ":choice:" + choiceIndex}>
                <div className="choice-card-header" data-choice-header>
                  <strong data-choice-title>{"Variante " + String(choiceIndex + 1)}</strong>
                  <label className="choice-weight" data-choice-weight-group>
                    <span>Gewicht</span>
                    <span className="choice-weight-control">
                      <input type="number" min="0" max="100" className="mono" aria-label="Gewicht in Prozent"
                        data-choice-weight value={choice.weight_pct}
                        onChange={(event) => updateChoice(choiceIndex, { weight_pct: Number(event.currentTarget.value) })} />
                      <span aria-hidden="true">%</span>
                    </span>
                  </label>
                  <button type="button" className="choice-card-remove" aria-label={`Variante ${String(choiceIndex + 1)} entfernen`}
                    title={`Variante ${String(choiceIndex + 1)} entfernen`}
                    onClick={() => updateDraft({ choices: draft.choices.filter((_, at) => at !== choiceIndex) })}>
                    <Icon name="remove" />
                  </button>
                </div>
                <div className="choice-card-body" data-choice-body>
                  <div className="action-list choice-actions" data-choice-actions>
                    {choice.actions.map((action, actionIndex) => <ActionEditor
                      key={(selectedSaved?.id ?? "new") + ":" + eventType + ":choice:" + choiceIndex + ":action:" + actionIndex}
                      action={toActionDraft(action)}
                      alerts={alerts}
                      counters={counters}
                      eventType={eventType}
                      allowPlayback
                      playbackConflictTitle="Pro Variante ist nur eine Abspiel-Aktion möglich (zusammen mit „Immer ausführen“)."
                      hasPlaybackAction={draft.always_actions.some(isPlaybackAction) ||
                        choice.actions.some((candidate, at) => at !== actionIndex && isPlaybackAction(candidate))}
                      topfiStatus={topfiLabel}
                      onChange={(next) => updateAction("choices", actionIndex, next, choiceIndex)}
                      onRemove={() => updateChoice(choiceIndex, { actions: choice.actions.filter((_, at) => at !== actionIndex) })}
                    />)}
                  </div>
                  <button type="button" className="btn-quiet choice-add-action" data-add-action
                    onClick={() => addChoiceAction(choiceIndex)}>+ Aktion</button>
                </div>
              </div>)}
            </div>
            <div className="weight-status" data-weight-status data-empty={String(draft.choices.length === 0)}
              data-valid={String(weightsValid)} aria-live="polite">
              <span data-weight-sum>{draft.choices.length
                ? draft.choices.map((choice) => String(Number(choice.weight_pct || 0))).join(" + ") + " = " + String(choiceSum)
                : "Keine Varianten"}</span>
              <button type="button" className="btn-quiet" data-balance-weights onClick={() => {
                if (!draft.choices.length) return;
                const before = draft.choices.slice(0, -1).reduce((sum, choice) => sum + Number(choice.weight_pct || 0), 0);
                updateChoice(draft.choices.length - 1, { weight_pct: Math.max(0, 100 - before) });
              }}>Gewichte angleichen</button>
            </div>
            <button type="button" className="btn-quiet" data-add-choice onClick={addChoice}>+ Variante</button>
          </div>
          <div className="editor-error" id="status" role="status" aria-live="polite">{status}</div>
        </form>
      </section>
    </div>
  </>;

  const ruleAside = <>
    <div className="aside-fields" data-rule-results>
      {preview?.conditions.map((condition, index) => {
        const descriptor = fields.find((field) => field.field === condition.field);
        return <div className="condition-result" key={condition.field + ":" + index}>
          <span>{descriptor?.label ?? "Bedingung " + String(index + 1)}</span>
          <strong data-match={String(condition.matched)}>{condition.matched ? "wahr" : "falsch"}</strong>
        </div>;
      })}
    </div>
    <label>Variante erzwingen<select data-force-choice value={forceChoice} onChange={(event) => setForceChoice(event.currentTarget.value)}>
      <option value="">Zufällig wählen</option>
      {draft.choices.map((choice, index) => <option key={index} value={index}>
        {"Variante " + String(index + 1) + " (" + String(choice.weight_pct) + " %)"}
      </option>)}
    </select></label>
    <label className="property-check"><input type="checkbox" data-run-actions checked={runActions}
      onChange={(event) => setRunActions(event.currentTarget.checked)} />Aktionen wirklich ausführen</label>
    <div className="rule-check-hint" data-rule-check-hint role="status" aria-live="polite">
      {dirty ? "Speichere die Regel zuerst, um sie zu prüfen."
        : !confirmed && rulesQuery.data ? "Regeln werden gerade aktualisiert." : ""}
    </div>
    <div className="rule-test-actions">
      <button type="button" className="btn-small" data-rule-check disabled={dirty || !confirmed || write.isPending}
        onClick={() => { void checkRule(); }}>Regel prüfen</button>
      <button type="button" className="btn-primary" data-rule-test-send
        disabled={!testReady || write.isPending || Boolean(selectedSaved && testingRules.has(selectedSaved.id))}
        aria-busy={selectedSaved ? testingRules.has(selectedSaved.id) : false}
        onClick={() => { void sendRuleTest(); }}>Test senden</button>
    </div>
  </>;

  return <>{form}{active && asideMount ? createPortal(ruleAside, asideMount) : null}</>;
}

function RuleRow({ rule, selected, rules, busy, alerts, onSelect, onToggle, onDelete, onMove }: {
  rule: Rule;
  selected: boolean;
  rules: Rule[];
  busy: boolean;
  alerts: AlertChoice[];
  onSelect: () => void;
  onToggle: () => void;
  onDelete: () => void;
  onMove: (offset: -1 | 1) => void;
}) {
  const isLegacyFallback = rule.is_legacy_fallback === true;
  const isPinned = rule.is_fallback || isLegacyFallback;
  const movable = rules.filter((item) => !item.is_fallback && !item.is_legacy_fallback);
  const index = movable.findIndex((item) => item.id === rule.id);
  const actions = [
    ...(rule.always_actions ?? []).map((action) => actionSummary(action, alerts)),
    ...(rule.choices ?? []).map((choice) => String(choice.weight_pct) + " % " +
      (choice.actions ?? []).map((action) => actionSummary(action, alerts)).join(" + "))
  ];
  const conditions = (rule.conditions?.all ?? []).map((condition) => {
    const descriptor = catalog[rule.event_type].find((field) => field.field === condition.field);
    const value = descriptor?.type === "id" ? "Nutzer ausgewählt" : Array.isArray(condition.value)
      ? String(condition.value.length) + " Werte"
      : condition.value !== null && typeof condition.value === "object" ? "Auswahl" : String(condition.value);
    return (descriptor?.label ?? "Bedingung") + " " + (operatorLabels[condition.op] ?? "ist") + " " + value;
  });
  const topfi = [...(rule.always_actions ?? []), ...(rule.choices ?? []).flatMap((choice) => choice.actions)]
    .some((action) => action.type === "topfi");

  return <article className={"rule-row" + (selected ? " is-selected" : "") +
    (rule.is_fallback ? " fallback-row" : isLegacyFallback ? " legacy-fallback-row" : "")} data-rule-id={rule.id}>
    <button type="button" className="rule-edit" aria-label="Verschieben" disabled={isPinned || busy}
      onKeyDown={(event) => {
        if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
        onMove(event.key === "ArrowUp" ? -1 : 1);
        event.preventDefault();
      }}>{isPinned ? "" : "⠿"}</button>
    {!rule.is_fallback && <button type="button" className="rule-toggle" role="switch"
      aria-checked={Boolean(rule.enabled)} aria-label={"Regel " + rule.name + " aktivieren"} disabled={busy}
      onClick={onToggle} />}
    <button type="button" className="rule-info rule-edit" aria-label={"Regel bearbeiten: " + rule.name} onClick={onSelect}>
      <strong>{rule.is_fallback ? "Sonst" : isLegacyFallback ? "Alle Verlängerungen" : rule.name}</strong>
      <span className="rule-sentence">{rule.is_fallback
        ? "In allen anderen Fällen: " + (actions.join(" · ") || "Keine Aktionen") + "."
        : isLegacyFallback
          ? "Aus der Umstellung: alle Verlängerungen. " + (actions.join(" · ") || "Keine Aktionen") + "."
        : "Wenn " + (conditions.length ? conditions.join(" und ") : "ohne zusätzliche Bedingungen") + ": " +
          (actions.join(" · ") || "Keine Aktionen") + "."}</span>
    </button>
    <div className="rule-tags">
      {rule.is_fallback ? <span className="chip fallback-lock">fest</span> : <>
        {isLegacyFallback && <span className="chip">Umstellung</span>}
        {rule.priority === 1 && <span className="chip">Priorität hoch</span>}
        {rule.cooldown_s > 0 && <span className="chip">Cooldown {rule.cooldown_s} s</span>}
        {topfi && <span className="chip">Topfi</span>}
        <button type="button" className="rule-edit" onClick={onSelect}>Bearbeiten</button>
        {!isLegacyFallback && <>
          <button type="button" className="rule-edit" aria-label="Nach oben verschieben" disabled={index === 0 || busy}
            onClick={() => onMove(-1)}>↑</button>
          <button type="button" className="rule-edit" aria-label="Nach unten verschieben"
            disabled={index === movable.length - 1 || busy} onClick={() => onMove(1)}>↓</button>
        </>}
        <button type="button" className="rule-edit" aria-label="Regel löschen" disabled={busy} onClick={onDelete}>Löschen</button>
      </>}
    </div>
  </article>;
}

function ConditionEditor({ condition, fields, onChange, onRemove }: {
  condition: RuleCondition;
  fields: FieldDescriptor[];
  onChange: (condition: RuleCondition) => void;
  onRemove: () => void;
}) {
  const descriptor = fields.find((field) => field.field === condition.field);
  const operators = descriptor?.operators ?? [condition.op];
  const valueText = displayConditionValue(condition.value);
  const valueSelect = descriptor?.type === "bool" ||
    (descriptor?.type === "enum" && !["in", "nin"].includes(condition.op));
  const valueType = descriptor?.type === "int" && condition.field !== "ctx.combo" &&
    !["in", "nin", "between"].includes(condition.op) ? "number" : "text";

  function changeValue(value: string): void {
    const keepsRawText = ["in", "nin", "between"].includes(condition.op) &&
      condition.field !== "ctx.combo" && condition.field !== "ctx.local_time";
    onChange({ ...condition, value: keepsRawText ? value : parseConditionValue(condition, value, descriptor) });
  }

  function changeField(fieldName: string): void {
    const nextDescriptor = fields.find((field) => field.field === fieldName);
    onChange({
      field: fieldName,
      op: (nextDescriptor?.operators[0] ?? "eq") as ConditionOperator,
      value: nextDescriptor?.type === "bool" ? false : nextDescriptor?.type === "int" ? 0
        : nextDescriptor?.type === "enum" ? nextDescriptor.enumValues?.[0] ?? "" : ""
    });
  }

  function changeOperator(operator: ConditionOperator): void {
    const wasList = isListConditionOperator(condition.op);
    const becomesList = isListConditionOperator(operator);
    let value = condition.value;
    if (!wasList && becomesList) {
      value = operator === "between" || value === "" || value === null ||
        (typeof value === "number" && Number.isNaN(value)) ? [] : [value];
    } else if (wasList && !becomesList) {
      value = Array.isArray(value) ? value[0] ?? emptyConditionValue(descriptor) : value;
    } else if (operator === "between") {
      const parsed = typeof value === "string" ? parseConditionValue({ ...condition, op: operator }, value, descriptor) : value;
      value = Array.isArray(parsed) && parsed.length === 2 ? parsed : [];
    }
    onChange({ ...condition, op: operator, value });
  }

  return <div className="condition" data-dirty="true">
    <select aria-label="Feld" value={condition.field} onChange={(event) => changeField(event.currentTarget.value)}>
      {!descriptor && <option value={condition.field}>Bedingung</option>}
      {(["Häufig", "Alle Felder", "Kontext"] as const).map((group) => {
        const items = fields.filter((field) => field.group === group);
        if (!items.length) return null;
        const sections = [...new Set(items.map((field) => field.section)
          .filter((section): section is string => Boolean(section)))];
        return <optgroup label={group} key={group}>
          {sections.flatMap((section) => items.filter((field) => field.section === section).map((field) =>
            <option value={field.field} key={field.field}>{field.label}</option>))}
          {items.filter((field) => !field.section).map((field) =>
            <option value={field.field} key={field.field}>{field.label}</option>)}
        </optgroup>;
      })}
    </select>
    <select aria-label="Operator" value={condition.op}
      onChange={(event) => changeOperator(event.currentTarget.value as ConditionOperator)}>
      {operators.map((operator) => <option key={operator} value={operator}>{operatorLabels[operator] ?? "ist"}</option>)}
    </select>
    {valueSelect ? <select aria-label="Wert" value={valueText}
      onChange={(event) => changeValue(event.currentTarget.value)} data-condition-value>
      {descriptor?.type === "bool" ? <>
        <option value="true">Ja</option><option value="false">Nein</option>
      </> : (descriptor?.enumValues ?? []).map((value) => <option key={value} value={value}>
        {enumValueLabels[value] ?? value}
      </option>)}
    </select> : <input aria-label="Wert" type={valueType} step="1" value={valueText}
      placeholder={conditionPlaceholder(condition, descriptor)} onChange={(event) => changeValue(event.currentTarget.value)} />}
    <button type="button" aria-label="Bedingung entfernen" onClick={onRemove}>×</button>
  </div>;
}

function ActionEditor({ action, alerts, counters, eventType, allowPlayback, hasPlaybackAction, playbackConflictTitle,
  topfiStatus, onChange, onRemove }: {
  action: ActionDraft;
  alerts: AlertChoice[];
  counters: CounterOption[];
  eventType: RuleEventType;
  allowPlayback: boolean;
  hasPlaybackAction: boolean;
  playbackConflictTitle: string;
  topfiStatus: string;
  onChange: (action: ActionDraft) => void;
  onRemove: () => void;
}) {
  const [unchanged, setUnchanged] = useState(true);
  const type = action.type;
  const choices: Array<[string, string]> = [
    ["ignore", "Ignorieren"],
    ...(allowPlayback ? [["alert", "Alert abspielen"] as [string, string]] : []),
    ...(allowPlayback && (eventType === "alertwerk.sub" || TOPFI_TYPES.includes(eventType as typeof TOPFI_TYPES[number]))
      ? [["topfi", "An Topfi geben"] as [string, string]] : []),
    ...(eventType === "channel.chat.message" ? [["chat_reply", "Chat-Antwort"] as [string, string]] : [])
  ];
  const supported = choices.some(([value]) => value === type);

  function replaceType(nextType: string): void {
    setUnchanged(false);
    if (nextType === "alert") onChange({ type: nextType, alert_id: alerts[0]?.id ?? 0 });
    else if (nextType === "topfi") onChange({ type: nextType, fallback_alert_id: alerts[0]?.id ?? 0,
      after_busy: "fallback" });
    else if (nextType === "ignore") onChange({ type: nextType, count_as: null });
    else if (nextType === "chat_reply") onChange({ type: nextType, mode: "fixed", text: "" });
    else onChange({ type: nextType });
  }

  function setField(name: string, value: unknown): void {
    setUnchanged(false);
    onChange({ ...action, [name]: value });
  }

  return <div className="action-editor-item" data-action-editor-item>
    <div className="action-chip" data-action-row data-unchanged={String(unchanged)}>
      <select aria-label="Aktion" value={type} onChange={(event) => replaceType(event.currentTarget.value)}>
        {choices.map(([value, label]) => {
          const blocked = hasPlaybackAction && (value === "alert" || value === "topfi");
          return <option value={value} key={value} disabled={blocked} title={blocked ? playbackConflictTitle : undefined}>{label}</option>;
        })}
        {!supported && <option value={type} disabled={type === "topfi" || (!allowPlayback &&
          (type === "alert" || type === "topfi"))}>{actionLabels[type] ?? "Aktion"}</option>}
      </select>
      <span className="action-config">
        {type === "alert" && <select aria-label="Alert" data-action-alert value={String(action.alert_id ?? "")}
          onChange={(event) => setField("alert_id", Number(event.currentTarget.value))}>
          <option value="">Alert wählen</option>
          {alerts.map((alert) => <option value={alert.id} key={alert.id}>{alert.name}</option>)}
        </select>}
        {type === "topfi" && <>
          <label className="topfi-action-field" data-topfi-action-field>
            <span>Ersatz-Alert</span>
            <select aria-label="Ersatz-Alert" data-action-alert value={String(action.fallback_alert_id ?? "")}
              onChange={(event) => setField("fallback_alert_id", Number(event.currentTarget.value))}>
              <option value="">Alert wählen</option>
              {alerts.map((alert) => <option value={alert.id} key={alert.id}>{alert.name}</option>)}
            </select>
          </label>
          <label className="topfi-action-field" data-topfi-action-field>
            <span>Wenn Topfi belegt</span>
            <select aria-label="Wenn Topfi belegt" data-topfi-after-busy
              value={String(action.after_busy ?? "fallback")}
              onChange={(event) => setField("after_busy", event.currentTarget.value)}>
              <option value="fallback">Lokaler Alert</option>
              <option value="retopfi">Erneut Topfi</option>
            </select>
          </label>
          <span className="topfi-action-status" data-topfi-action-status aria-live="polite">{topfiStatus}</span>
        </>}
        {type === "chat_reply" && <input data-action-text placeholder={action.mode === "claude" ? "KI-Antwort-Prompt" : "Chat-Antwort"}
          value={String(action.mode === "claude" ? action.prompt ?? "" : action.text ?? "")}
          onChange={(event) => setField(action.mode === "claude" ? "prompt" : "text", event.currentTarget.value)} />}
        {type === "obs_scene" && <input data-action-scene placeholder="Szenenname" value={String(action.scene ?? "")}
          onChange={(event) => setField("scene", event.currentTarget.value)} />}
        {type === "counter" && <>
          <select data-action-counter aria-label="Zähler" value={String(action.counter ?? "")}
            onChange={(event) => setField("counter", event.currentTarget.value)}>
            <option value="">Zähler wählen</option>
            {typeof action.counter === "string" && !counters.some((counter) => counter.name === action.counter) &&
              <option value={String(action.counter)}>{String(action.counter)}</option>}
            {counters.map((counter) => <option value={counter.name} key={counter.name}>{counter.label}</option>)}
          </select>
          <input data-action-delta aria-label="Änderung oder {amount}" type="text" placeholder="Änderung oder {amount}"
            value={String(action.delta ?? 1)} onChange={(event) => {
              const value = event.currentTarget.value.trim();
              setField("delta", value === "{amount}" ? value : value === "" ? 0 : Number(value));
            }} />
        </>}
        {type === "webhook" && <span className="muted">Webhook-Ziel bleibt gespeichert</span>}
      </span>
      <button type="button" aria-label="Aktion entfernen" onClick={onRemove}>×</button>
    </div>
  </div>;
}

async function performRuleWrite(api: string, variables: MutationVariables): Promise<MutationResult> {
  const listPath = api + "/rules?event_type=" + encodeURIComponent(variables.eventType);
  if (variables.kind === "save") {
    const draft = variables.draft;
    const saved = await request<Rule>(draft.id > 0 ? api + "/rules/" + draft.id : api + "/rules", {
      method: draft.id > 0 ? "PUT" : "POST",
      body: rulePayload(draft)
    });
    try {
      const data = await request<RuleList>(listPath);
      return { saved, rules: data.rules };
    } catch {
      return { saved };
    }
  }
  if (variables.kind === "toggle") {
    const saved = await request<unknown>(api + "/rules/" + variables.rule.id, { method: "PUT", body: variables.body });
    try {
      const data = await request<RuleList>(listPath);
      const current = data.rules.find((rule) => rule.id === variables.rule.id);
      return { ...(current ? { saved: current } : isRule(saved) ? { saved } : {}), rules: data.rules };
    } catch {
      return isRule(saved) ? { saved } : {};
    }
  }
  if (variables.kind === "delete") {
    await request(api + "/rules/" + variables.rule.id, {
      method: "DELETE",
      body: { expected_revision: variables.rule.revision, expected_record_id: variables.rule.record_id }
    });
    try {
      const data = await request<RuleList>(listPath);
      return { rules: data.rules };
    } catch {
      return {};
    }
  }
  const data = await request<RuleList>(api + "/rules/reorder", {
    method: "POST",
    body: {
      event_type: variables.eventType,
      ids: variables.ids,
      expected_revisions: variables.expectedRevisions,
      expected_record_ids: variables.expectedRecordIds
    }
  });
  return { rules: data.rules };
}

function applyWriteResult(previous: RuleList | undefined, variables: MutationVariables, result: MutationResult): RuleList {
  if (result.rules) return { rules: result.rules };
  const rules = [...(previous?.rules ?? [])];
  if (variables.kind === "delete") return { rules: rules.filter((rule) => rule.id !== variables.rule.id) };
  if (variables.kind === "save" && result.saved) {
    const withoutSaved = rules.filter((rule) => rule.id !== result.saved!.id);
    const fallback = withoutSaved.findIndex((rule) => rule.is_fallback || rule.is_legacy_fallback);
    const position = Number.isSafeInteger(result.saved.position)
      ? Math.min(Math.max(result.saved.position, 0), withoutSaved.length)
      : fallback < 0 ? withoutSaved.length : fallback;
    withoutSaved.splice(position, 0, result.saved);
    return { rules: withoutSaved };
  }
  if (variables.kind === "toggle") {
    const index = rules.findIndex((rule) => rule.id === variables.rule.id);
    if (index >= 0) rules[index] = { ...rules[index]!, enabled: !variables.rule.enabled };
  }
  return { rules };
}

function makeBlankRule(eventType: RuleEventType, alertId: number): Rule {
  return {
    id: 0, event_type: eventType, position: 0, enabled: true, name: "",
    conditions: { v: 1, all: [] }, text_override: null, cooldown_s: 0, cooldown_scope: "rule", priority: 0,
    is_fallback: false, always_actions: [{ type: "ignore", count_as: null }],
    choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: alertId }] }],
    needs_remote: false, tts_user_text: null, updated_at: 0, revision: 0
  };
}

function rulePayload(rule: Rule): Record<string, unknown> {
  const conditions = {
    ...rule.conditions,
    all: rule.conditions.all.map((condition) => {
      const descriptor = catalog[rule.event_type].find((field) => field.field === condition.field);
      const isRawMultiValue = typeof condition.value === "string" && ["in", "nin", "between"].includes(condition.op) &&
        condition.field !== "ctx.combo" && condition.field !== "ctx.local_time";
      return isRawMultiValue
        ? { ...condition, value: parseConditionValue(condition, condition.value as string, descriptor) }
        : condition;
    })
  };
  return {
    event_type: rule.event_type, name: rule.name.trim(), enabled: rule.enabled, priority: rule.priority,
    conditions, text_override: rule.text_override, cooldown_s: rule.cooldown_s,
    cooldown_scope: rule.cooldown_scope, tts_user_text: rule.tts_user_text,
    always_actions: rule.always_actions, choices: rule.choices,
    expected_revision: rule.id > 0 ? rule.revision : 0,
    ...(rule.id > 0 && rule.record_id ? { expected_record_id: rule.record_id } : {})
  };
}

function actionSummary(action: RuleAction, alerts: AlertChoice[]): string {
  if (action.type === "alert") {
    return "Alert „" + (alerts.find((item) => item.id === action.alert_id)?.name ?? "Alert") + "“";
  }
  return actionLabels[action.type] ?? "Aktion";
}

function ruleTestFields(rule: Rule, fields: FieldDescriptor[]): Record<string, unknown> {
  const values: Record<string, unknown> = {};
  const explicitFields = new Set<string>();
  const conditions = rule.conditions?.all ?? [];
  const subKindConditions = rule.event_type === "alertwerk.sub"
    ? conditions.filter((condition) => condition.field === "ctx.sub_kind") : [];
  const renewalFixture = rule.event_type === "alertwerk.sub" &&
    concreteSubType({ conditions: rule.conditions ?? { v: 1, all: [] } }) === "channel.subscription.message";
  const kindMatches = (condition: typeof subKindConditions[number], kind: string): boolean => {
    if (condition.op === "eq") return condition.value === kind;
    if (condition.op === "neq") return condition.value !== kind;
    if (condition.op === "in") return Array.isArray(condition.value) && condition.value.includes(kind);
    if (condition.op === "nin") return Array.isArray(condition.value) && !condition.value.includes(kind);
    return true;
  };
  const eligibleKinds = ["new", "renewal"].filter((kind) => subKindConditions.every((condition) =>
    kindMatches(condition, kind)));
  const preferredKind = renewalFixture ? "renewal" : "new";
  const fixtureKind = eligibleKinds.includes(preferredKind) ? preferredKind : eligibleKinds[0] ?? preferredKind;
  if (rule.event_type === "alertwerk.sub") {
    Object.assign(values, { "ctx.sub_kind": fixtureKind, "ctx.sub_months": 1,
      "ctx.upgrade": true, "ctx.upgrade_kind": "tier",
      "ctx.previous_tier": "1000", "ctx.duration_months": 1 });
  }
  for (const condition of conditions) {
    if (condition.op === "in_list" || condition.op === "not_in_list") continue;
    const isTwitchField = condition.field.startsWith("twitch.");
    const isUpgradeField = rule.event_type === "alertwerk.sub" && condition.field !== "ctx.sub_kind" &&
      ["ctx.upgrade", "ctx.upgrade_kind", "ctx.previous_tier", "ctx.duration_months"].includes(condition.field);
    const isSubField = rule.event_type === "alertwerk.sub" &&
      ["ctx.sub_kind", "ctx.sub_months", "ctx.sub_streak_months"].includes(condition.field);
    if (!isTwitchField && !isUpgradeField && !isSubField) continue;
    const descriptor = fields.find((item) => item.field === condition.field);
    let value = condition.value;
    if (Array.isArray(value)) value = value[0] ?? "";
    const enumAlternative = descriptor?.type === "enum"
      ? descriptor.enumValues?.find((item) => !((condition.op === "neq" ? [condition.value] :
        Array.isArray(condition.value) ? condition.value : [condition.value]).includes(item)))
      : undefined;
    if (condition.field === "ctx.sub_kind") {
      explicitFields.add(condition.field);
      continue;
    }
    if (condition.op === "neq" && isUpgradeField) {
      if (condition.field === "ctx.upgrade") value = condition.value !== true;
      else if (descriptor?.type === "enum") value = enumAlternative ?? value;
      else value = typeof value === "number" ? value + 1 : value;
    } else if (condition.op === "neq") {
      value = descriptor?.type === "enum" ? enumAlternative ?? value
        : typeof value === "number" ? value + 1 : String(value) === "Preview" ? "Preview 2" : "Preview";
    }
    else if ((condition.op === "gte" || condition.op === "lte") && Number.isFinite(Number(value))) value = Number(value);
    else if (condition.op === "between") {
      if (descriptor?.type !== "int" || !Array.isArray(condition.value) ||
          !condition.value.every((item) => Number.isSafeInteger(item))) continue;
      const low = condition.value[0] as number;
      const high = condition.value[1] as number;
      value = Math.min(Math.floor(high), Math.max(Math.ceil(low), Math.ceil(low)));
    } else if (condition.op === "in" && Array.isArray(condition.value)) value = condition.value[0] ?? "";
    else if (condition.op === "nin") value = descriptor?.type === "int" ? 999
      : descriptor?.type === "enum" ? enumAlternative ?? value : "Preview";
    else if (condition.op === "contains") value = String(value || "Preview");
    const fixtureField = isTwitchField ? condition.field.slice(7) : condition.field;
    values[fixtureField] = value;
    explicitFields.add(fixtureField);
  }
  if (rule.event_type === "alertwerk.sub" && values["ctx.sub_kind"] === "renewal") {
    if (Object.hasOwn(values, "ctx.sub_months") && !explicitFields.has("cumulative_months")) {
      values.cumulative_months = values["ctx.sub_months"];
    }
    if (Object.hasOwn(values, "ctx.sub_streak_months") && !explicitFields.has("streak_months")) {
      values.streak_months = values["ctx.sub_streak_months"];
    }
  }
  if (values["ctx.upgrade"] === false) {
    values["ctx.upgrade_kind"] = "none";
    values["ctx.previous_tier"] = null;
  }
  return values;
}

function displayConditionValue(value: unknown): string {
  if (Array.isArray(value)) return value.join(", ");
  if (value !== null && typeof value === "object") return JSON.stringify(value);
  return String(value ?? "");
}

function parseConditionValue(condition: RuleCondition, text: string, descriptor?: FieldDescriptor): unknown {
  if (condition.field === "ctx.combo" || condition.field === "ctx.local_time" ||
      condition.op === "in_list" || condition.op === "not_in_list") {
    try { return JSON.parse(text) as unknown; } catch { return text; }
  }
  if (descriptor?.type === "bool") return text === "true";
  if (["in", "nin", "between"].includes(condition.op)) {
    if (text.trim().startsWith("[")) {
      try {
        const parsed: unknown = JSON.parse(text);
        if (Array.isArray(parsed)) return parsed;
      } catch { /* Keep comma separated values. */ }
    }
    return text.split(",").map((item) => item.trim()).filter(Boolean).map((item) => descriptor?.type === "int"
      ? Number(item) : item);
  }
  if (descriptor?.type === "int") return text.trim() === "" ? Number.NaN : Number(text);
  return text;
}

function isListConditionOperator(operator: ConditionOperator): boolean {
  return operator === "in" || operator === "nin" || operator === "between";
}

function emptyConditionValue(descriptor?: FieldDescriptor): unknown {
  return descriptor?.type === "bool" ? false : descriptor?.type === "int" ? Number.NaN : "";
}

function conditionPlaceholder(condition: RuleCondition, descriptor?: FieldDescriptor): string {
  if (condition.field === "ctx.local_time") return "Zeitfenster und Wochentage";
  if (condition.field === "ctx.combo") return "Ereignisanzahl, Minuten und Bereich";
  if (condition.op === "in_list" || condition.op === "not_in_list") return "Listen-ID";
  if (condition.op === "in" || condition.op === "nin" || condition.op === "between") return "Werte getrennt durch Komma";
  return descriptor?.type === "time" ? "ISO-Zeitstempel" : "Wert";
}

function toActionDraft(action: RuleAction): ActionDraft {
  return action as unknown as ActionDraft;
}

function toRuleAction(action: ActionDraft): RuleAction {
  return action as unknown as RuleAction;
}

function isPlaybackAction(action: { type: string }): boolean {
  return action.type === "alert" || action.type === "topfi";
}

function isRule(value: unknown): value is Rule {
  return typeof value === "object" && value !== null && "id" in value && "event_type" in value && "revision" in value;
}

function ruleError(error: unknown): string {
  if (!(error instanceof Error)) return "Die Regel konnte nicht gespeichert werden.";
  const messages: Record<string, string> = {
    not_authorized: "Für diese Aktion fehlt die Twitch-Autorisierung.",
    forbidden: "Du darfst diese Regel nicht ändern.",
    fallback_protected: "Die Sonst-Regel kann nicht gelöscht werden.",
    fallback_always_on: "Die Sonst-Regel bleibt immer aktiv.",
    weights_sum: "Die Varianten müssen zusammen 100 % ergeben.",
    actions_required: "Füge mindestens eine Aktion hinzu.",
    multiple_alert_actions: "Pro Variante ist nur eine Alert- oder Topfi-Aktion möglich.",
    always_playback_not_allowed: "Alert und Topfi gehören in eine Variante, nicht zu „Immer ausführen“.",
    invalid_event_type: "Dieser Ereignistyp ist nicht verfügbar.",
    revision_conflict: "Die Regel wurde zwischenzeitlich geändert. Lade sie neu.",
    record_identity_conflict: "Die Regel wurde zwischenzeitlich ersetzt. Lade sie neu.",
    request_failed: "Die Anfrage konnte nicht abgeschlossen werden."
  };
  return messages[error.message] ?? "Die Regel konnte nicht gespeichert werden.";
}
