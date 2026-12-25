import { createPortal } from "react-dom";
import { Fragment, useCallback, useEffect, useId, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import type { CSSProperties, PointerEvent, ReactNode, SelectHTMLAttributes } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { RULE_EVENT_TYPES, type AlertDocument, type ConditionOperator, type EventType, type RuleEventType, type Rule, type RuleAction,
  type RuleCondition } from "../../shared/types";
import { concreteSubType } from "../../shared/subscription";
import type { FieldDescriptor } from "../../shared/catalog";
import { EXPECTED_VERSIONS, eventPlaceholderNames, parseEvent } from "../../events";
import { fixtureFor } from "../../fixtures";
import { renderActionTemplate } from "../../actions/template";
import { TOPFI_TYPES } from "../../topfi";
import { ApiError, historyError, request } from "../data/api";
import { keys } from "../data/keys";
import { actionLabels, catalog, enumValueLabels, eventLabels, operatorLabels } from "../labels";
import { useWrite } from "../data/writes";
import { useDraft } from "../shell/drafts";
import { useTabStrip } from "../shell/tab-strip";
import { Icon } from "../editor/AlertOverview";
import { mergeGiftRules } from "../../shared/gift-rules";
import { InheritedRuleRow } from "./InheritedRuleRow";
import { RulePreview, type PreviewSource } from "./RulePreview";
import { isPlaybackAction, previewOfRule, shownChoiceIndex } from "./rule-preview";
import { giftTestFields, hiddenRuleWarning, isPersonalRule, subOnlyConditionLabels, subOnlyWarning, unreachableBecause } from "./gift-rules-ui";
import { revealRuleEditor } from "./reveal-editor";
import { toast } from "../shell/toast";

const eventTypes = RULE_EVENT_TYPES;
interface AlertChoice { id: number; name: string; revision?: number; doc?: AlertDocument }
interface RuleList { rules: Rule[] }
interface RuleCounts { counts: Record<string, number> }
interface RuleListItem { id: number; name: string }
interface CounterItem { name: string; label: string; value: number; goal: number | null }
interface WebhookTarget { target_id: string; name: string; host: string }
const noAlerts: AlertChoice[] = [];
const noRules: Rule[] = [];
const noLists: RuleListItem[] = [];
const noCounters: CounterItem[] = [];
const noTargets: WebhookTarget[] = [];
type ActionDraft = { type: string; [key: string]: unknown };
type MutationVariables =
  | { kind: "save"; eventType: RuleEventType; event_type: RuleEventType; draft: Rule; original?: Rule }
  | { kind: "toggle"; eventType: RuleEventType; event_type: RuleEventType; rule: Rule; body: Record<string, unknown> }
  | { kind: "delete"; eventType: RuleEventType; event_type: RuleEventType; rule: Rule }
  | { kind: "reorder"; eventType: RuleEventType; event_type: RuleEventType; ids: number[]; expectedRevisions: Record<string, number>;
      expectedRecordIds: Record<string, string | undefined> };
interface MutationResult { saved?: Rule; rules?: Rule[] }

export function RulesSection({ channelId, active = true, asideMount = null, previewMount = null, showInternalEvents = false }: {
  channelId: string; active?: boolean; asideMount?: HTMLElement | null; previewMount?: HTMLElement | null;
  showInternalEvents?: boolean;
}) {
  const queryClient = useQueryClient();
  const [eventType, setEventType] = useState<RuleEventType>("channel.raid");
  const eventTabs = useTabStrip(eventType);
  const [selectedRuleState, setSelectedRuleState] = useState<Rule | null>(null);
  const [creating, setCreating] = useState(false);
  const [rulesLoadingAnnounced, setRulesLoadingAnnounced] = useState(false);
  const [status, setStatus] = useState("");
  const [preview, setPreview] = useState<{ conditions: Array<{ field: string; matched: boolean }>; text: string; matched: boolean } | null>(null);
  const [forceChoice, setForceChoice] = useState("");
  const [runActions, setRunActions] = useState(false);
  const [testAs, setTestAs] = useState<"sub" | "gift">("sub");
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [templateOpen, setTemplateOpen] = useState(false);
  const [creatingCounterAt, setCreatingCounterAt] = useState<number | null>(null);
  const [newCounterLabel, setNewCounterLabel] = useState("");
  const [counterCreateStatus, setCounterCreateStatus] = useState("");
  const [customCooldown, setCustomCooldown] = useState<{ selection: string; unit: number } | null>(null);
  const [customSceneModes, setCustomSceneModes] = useState<ReadonlySet<string>>(() => new Set());
  const [customCounterDeltaActions, setCustomCounterDeltaActions] = useState<ReadonlySet<RuleAction>>(() => new Set());
  const selectionGeneration = useRef(0);
  const ruleCheckGeneration = useRef(0);
  const testInFlight = useRef(new Set<number>());
  const actionIdentities = useRef(new WeakMap<object, number>());
  const counterSelectionVersions = useRef(new Map<number, number>());
  const nextActionIdentity = useRef(0);
  const pendingListConditions = useRef(new WeakSet<RuleCondition>());
  const resetCounterEditorState = useCallback(() => {
    setCreatingCounterAt(null);
    setNewCounterLabel("");
    setCounterCreateStatus("");
    setCustomCounterDeltaActions(new Set());
  }, []);
  const [testingRules, setTestingRules] = useState<ReadonlySet<number>>(() => new Set());
  const dragBoundary = useRef<number | null>(null);
  const api = "/api/c/" + encodeURIComponent(channelId);
  const visibleEventTypes: readonly RuleEventType[] = showInternalEvents ? eventTypes
    : eventTypes.filter((type) => type !== "alertwerk.test");

  useEffect(() => {
    if (!templateOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setTemplateOpen(false);
      document.querySelector<HTMLButtonElement>("[data-rule-template]")?.focus();
    };
    document.addEventListener("keydown", closeOnEscape);
    return () => document.removeEventListener("keydown", closeOnEscape);
  }, [templateOpen]);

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
  const allRulesQuery = useQuery<RuleList>({
    queryKey: keys.rules(channelId),
    queryFn: ({ signal }) => request<RuleList>(api + "/rules", { signal }),
    enabled: active,
    staleTime: 30_000
  });
  const onGiftTab = eventType === "channel.subscription.gift";
  const subRulesQuery = useQuery<RuleList>({
    queryKey: keys.rules(channelId, "alertwerk.sub"),
    queryFn: ({ signal }) => request<RuleList>(api + "/rules?event_type=alertwerk.sub", { signal }),
    enabled: active && onGiftTab,
    staleTime: 0
  });
  const listsQuery = useQuery<{ lists: RuleListItem[] }>({
    queryKey: keys.lists(channelId),
    queryFn: ({ signal }) => request<{ lists: RuleListItem[] }>(api + "/lists", { signal }),
    enabled: active
  });
  const countersQuery = useQuery<{ counters: CounterItem[] }>({
    queryKey: keys.channel(channelId, "counters"),
    queryFn: ({ signal }) => request<{ counters: CounterItem[] }>(api + "/counters", { signal }),
    enabled: active
  });
  const targetsQuery = useQuery<{ targets: WebhookTarget[] }>({
    queryKey: keys.channel(channelId, "webhook-targets"),
    queryFn: ({ signal }) => request<{ targets: WebhookTarget[] }>(api + "/webhook-targets", { signal }),
    enabled: active
  });
  useEffect(() => {
    if (!rulesQuery.isPending) return;
    const timer = window.setTimeout(() => setRulesLoadingAnnounced(true), 0);
    return () => window.clearTimeout(timer);
  }, [rulesQuery.isPending]);

  const rules = rulesQuery.data?.rules ?? noRules;
  const alerts = alertsQuery.data?.alerts ?? noAlerts;
  const lists = listsQuery.data?.lists ?? noLists;
  const counters = countersQuery.data?.counters ?? noCounters;
  const targets = targetsQuery.data?.targets ?? noTargets;
  const sceneNames = useMemo(() => [...new Set((allRulesQuery.data?.rules ?? []).flatMap((rule) =>
    [...rule.always_actions, ...rule.choices.flatMap((choice) => choice.actions)]
      .filter((action): action is Extract<RuleAction, { type: "obs_scene" }> => action.type === "obs_scene")
      .map((action) => action.scene)))], [allRulesQuery.data]);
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

  /** A write cancels every rules query; the gift tab's sub rules are loaded again afterwards, also when the write failed. */
  const runWrite = useCallback(async (variables: MutationVariables): Promise<MutationResult | undefined> => {
    try { return await write.run(variables); }
    finally {
      // Writes on the sub tab already reload this key (writes.tsx); a second load would keep the test buttons locked longer.
      if (variables.event_type !== "alertwerk.sub") void queryClient.invalidateQueries({ queryKey: keys.rules(channelId, "alertwerk.sub") });
    }
  }, [write, queryClient, channelId]);

  const firstAlertId = alerts[0]?.id ?? 0;
  const blankRule = useMemo(() => makeBlankRule(eventType, firstAlertId), [eventType, firstAlertId]);
  const serverValue = useMemo(() => normalizeRuleForSentenceEditor(
    selectedRule?.event_type === eventType ? selectedRule : blankRule), [blankRule, eventType, selectedRule]);
  const draftController = useDraft("rules", serverValue, {
    validate: (value) => !write.isPending && value.name.trim().length > 0 &&
      (value.choices.length === 0 || value.choices.reduce((sum, choice) => sum + choice.weight_pct, 0) === 100) &&
      (!value.conditions.all.some(isListCondition) || (!listsQuery.isFetching && (!listsQuery.isSuccess ||
        value.conditions.all.every((condition) => !isListCondition(condition) ||
          lists.some((list) => list.id === conditionObject(condition.value).list_id))))),
    onDiscard: resetCounterEditorState,
    save: async (submitted) => {
      if (write.isPending) throw new Error("write_pending");
      const generation = selectionGeneration.current;
      const result = await runWrite({ kind: "save", eventType: submitted.event_type, event_type: submitted.event_type,
        draft: submitted, ...(selectedSaved ? { original: selectedSaved } : {}) });
      if (!result?.saved) return undefined;
      const editorSaved = normalizeRuleForSentenceEditor(result.saved);
      if (selectionGeneration.current === generation && eventType === submitted.event_type) {
        const current = draftRef.current;
        if (submitted.id === 0 && current.id === submitted.id && current.event_type === submitted.event_type) {
          const adopted = JSON.stringify(current) === JSON.stringify(submitted) ? editorSaved :
            { ...current, id: result.saved.id, record_id: result.saved.record_id, revision: result.saved.revision };
          commitDraft(adopted);
        }
        setSelectedRuleState(result.saved);
        setCreating(false);
      }
      toast("Regel gespeichert.");
      return editorSaved;
    }
  });
  const { draft, dirty, discard, setDraft: commitDraft } = draftController;
  const draftRef = useRef(draft);
  const commitDraftRef = useRef(commitDraft);
  useLayoutEffect(() => { draftRef.current = draft; }, [draft]);
  useLayoutEffect(() => { commitDraftRef.current = commitDraft; }, [commitDraft]);
  const setDraft = useCallback((next: Rule) => {
    ruleCheckGeneration.current += 1;
    commitDraftRef.current(next);
    setPreview(null);
    setStatus("");
  }, []);
  useEffect(() => {
    const firstCounter = counters[0];
    if (!firstCounter) return;
    const current = draftRef.current;
    let changed = false;
    const alwaysActions = current.always_actions.map((action) => {
      if (action.type !== "counter" || action.counter) return action;
      changed = true;
      return { ...action, counter: firstCounter.name };
    });
    if (changed) setDraft({ ...current, always_actions: alwaysActions });
  }, [counters, setDraft]);
  useEffect(() => {
    const firstTarget = targets[0];
    if (!firstTarget) return;
    const current = draftRef.current;
    let changed = false;
    const alwaysActions = current.always_actions.map((action) => {
      if (action.type !== "webhook" || action.target_id) return action;
      changed = true;
      return { ...action, target_id: firstTarget.target_id };
    });
    if (changed) setDraft({ ...current, always_actions: alwaysActions });
  }, [setDraft, targets]);
  useEffect(() => {
    if (lists.length === 0) return;
    const current = draftRef.current;
    let changed = false;
    const conditions = current.conditions.all.map((condition) => {
      if (!pendingListConditions.current.has(condition)) return condition;
      pendingListConditions.current.delete(condition);
      changed = true;
      return { ...condition, value: { list_id: lists[0]!.id } };
    });
    if (changed) setDraft({ ...current, conditions: { ...current.conditions, all: conditions } });
  }, [lists, setDraft]);
  const fields = catalog[eventType];
  const confirmed = rulesQuery.isSuccess && !rulesQuery.isFetching;
  const selectedSaved = selectedRule?.event_type === eventType ? selectedRule : null;
  const cooldownSelectionKey = `${eventType}:${creating ? "new" : selectedSaved?.id ?? "none"}`;
  const customCooldownUnit = customCooldown?.selection === cooldownSelectionKey
    ? customCooldown.unit : customCooldownValue(draft.cooldown_s).unit;
  const cooldownInputValue = cooldownValueInUnit(draft.cooldown_s, customCooldownUnit);
  const choicesSaved = selectedSaved !== null && JSON.stringify(draft.choices) ===
    JSON.stringify(normalizeRuleForSentenceEditor(selectedSaved).choices);
  const testReady = !dirty && confirmed && Boolean(selectedSaved && selectedSaved.id > 0) && choicesSaved;
  const savedIncludesGifts = selectedSaved?.event_type === "alertwerk.sub" && selectedSaved.include_gifts === true;
  const giftTest = testAs === "gift" && savedIncludesGifts;
  const giftTestRef = useRef(giftTest);
  useLayoutEffect(() => { giftTestRef.current = giftTest; }, [giftTest]);
  const testAsKey = String(selectedSaved?.id ?? "") + ":" + String(savedIncludesGifts);
  const [seenTestAsKey, setSeenTestAsKey] = useState(testAsKey);
  if (seenTestAsKey !== testAsKey) {
    setSeenTestAsKey(testAsKey);
    setTestAs("sub");
    clearPreview();
  }
  const forceChoices = selectedSaved?.choices ?? draft.choices;
  const forcedChoiceIndex = Number(forceChoice);
  const forceChoiceIsValid = forceChoice !== "" && Number.isInteger(forcedChoiceIndex) &&
    forcedChoiceIndex >= 0 && forcedChoiceIndex < forceChoices.length;
  // Ein Prüfergebnis gilt nur für den Stand der Regel, der geprüft wurde. Schalter, Löschen und Änderungen
  // von anderswo laufen nicht über den Entwurf, deshalb zählt hier die gespeicherte Regel. Dazu gehört der
  // Alert, den die Vorschau zeigt: Wurde er danach geändert, passt der geprüfte Text nicht mehr zum Bild.
  const checkedAlertId = selectedSaved ? previewOfRule(selectedSaved, forceChoiceIsValid ? forcedChoiceIndex : null) : null;
  const checkedAlert = checkedAlertId?.kind === "alert" ? alerts.find((item) => item.id === checkedAlertId.alert_id) : undefined;
  const checkedRuleKey = JSON.stringify([selectedSaved?.id, selectedSaved?.record_id, selectedSaved?.revision,
    checkedAlert?.id, checkedAlert?.revision]);
  const [seenCheckedRuleKey, setSeenCheckedRuleKey] = useState(checkedRuleKey);
  if (seenCheckedRuleKey !== checkedRuleKey) {
    setSeenCheckedRuleKey(checkedRuleKey);
    clearPreview();
  }
  useLayoutEffect(() => { ruleCheckGeneration.current += 1; }, [checkedRuleKey]);
  function updateDraft(patch: Partial<Rule>): void {
    setDraft({ ...draft, ...patch });
  }

  function updateCondition(index: number, condition: RuleCondition): void {
    updateDraft({ conditions: { ...draft.conditions, all: draft.conditions.all.map((item, at) => at === index ? condition : item) } });
  }

  function updateAction(list: "always_actions" | "choices", index: number, action: ActionDraft, choiceIndex?: number): void {
    if (list === "always_actions") {
      const previous = draft.always_actions[index];
      const replacement = toRuleAction(action);
      const identity = previous ? actionIdentities.current.get(previous) : undefined;
      if (identity !== undefined) actionIdentities.current.set(replacement, identity);
      if (previous) transferCounterDeltaMode(previous, replacement);
      updateDraft({ always_actions: draft.always_actions.map((item, at) => at === index ? replacement : item) });
      return;
    }
    const previous = choiceIndex === undefined ? undefined : draft.choices[choiceIndex]?.actions[index];
    const replacement = toRuleAction(action);
    if (previous) transferCounterDeltaMode(previous, replacement);
    updateDraft({
      choices: draft.choices.map((choice, at) => at !== choiceIndex ? choice : {
        ...choice,
        actions: choice.actions.map((item, actionAt) => actionAt === index ? replacement : item)
      })
    });
  }

  function getActionIdentity(action: RuleAction): number {
    const existing = actionIdentities.current.get(action);
    if (existing !== undefined) return existing;
    nextActionIdentity.current += 1;
    actionIdentities.current.set(action, nextActionIdentity.current);
    return nextActionIdentity.current;
  }

  function setCounterDeltaMode(action: RuleAction, custom: boolean): void {
    setCustomCounterDeltaActions((current) => {
      const next = new Set(current);
      if (custom) next.add(action);
      else next.delete(action);
      return next;
    });
  }

  function transferCounterDeltaMode(previous: RuleAction, replacement: RuleAction): void {
    setCustomCounterDeltaActions((current) => {
      if (!current.has(previous)) return current;
      const next = new Set(current);
      next.delete(previous);
      next.add(replacement);
      return next;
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
    setCreatingCounterAt(null);
    setCustomCooldown(null);
    setCustomSceneModes(new Set());
    setCustomCounterDeltaActions(new Set());
    setTemplateOpen(false);
    setForceChoice("");
    clearPreview();
  }

  /** Returns false if the user keeps the unsaved draft. */
  function selectRule(rule: Rule): boolean {
    if (dirty && selectedRule?.id === rule.id) return true;
    if (dirty && !window.confirm("Ungespeicherte Regeländerungen verwerfen?")) return false;
    if (dirty) discard();
    selectionGeneration.current += 1;
    setSelectedRuleState(rule);
    setDraft(normalizeRuleForSentenceEditor(rule));
    setCreating(false);
    setCustomCounterDeltaActions(new Set());
    setCreatingCounterAt(null);
    setCustomCooldown(null);
    setCustomSceneModes(new Set());
    setForceChoice("");
    clearPreview();
    return true;
  }

  function startNewRule(): void {
    if (dirty && !window.confirm("Ungespeicherte Regeländerungen verwerfen?")) return;
    if (dirty) discard();
    selectionGeneration.current += 1;
    setSelectedRuleState(null);
    setCreating(true);
    setCreatingCounterAt(null);
    setCustomCooldown(null);
    setCustomSceneModes(new Set());
    setCustomCounterDeltaActions(new Set());
    setTemplateOpen(false);
    setDraft(blankRule);
    setForceChoice("");
    clearPreview();
    requestReveal();
  }

  function addCondition(condition?: RuleCondition): void {
    if (draft.conditions.all.length >= (eventType === "alertwerk.sub" ? 13 : 12)) return;
    const descriptor = fields[0];
    const field = descriptor?.field ?? "ctx.blocked";
    const next = condition ?? { field, op: descriptor?.operators[0] ?? "eq",
      value: defaultConditionValue(field, descriptor) };
    updateDraft({ conditions: { ...draft.conditions, all: [...draft.conditions.all, next] } });
  }

  function removeCondition(index: number): void {
    updateDraft({ conditions: { ...draft.conditions, all: draft.conditions.all.filter((_, at) => at !== index) } });
  }

  function addAlwaysAction(): void {
    updateDraft({ always_actions: [...draft.always_actions, {
      type: "counter", counter: counters[0]?.name ?? "", delta: 1
    }] });
    setCreatingCounterAt(null);
    setNewCounterLabel("");
    setCounterCreateStatus("");
  }

  function removeAlwaysAction(index: number): void {
    const action = draft.always_actions[index];
    if (action?.type === "counter") setCounterDeltaMode(action, false);
    if (creatingCounterAt === index) {
      setCreatingCounterAt(null);
      setNewCounterLabel("");
      setCounterCreateStatus("");
    } else if (creatingCounterAt !== null && creatingCounterAt > index) {
      setCreatingCounterAt(creatingCounterAt - 1);
    }
    const alwaysActions = draft.always_actions.filter((_item, at) => at !== index);
    const hasChoiceAction = draft.choices.some((choice) => choice.actions.length > 0);
    const fallbackIgnore: RuleAction = { type: "ignore", count_as: null };
    const choices = alwaysActions.length > 0 || hasChoiceAction ? draft.choices : draft.choices.length > 0
      ? draft.choices.map((choice, at) => at === 0
        ? { ...choice, actions: [fallbackIgnore] } : choice)
      : [{ weight_pct: 100, actions: [fallbackIgnore] }];
    updateDraft({ always_actions: alwaysActions, choices });
  }

  function addChoice(): void {
    if (draft.choices.length >= 8) return;
    const count = draft.choices.length + 1;
    const newShare = Math.round(100 / count);
    const oldShares = distributeShares(draft.choices.map((choice) => choice.weight_pct), 100 - newShare);
    const next = draft.choices.map((choice, index) => ({ ...choice, weight_pct: oldShares[index]! }));
    next.push({ weight_pct: newShare, actions: [{ type: "alert", alert_id: alerts[0]?.id ?? 0 }] });
    updateDraft({ choices: next });
  }

  function setChoiceWeight(index: number, rawValue: number): void {
    if (draft.choices.length < 2) return;
    const share = Math.max(0, Math.min(100, Math.round(Number.isFinite(rawValue) ? rawValue : 0)));
    const otherIndexes = draft.choices.map((_choice, at) => at).filter((at) => at !== index);
    const shares = distributeShares(otherIndexes.map((at) => draft.choices[at]!.weight_pct), 100 - share);
    updateDraft({ choices: draft.choices.map((choice, at) => at === index
      ? { ...choice, weight_pct: share }
      : { ...choice, weight_pct: shares[otherIndexes.indexOf(at)]! }) });
  }

  function setChoiceBoundary(index: number, desiredShare: number): void {
    const before = draft.choices.slice(0, index).reduce((sum, choice) => sum + choice.weight_pct, 0);
    const pair = draft.choices[index]!.weight_pct + draft.choices[index + 1]!.weight_pct;
    const first = Math.max(0, Math.min(pair, Math.round(desiredShare - before)));
    updateDraft({ choices: draft.choices.map((choice, at) => at === index ? { ...choice, weight_pct: first }
      : at === index + 1 ? { ...choice, weight_pct: pair - first } : choice) });
  }

  function equalizeChoices(): void {
    updateDraft({ choices: draft.choices.map((choice, index) => ({
      ...choice, weight_pct: Math.floor(100 / draft.choices.length) + (index < 100 % draft.choices.length ? 1 : 0)
    })) });
  }

  function setChoicePlayback(index: number, type: string): void {
    const choice = draft.choices[index]!;
    if (type === "ignore") {
      const actions = choice.actions.filter((action) => !isPlaybackAction(action));
      const hasAnyActions = draft.always_actions.length > 0 || draft.choices.some((item, at) =>
        at === index ? actions.length > 0 : item.actions.length > 0);
      updateChoice(index, { actions: hasAnyActions ? actions : [{ type: "ignore", count_as: null }] });
      return;
    }
    const hasPlayback = choice.actions.some(isPlaybackAction);
    const sideEffectCount = choice.actions.filter((action) => !isPlaybackAction(action)).length;
    if (!hasPlayback && sideEffectCount > 8) {
      setStatus("Diese Variante nutzt alle acht Zusatzaktionen. Entferne zuerst eine Zusatzaktion.");
      return;
    }
    const playback: RuleAction = type === "topfi"
      ? { type: "topfi", fallback_alert_id: alerts[0]?.id ?? 0, after_busy: "fallback" }
      : { type: "alert", alert_id: alerts[0]?.id ?? 0 };
    updateChoice(index, { actions: replaceChoicePlayback(choice.actions, playback) });
  }

  function addChoiceSideEffect(choiceIndex: number): void {
    const choice = draft.choices[choiceIndex]!;
    if (choice.actions.filter((action) => !isPlaybackAction(action)).length >= 8) {
      setStatus("Diese Variante nutzt alle acht Zusatzaktionen. Entferne zuerst eine Zusatzaktion.");
      return;
    }
    updateChoice(choiceIndex, { actions: [...choice.actions, makeSideEffect("counter", counters, targets, sceneNames)] });
  }

  function setChoiceSideEffectType(choiceIndex: number, actionIndex: number, type: string): void {
    const choice = draft.choices[choiceIndex]!;
    const previous = choice.actions[actionIndex];
    if (previous?.type === "counter") setCounterDeltaMode(previous, false);
    const replacement = makeSideEffect(type, counters, targets, sceneNames);
    updateChoice(choiceIndex, { actions: choice.actions.map((action, at) => at === actionIndex ? replacement : action) });
  }

  function removeChoiceSideEffect(choiceIndex: number, actionIndex: number): void {
    const choice = draft.choices[choiceIndex]!;
    const action = choice.actions[actionIndex];
    if (action?.type === "counter") setCounterDeltaMode(action, false);
    updateChoice(choiceIndex, { actions: choice.actions.filter((_item, at) => at !== actionIndex) });
  }

  function setExtraType(index: number, type: string): void {
    const base = makeSideEffect(type, counters, targets, sceneNames) as ActionDraft;
    const previous = draft.always_actions[index];
    if (previous?.type === "counter") {
      const identity = getActionIdentity(previous);
      counterSelectionVersions.current.set(identity, (counterSelectionVersions.current.get(identity) ?? 0) + 1);
    }
    if (previous?.type === "counter") setCounterDeltaMode(previous, false);
    updateAction("always_actions", index, base);
    setCreatingCounterAt(null);
    setNewCounterLabel("");
    setCounterCreateStatus("");
  }

  async function createCounter(index: number): Promise<void> {
    const label = newCounterLabel.trim();
    if (!label) {
      setCounterCreateStatus("Gib einen Namen für den Zähler ein.");
      return;
    }
    const generation = selectionGeneration.current;
    const targetAction = draftRef.current.always_actions[index];
    const targetIdentity = targetAction?.type === "counter" ? getActionIdentity(targetAction) : null;
    const targetCounter = targetAction?.type === "counter" ? targetAction.counter : undefined;
    const targetCounterVersion = targetIdentity === null ? 0 : (counterSelectionVersions.current.get(targetIdentity) ?? 0) + 1;
    if (targetIdentity !== null) counterSelectionVersions.current.set(targetIdentity, targetCounterVersion);
    try {
      const counter = await request<CounterItem>(api + "/counters", { method: "POST", body: { label } });
      queryClient.setQueryData<{ counters: CounterItem[] }>(keys.channel(channelId, "counters"), (current) => ({
        counters: [...(current?.counters ?? []).filter((item) => item.name !== counter.name), counter]
      }));
      if (generation !== selectionGeneration.current) return;
      const latest = draftRef.current;
      const latestIndex = latest.always_actions.findIndex((item) => targetIdentity !== null &&
        actionIdentities.current.get(item) === targetIdentity);
      const action = latestIndex >= 0 ? latest.always_actions[latestIndex] : undefined;
      if (!action || action.type !== "counter" || action.counter !== targetCounter ||
          targetIdentity === null || (counterSelectionVersions.current.get(targetIdentity) ?? 0) !== targetCounterVersion) return;
      setDraft({ ...latest, always_actions: latest.always_actions.map((item, at) => at === latestIndex
        ? { ...action, counter: counter.name } : item) });
      setCreatingCounterAt(null);
      setNewCounterLabel("");
      setCounterCreateStatus("");
    } catch (error) {
      if (generation !== selectionGeneration.current) return;
      if (error instanceof ApiError && (error.status === 404 || error.status === 405)) {
        setCounterCreateStatus("Der Zähler konnte nicht angelegt werden. Prüfe den Bereich „Zähler“.");
      } else setCounterCreateStatus(ruleError(error));
    }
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
      next.always_actions = [];
      next.choices = [{ weight_pct: 100, actions: [{ type: "ignore", count_as: null }] }];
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
    setCreatingCounterAt(null);
    setCustomCounterDeltaActions(new Set());
    setCustomCooldown(null);
    setCustomSceneModes(new Set());
    setTemplateOpen(false);
    setForceChoice("");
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
    const result = await runWrite({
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
    const normalizedRule = moveAlwaysPlaybackIntoChoices(rule);
    const body: Record<string, unknown> = {
      ...normalizedRule, event_type: eventType, enabled: !rule.enabled,
      expected_revision: rule.revision, expected_record_id: rule.record_id
    };
    for (const key of ["id", "record_id", "position", "is_fallback", "is_legacy_fallback", "needs_remote",
      "updated_at", "revision"]) delete body[key];
    await runWrite({ kind: "toggle", eventType, event_type: eventType, rule, body });
  }

  async function deleteRule(rule: Rule): Promise<void> {
    if (write.isPending || rule.is_fallback || !window.confirm("Regel „" + rule.name + "“ löschen?")) return;
    if (dirty) {
      if (!window.confirm("Ungespeicherte Regeländerungen verwerfen?")) return;
      discard();
    }
    setForceChoice("");
    await runWrite({ kind: "delete", eventType, event_type: eventType, rule });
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
    const askedAsGift = giftTest;
    // Geprüft wird die Variante, die die Vorschau zeigt, sonst fiele der Text auf eine zufällige.
    const shown = shownChoiceIndex(selectedSaved, forceChoiceIsValid ? forcedChoiceIndex : null);
    const choice = shown === null ? {} : { force_choice: shown };
    const severalChoices = selectedSaved.choices.length > 1;
    clearPreview();
    try {
      const result = await request<{ matched: boolean; delegated_to_topfi?: boolean;
        conditions: Array<{ field: string; matched: boolean }>; text?: string }>(
        api + "/rules/" + ruleId + "/preview", {
          method: "POST", body: { ...choice, ...(giftTest ? { as: "gift" } : {}),
            fields: giftTest ? giftTestFields(ruleTestFields(selectedSaved, fields)) : ruleTestFields(selectedSaved, fields) }
        });
      if (checkGeneration !== ruleCheckGeneration.current || generation !== selectionGeneration.current || currentEventType !== eventType || dirty ||
          selectedSaved?.id !== ruleId || askedAsGift !== giftTestRef.current) return;
      setPreview({ conditions: result.conditions ?? [], matched: result.matched,
        text: result.text ?? (!result.matched ? "Die Bedingungen treffen nicht zu."
          : result.delegated_to_topfi ? "Topfi spielt diesen Alert."
          : severalChoices && forceChoiceIsValid ? "Diese Variante zeigt keinen Alert." : "Diese Regel zeigt keinen Alert.") });
      setStatus(result.matched ? result.delegated_to_topfi
        ? "Regel passt auf das Testereignis. Aktion wird an Topfi gegeben."
        : "Regel passt auf das Testereignis."
        : "Mindestens eine Bedingung trifft nicht zu.");
    } catch (error) {
      if (checkGeneration === ruleCheckGeneration.current && generation === selectionGeneration.current && currentEventType === eventType &&
          askedAsGift === giftTestRef.current) {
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
    const sentGift = giftTest;
    const allFields = ruleTestFields(selectedSaved, catalog[eventType]);
    const fields = sentGift ? giftTestFields(allFields) : allFields;
    const incomingType = sentGift ? "channel.subscription.gift"
      : eventType === "alertwerk.sub" ? concreteSubType({ payload: fields }) : eventType;
    const body: Record<string, unknown> = {
      type: incomingType, fields, run_fx: runActions, force_rule_id: selectedSaved.id
    };
    if (forceChoiceIsValid) body.force_choice = forcedChoiceIndex;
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

  const subRules = subRulesQuery.data?.rules ?? noRules;
  const focusRuleId = useRef<number | null>(null);
  const [revealRequest, requestReveal] = useReducer((count: number) => count + 1, 0);
  useLayoutEffect(() => { if (revealRequest > 0) revealRuleEditor(); }, [revealRequest]);
  useEffect(() => {
    if (focusRuleId.current === null || eventType !== "alertwerk.sub") return;
    const target = document.querySelector<HTMLElement>(`#rules [data-rule-id='${String(focusRuleId.current)}'] .rule-info`);
    if (!target) return;
    focusRuleId.current = null;
    target.focus();
  }, [eventType, rules]);
  const ownRulesById = useMemo(() => new Map(rules.map((rule) => [rule.id, rule])), [rules]);
  /** The list as a gift checks it on the gift tab (own and inherited rules); the plain list elsewhere. For display only. */
  const listedRules = useMemo(() => onGiftTab ? mergeGiftRules(rules, subRules) : rules, [onGiftTab, rules, subRules]);
  /** The gift rules of the channel, for the hint on the sub tab. Empty until the list of all rules is loaded. */
  const giftRules = useMemo(() => (allRulesQuery.data?.rules ?? []).filter((rule) => rule.event_type === "channel.subscription.gift")
    .sort((a, b) => a.position - b.position), [allRulesQuery.data]);
  const tabMarksRules = eventType === "alertwerk.sub" || onGiftTab;
  function neverReached(rule: Rule, ordered: readonly Rule[]): string | null {
    const above = unreachableBecause(rule, ordered);
    return above ? "Wird nie erreicht, weil „" + above.name + "“ darüber für alle gilt." : null;
  }
  function inheritedWarnings(rule: Rule, ordered: readonly Rule[]): string[] {
    return [neverReached(rule, ordered), subOnlyWarning(subOnlyConditionLabels(rule))]
      .filter((warning): warning is string => warning !== null);
  }
  function rowWarning(rule: Rule, ordered: readonly Rule[]): string | null {
    if (!rule.enabled) return null;
    if (onGiftTab && rule.is_fallback) {
      const hiding = ordered.find((item) => item.event_type === "alertwerk.sub" && item.is_fallback && item.enabled);
      return hiding ? "Wird nie erreicht, weil das „Sonst“ der Subs darüber auch für verschenkte Subs gilt." : null;
    }
    if (rule.is_fallback || rule.is_legacy_fallback === true) return null;
    return hiddenRuleWarning(rule, ordered, eventType === "alertwerk.sub" ? giftRules : null);
  }
  function openSubRule(listed: Rule): void {
    const rule = subRules.find((item) => item.id === listed.id) ?? listed;
    if (dirty && !window.confirm("Ungespeicherte Regeländerungen verwerfen?")) return;
    if (dirty) discard();
    selectionGeneration.current += 1;
    setEventType("alertwerk.sub");
    setSelectedRuleState(rule);
    setCreating(false);
    setCreatingCounterAt(null);
    setCustomCooldown(null);
    setCustomSceneModes(new Set());
    setCustomCounterDeltaActions(new Set());
    setTemplateOpen(false);
    setForceChoice("");
    setDraft(normalizeRuleForSentenceEditor(rule));
    focusRuleId.current = rule.id;
  }
  const giftWarning = draft.include_gifts ? subOnlyWarning(subOnlyConditionLabels(draft)) : null;
  const showList = rulesQuery.data !== undefined;
  const editorTitle = selectedSaved ? "Regel „" + selectedSaved.name + "“" : "Neue Regel";
  const choiceSum = draft.choices.reduce((sum, choice) => sum + Number(choice.weight_pct || 0), 0);
  const weightsValid = draft.choices.length === 0 || choiceSum === 100;
  const eventLabel = eventLabels[eventType] ?? "Ereignis";
  const supportsTopfi = eventType === "alertwerk.sub" || TOPFI_TYPES.includes(eventType as typeof TOPFI_TYPES[number]);
  const fallback = Boolean(selectedSaved?.is_fallback);
  const advancedChanged = draft.priority !== 0 || draft.tts_user_text !== null || draft.text_override !== null;
  const usesTopfi = [...draft.always_actions, ...draft.choices.flatMap((choice) => choice.actions)]
    .some((action) => action.type === "topfi");
  const choicePlayback = (choice: Rule["choices"][number]): RuleAction => choice.actions.find(isPlaybackAction) ??
    choice.actions.find(isNoopIgnore) ?? { type: "ignore", count_as: null };
  const extraSummary = (action: RuleAction): string => {
    if (action.type === "counter") return "Zähler „" + (counters.find((item) => item.name === action.counter)?.label ?? action.counter) + "“ erhöhen";
    if (action.type === "chat_reply") return "Im Chat antworten";
    if (action.type === "obs_scene") return "Szene „" + action.scene + "“ wechseln";
    if (action.type === "webhook") return "An Discord senden";
    if (action.type === "ignore") return action.count_as ? "Zähler „" + action.count_as + "“ beim Ignorieren erhöhen" : "Ignorieren";
    return actionLabels[action.type] ?? "Aktion";
  };
  const summaryToken = (target: "when" | "what" | "extra" | "pause", text: string, color?: string) =>
    <button type="button" className="satz-summary-token" data-summary-target={target}
      onClick={() => jumpToEditorSection(target)}>{color && <span className="satz-swatch" style={{ "--satz-color": color } as CSSProperties} />}{text}</button>;
  const summary = <p className="satz-summary" data-summary-sentence aria-live="polite">
    <span>{fallback ? "Sonst, wenn " : "Bei "}</span>{fallback ? summaryToken("when", "keine Regel darüber passt") : <>
      {summaryToken("when", eventLabel)}{draft.conditions.all.map((condition, index) => <Fragment key={condition.field + ":" + index}>
        <span>{index === 0 ? " mit " : " und "}</span>{summaryToken("when", conditionSummary(condition, fields, lists))}
      </Fragment>)}
    </>}
    <span>: </span>{draft.choices.length ? draft.choices.map((choice, index) => {
      const action = choicePlayback(choice);
      const color = playbackColor(action, index);
      const label = action.type === "alert" ? "Alert „" + (alerts.find((alert) => alert.id === action.alert_id)?.name ?? "Alert") + "“"
        : action.type === "topfi" ? "Topfi spricht" : "nichts abspielen";
      return <Fragment key={index}>{index > 0 && <span>, </span>}{summaryToken("what",
        (draft.choices.length > 1 ? String(choice.weight_pct) + " % " : "") + label, color)}</Fragment>;
    }) : summaryToken("what", "nichts abspielen")}
    {draft.always_actions.length > 0 && <><span>, dazu </span>{summaryToken("extra",
      draft.always_actions.map(extraSummary).join(", "))}</>}
    <span>. Danach </span>{summaryToken("pause", formatCooldown(draft.cooldown_s) + (draft.cooldown_s > 0
      ? draft.cooldown_scope === "user" ? " pro Zuschauer" : " für alle" : ""))}.
  </p>;

  function onSplitPointerDown(event: PointerEvent<HTMLDivElement>): void {
    const handle = (event.target as HTMLElement).closest<HTMLElement>("[data-split-handle]");
    if (!handle) return;
    dragBoundary.current = Number(handle.dataset.splitHandle);
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function onSplitPointerMove(event: PointerEvent<HTMLDivElement>): void {
    if (dragBoundary.current === null) return;
    const bounds = event.currentTarget.getBoundingClientRect();
    if (bounds.width <= 0) return;
    setChoiceBoundary(dragBoundary.current, Math.max(0, Math.min(100, (event.clientX - bounds.left) / bounds.width * 100)));
  }

  function onSplitPointerUp(): void { dragBoundary.current = null; }

  const form = <>
    <div className="panel-head">
      <h1 className="panel-title" data-panel-heading="rules">Regeln</h1>
      <p className="panel-intro">Die Regeln werden von oben nach unten geprüft. Die erste passende Regel spielt, sonst greift „Sonst“.</p>
      <div className="event-tabs" ref={eventTabs} role="tablist" aria-label="Ereignistypen" data-rule-tabs>
        {visibleEventTypes.map((type) => <button
          key={type}
          type="button"
          role="tab"
          data-event={type}
          aria-selected={type === eventType}
          tabIndex={type === eventType ? 0 : -1}
          onClick={() => switchType(type)}
          onKeyDown={(event) => {
            if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
            const index = visibleEventTypes.indexOf(type);
            const offset = event.key === "ArrowRight" ? 1 : -1;
            const next = visibleEventTypes[(index + offset + visibleEventTypes.length) % visibleEventTypes.length]!;
            // Brechen die Reiter um (ab 900 px), kann die Zielzeile unter der klebenden Navigation liegen: dann scrollt der Browser
            // den Fokus mit `scroll-padding` ins Sichtbare. Auf der einzeiligen Leiste kümmert sich `useTabStrip` nur um die Waagerechte.
            document.querySelector<HTMLButtonElement>('[data-rule-tabs] [data-event="' + next + '"]')
              ?.focus({ preventScroll: !window.matchMedia("(min-width: 900px)").matches });
            switchType(next);
            event.preventDefault();
          }}
        ><span className="tab-label" data-label={eventLabels[type] ?? "Ereignis"}>{eventLabels[type] ?? "Ereignis"}</span><span className="mono">
          {countsQuery.data?.counts ? String(countsQuery.data.counts[type] ?? 0) : "—"}
        </span></button>)}
      </div>
    </div>
    <div className="rule-layout panel-body">
      <select id="event-type" defaultValue={eventType} hidden aria-hidden="true">
        {visibleEventTypes.map((type) => <option key={type} value={type}>{eventLabels[type]}</option>)}
      </select>
      <section className="card rules-list">
        <div className="card-head">
          <h2 data-rule-event-label>{eventLabel}</h2>
          <div className="action-row">
            <div className="rule-template-control">
              <button type="button" className="btn-small" data-rule-template aria-expanded={templateOpen}
                onClick={() => setTemplateOpen((open) => !open)}>Aus Vorlage</button>
              <div className="rule-template-menu" data-rule-template-menu hidden={!templateOpen}>
                {["Bot-Schutz", "Stammraider", "Erster Sub", "Upgrade", "Topfi teilweise"].map((kind) => <button
                  key={kind}
                  type="button"
                  data-template-kind={kind}
                  disabled={(kind === "Stammraider" && eventType !== "channel.raid") ||
                    ((kind === "Erster Sub" || kind === "Upgrade" || kind === "Topfi teilweise") &&
                      eventType !== "alertwerk.sub")}
                  onClick={() => {
                    if (makeTemplate(kind)) {
                      setTemplateOpen(false);
                      requestReveal();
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
          {showList && onGiftTab && subRulesQuery.isError && <p className="muted rules-message" data-inherited-status>
            {subRulesQuery.data
              ? "Die Sub-Regeln für verschenkte Subs konnten nicht aktualisiert werden. Die übernommenen Zeilen sind möglicherweise veraltet."
              : "Die Sub-Regeln für verschenkte Subs konnten nicht geladen werden. Die Liste zeigt nur die eigenen Regeln; die wirkliche Prüfreihenfolge kann davon abweichen."}</p>}
          {showList && onGiftTab && subRulesQuery.isPending &&
            <p className="muted rules-message" data-inherited-status>Sub-Regeln für verschenkte Subs werden geladen …</p>}
          {showList && listedRules.map((rule) => {
            const own = ownRulesById.get(rule.id);
            if (!own || own.event_type !== eventType) {
              return <InheritedRuleRow key={"inherited:" + rule.id} rule={rule}
                sentence={ruleSentence(rule, alerts)} personal={isPersonalRule(rule)}
                warnings={rule.enabled ? inheritedWarnings(rule, listedRules) : []}
                onOpen={() => openSubRule(rule)} />;
            }
            return <RuleRow
              key={eventType + ":" + rule.id}
              rule={own}
              selected={selectedSaved?.id === rule.id}
              rules={rules}
              busy={write.isPending}
              alerts={alerts}
              personal={tabMarksRules && !own.is_fallback && isPersonalRule(own)}
              includesGifts={eventType === "alertwerk.sub" && own.include_gifts === true}
              warning={rowWarning(own, listedRules)}
              onSelect={() => { selectRule(own); }}
              onEdit={() => { if (selectRule(own)) requestReveal(); }}
              onToggle={() => { toggleRule(own).catch(ignoreRejectedWrite); }}
              onDelete={() => { deleteRule(own).catch(ignoreRejectedWrite); }}
              onMove={(offset) => { moveRule(own, offset).catch(ignoreRejectedWrite); }}
            />;
          })}
          {showList && rules.length === 0 && !rulesQuery.isError &&
            <p className="muted rules-message rules-empty-message">Noch keine Regeln für diesen Ereignistyp.</p>}
        </div>
      </section>
      <section className="rule-editor satz-editor">
        <form id="rule-form" noValidate data-dirty={String(dirty)} onSubmit={(event) => event.preventDefault()}>
          <input id="rule-id" type="hidden" value={selectedSaved?.id ?? ""} readOnly />
          <input id="revision" type="hidden" value={draft.revision} readOnly />
          <div className="satz-head" role="group" aria-label={editorTitle} tabIndex={-1}>
            <label className="satz-rule-name"><span className="sr-only">Name der Regel</span>
              <input id="name" maxLength={80} required value={draft.name} disabled={fallback}
                aria-label="Name der Regel" placeholder="Name der Regel"
                onChange={(event) => updateField("name", event.currentTarget.value)} />
            </label>
            <span className="satz-event-label" data-rule-editor-event>{eventLabel}</span>
            <button type="button" className="satz-advanced-toggle" data-advanced-toggle aria-expanded={advancedOpen}
              aria-controls="erweitert" onClick={() => setAdvancedOpen((open) => !open)}>
              Erweitert<Icon name="chevron" />
              {!advancedOpen && advancedChanged && <>
                <span className="satz-advanced-dot" data-advanced-changed aria-hidden="true" />
                <span className="sr-only"> (Einstellungen angepasst)</span>
              </>}
            </button>
            <h2 className="sr-only" data-rule-editor-title>{editorTitle}</h2>
            <span className="sr-only" data-rule-revision>{selectedSaved ? "Revision " + String(draft.revision) : ""}</span>
          </div>
          {summary}
          <section className="satz-section" id="wann" tabIndex={-1} aria-labelledby="wann-heading">
            <h2 id="wann-heading">Wann?<small>{fallback ? "feste Regel am Ende" : "alle Bedingungen müssen passen"}</small></h2>
            {fallback ? <p className="satz-fixed">Immer, wenn keine Regel darüber passt. Diese Regel steht fest ganz unten.</p> : <>
              <div id="conditions" className="satz-conditions">
                {draft.conditions.all.map((condition, index) => <ConditionEditor
                  key={(selectedSaved?.id ?? "new") + ":" + eventType + ":" + index}
                  condition={condition} fields={fields} lists={lists} listsLoading={listsQuery.isFetching}
                  listsEmpty={listsQuery.data !== undefined && lists.length === 0}
                  onChange={(next) => {
                    const wasPending = pendingListConditions.current.has(condition);
                    if (wasPending) pendingListConditions.current.delete(condition);
                    const nextListId = conditionObject(next.value).list_id;
                    if ((wasPending && isListCondition(next) && nextListId === 0) ||
                        (!isListCondition(condition) && isListCondition(next) && lists.length === 0 && nextListId === 0)) {
                      pendingListConditions.current.add(next);
                    }
                    updateCondition(index, next);
                  }} onRemove={() => removeCondition(index)} />)}
              </div>
              {draft.conditions.all.length === 0 && <p className="satz-fixed">Bei jedem {eventLabel}, ohne weitere Bedingung.</p>}
              <button type="button" className="satz-link" id="add-condition"
                disabled={draft.conditions.all.length >= (eventType === "alertwerk.sub" ? 13 : 12)}
                onClick={() => addCondition()}>+ Bedingung</button>
            </>}
            {eventType === "alertwerk.sub" && draft.is_legacy_fallback !== true && <div className="satz-gifts" data-gift-rule>
              <label className="satz-check"><input type="checkbox" data-include-gifts checked={draft.include_gifts}
                aria-describedby={draft.include_gifts ? "gift-note" + (giftWarning ? " gift-warning" : "") : undefined}
                onChange={(event) => updateField("include_gifts", event.currentTarget.checked)} />
                <span>Gilt auch für verschenkte Subs</span></label>
              <div className="satz-gift-hints" aria-live="polite">{draft.include_gifts && <>
                <p id="gift-note" className="satz-gift-note" data-gift-note>{"{event} passt sich dem Ereignis an, {months} ist bei verschenkten Subs leer."}</p>
                {giftWarning && <p id="gift-warning" className="satz-gift-note satz-gift-warning" data-gift-warning>{giftWarning}</p>}
              </>}</div>
            </div>}
          </section>
          <section className="satz-section" id="was" tabIndex={-1} aria-labelledby="was-heading">
            <h2 id="was-heading">Was passiert?<small>{draft.choices.length > 1 ? "zufällig nach Anteil" : "jedes Mal dasselbe"}
              {!supportsTopfi && " · Topfi gibt es nur bei Sub, verschenkten Subs und Cheer"}</small></h2>
            {draft.choices.length > 1 && <div className="satz-split" data-choice-split role="group" aria-label="Anteile verteilen"
              onPointerDown={onSplitPointerDown} onPointerMove={onSplitPointerMove} onPointerUp={onSplitPointerUp}
              onPointerCancel={onSplitPointerUp}>
              {draft.choices.map((choice, index) => <span key={index} style={{ width: String(choice.weight_pct) + "%",
                "--satz-color": playbackColor(choicePlayback(choice), index) } as CSSProperties} />)}
              {draft.choices.slice(0, -1).map((_choice, index) => {
                const left = draft.choices.slice(0, index + 1).reduce((sum, item) => sum + item.weight_pct, 0);
                return <span key={index} className="satz-split-handle" data-split-handle={index}
                  style={{ left: String(left) + "%" }} role="slider" tabIndex={0}
                  aria-label={`Grenze zwischen Variante ${String(index + 1)} und ${String(index + 2)}`}
                  aria-valuemin={0} aria-valuemax={100} aria-valuenow={left}
                  onKeyDown={(event) => {
                    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
                    event.preventDefault();
                    const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
                    setChoiceBoundary(index, event.key === "Home" ? 0 : event.key === "End" ? 100 : left + step);
                  }} />;
              })}
            </div>}
            <div className="satz-choices" data-choices>
              {draft.choices.map((choice, choiceIndex) => {
                const playback = choicePlayback(choice);
                const isTopfi = playback.type === "topfi";
                const alertId = playback.type === "alert" ? playback.alert_id : isTopfi ? playback.fallback_alert_id : 0;
                const playbackIndex = choice.actions.findIndex(isPlaybackAction);
                const extraActions = choice.actions.map((action, actionIndex) => ({ action, actionIndex }))
                  .filter(({ action, actionIndex }) => actionIndex !== playbackIndex && !isPlaybackAction(action));
                const hasVariantSideEffects = extraActions.some(({ action }) =>
                  action.type !== "ignore" || action.count_as !== null);
                const playbackTypes = ["alert", ...(supportsTopfi ? ["topfi"] : []), "ignore"];
                return <div className="satz-choice" data-choice-row key={(selectedSaved?.id ?? "new") + ":" + eventType + ":choice:" + choiceIndex}>
                  <span className="satz-choice-swatch" aria-hidden="true"
                    style={{ "--satz-color": playbackColor(playback, choiceIndex) } as CSSProperties} />
                  <label className="satz-weight" data-choice-weight-group>
                    <span className="sr-only">Anteil in Prozent</span>
                    {draft.choices.length === 1 ? <span className="satz-weight-fixed" data-choice-weight-fixed>100 %</span> : <>
                      <input type="number" min="0" max="100" className="mono" aria-label={`Anteil Zeile ${String(choiceIndex + 1)} in Prozent`}
                        data-choice-weight value={choice.weight_pct}
                        onChange={(event) => setChoiceWeight(choiceIndex, Number(event.currentTarget.value))} />
                      <span aria-hidden="true">%</span>
                    </>}
                  </label>
                  <div className="satz-choice-playback action-list" data-choice-actions>
                    <span className="sr-only" data-choice-title>Variante {String(choiceIndex + 1)}</span>
                    <ControlSelect aria-label="Aktion" value={playback.type === "ignore" ? "ignore" : playback.type}
                      onChange={(type) => setChoicePlayback(choiceIndex, type)}>
                      {playbackTypes.map((type) => <option value={type} key={type}>{type === "alert" ? "Alert abspielen"
                        : type === "topfi" ? "Topfi spricht" : "Nichts abspielen"}</option>)}
                    </ControlSelect>
                    <div className="satz-playback-config" data-action-row>
                      {playback.type === "alert" && <ControlSelect aria-label="Alert" data-action-alert value={String(alertId)}
                        onChange={(value) => updateChoice(choiceIndex, { actions: replaceChoicePlayback(choice.actions,
                          { type: "alert", alert_id: Number(value) }) })}>
                        {alertId === 0 ? <option value="0">Alert wählen</option> : !alerts.some((alert) => alert.id === alertId) &&
                          <option value={String(alertId)}>Unbekannter Alert ({String(alertId)})</option>}
                        {alerts.map((alert) => <option value={String(alert.id)} key={alert.id}>{alert.name}</option>)}
                      </ControlSelect>}
                      {isTopfi && <>
                        <ControlSelect aria-label="Ersatz-Alert" data-action-alert value={String(alertId)}
                          onChange={(value) => updateChoice(choiceIndex, { actions: replaceChoicePlayback(choice.actions,
                            { ...playback, fallback_alert_id: Number(value) }) })}>
                          {alertId === 0 ? <option value="0">Alert wählen</option> : !alerts.some((alert) => alert.id === alertId) &&
                            <option value={String(alertId)}>Unbekannter Alert ({String(alertId)})</option>}
                          {alerts.map((alert) => <option value={String(alert.id)} key={alert.id}>Ersatz: {alert.name}</option>)}
                        </ControlSelect>
                        <ControlSelect aria-label="Wenn Topfi belegt" data-topfi-after-busy
                          value={playback.type === "topfi" ? playback.after_busy ?? "fallback" : "fallback"}
                          onChange={(value) => updateChoice(choiceIndex, { actions: replaceChoicePlayback(choice.actions,
                            { ...playback, after_busy: value as "fallback" | "retopfi" }) })}>
                          <option value="fallback">Wenn belegt: Ersatz spielen</option>
                          <option value="retopfi">Wenn belegt: später Topfi</option>
                        </ControlSelect>
                      </>}
                    </div>
                    {(isTopfi || playback.type === "ignore") && <div className="satz-choice-hint" aria-live="polite">
                      {isTopfi ? "Ist Topfi nicht bereit, spielt der Ersatz-Alert."
                        : hasVariantSideEffects
                          ? "In diesem Anteil wird nichts abgespielt. Die Zusatzaktionen dieser Variante" +
                            (draft.always_actions.length > 0 ? " und „Zusätzlich jedes Mal“" : "") + " laufen mit."
                          : draft.always_actions.length > 0 ? "In diesem Anteil läuft nur „Zusätzlich jedes Mal“."
                            : "In diesem Anteil wird nichts abgespielt."}
                    </div>}
                    {extraActions.length > 0 && <details className="satz-variant-actions" data-variant-actions-details>
                      <summary>Zusatzaktionen ({String(extraActions.length)})</summary>
                      <div className="satz-variant-extra-list">
                        {extraActions.map(({ action, actionIndex }) => {
                          const customDelta = action.type === "counter" &&
                            ((typeof action.delta === "number" && action.delta !== 1) ||
                              customCounterDeltaActions.has(action));
                          const changeAction = (next: ActionDraft) => updateAction("choices", actionIndex, next, choiceIndex);
                          const sceneModeKey = `${selectedSaved?.id ?? "new"}:${eventType}:variant:${String(choiceIndex)}:${String(actionIndex)}`;
                          const sceneName = action.type === "obs_scene" ? action.scene : "";
                          return <div className="satz-extra" data-variant-action key={String(actionIndex)}>
                            <SideEffectRow action={action} eventType={eventType} conditions={draft.conditions}
                              counters={counters} targets={targets} sceneNames={sceneNames} variant
                              customCounterDelta={customDelta}
                              customScene={customSceneModes.has(sceneModeKey) || !sceneNames.includes(sceneName)}
                              onChange={changeAction}
                              onTypeChange={(type) => setChoiceSideEffectType(choiceIndex, actionIndex, type)}
                              onCounterDeltaModeChange={(custom) => setCounterDeltaMode(action, custom)}
                              onSceneModeChange={(custom) => setCustomSceneModes((current) => {
                                const next = new Set(current);
                                if (custom) next.add(sceneModeKey);
                                else next.delete(sceneModeKey);
                                return next;
                              })}
                              onRemove={() => {
                                removeChoiceSideEffect(choiceIndex, actionIndex);
                              }} />
                          </div>;
                        })}
                      </div>
                      <SideEffectAddLink variant
                        disabled={choice.actions.filter((action) => !isPlaybackAction(action)).length >= 8}
                        onClick={() => addChoiceSideEffect(choiceIndex)} />
                    </details>}
                    {extraActions.length === 0 && <SideEffectAddLink variant
                      disabled={choice.actions.filter((action) => !isPlaybackAction(action)).length >= 8}
                      onClick={() => addChoiceSideEffect(choiceIndex)} />}
                  </div>
                  {draft.choices.length > 1 ? <button type="button" className="satz-remove"
                    aria-label={`Variante ${String(choiceIndex + 1)} entfernen`}
                    onClick={() => {
                      const remaining = draft.choices.filter((_item, at) => at !== choiceIndex);
                      const shares = distributeShares(remaining.map((item) => item.weight_pct), 100);
                      setCustomCounterDeltaActions((current) => {
                        const next = new Set(current);
                        for (const action of draft.choices[choiceIndex]!.actions) next.delete(action);
                        return next;
                      });
                      updateDraft({ choices: remaining.map((item, index) => ({ ...item, weight_pct: shares[index]! })) });
                    }}>×</button> : <span className="satz-remove-space" />}
                </div>;
              })}
            </div>
            <div className="satz-weight-status" data-weight-status data-empty={String(draft.choices.length === 0)}
              data-valid={String(weightsValid)} aria-live="polite">
              <span data-weight-message>{weightsValid ? "" : "Die Anteile müssen zusammen 100 % ergeben."}</span>
            </div>
            <div className="satz-links">
              <button type="button" className="satz-link" data-add-choice disabled={draft.choices.length >= 8}
                onClick={addChoice}>{supportsTopfi ? "+ Zufällig auch anderer Alert oder Topfi" : "+ Zufällig auch anderer Alert"}</button>
              {draft.choices.length >= 3 && <button type="button" className="satz-link" data-even-weights data-balance-weights
                onClick={equalizeChoices}>Gleichmäßig verteilen</button>}
            </div>
          </section>
          <section className="satz-section" id="extra" tabIndex={-1} aria-labelledby="extra-heading">
            <h2 id="extra-heading">Zusätzlich jedes Mal<small>läuft immer mit, spielt nichts ab</small></h2>
            <div className="satz-extras action-list" data-always-actions>
              {draft.always_actions.map((action, index) => ({ action, index }))
                .filter(({ action }) => !isPlaybackAction(action) && action.type !== "ignore")
                .map(({ action, index }) => {
                const type = action.type;
                const customDelta = action.type === "counter" &&
                  ((typeof action.delta === "number" && action.delta !== 1) ||
                    customCounterDeltaActions.has(action));
                const sceneModeKey = `${selectedSaved?.id ?? "new"}:${eventType}:always:${String(index)}`;
                const sceneName = action.type === "obs_scene" ? action.scene : "";
                const customScene = customSceneModes.has(sceneModeKey) || !sceneNames.includes(sceneName);
                const showExtraMeta = (type === "obs_scene" && (allRulesQuery.isError || sceneNames.length === 0)) ||
                  (type === "webhook" && targets.length === 0) || (type === "counter" && Boolean(counterCreateStatus));
                return <div className="satz-extra" data-action-editor-item key={(selectedSaved?.id ?? "new") + ":extra:" + index}>
                  <SideEffectRow action={action} eventType={eventType} conditions={draft.conditions}
                    counters={counters} targets={targets} sceneNames={sceneNames}
                    customCounterDelta={customDelta} customScene={customScene} onChange={(next) =>
                      updateAction("always_actions", index, next)} onTypeChange={(value) => setExtraType(index, value)}
                    onCounterChange={(value) => {
                      const identity = getActionIdentity(action);
                      counterSelectionVersions.current.set(identity, (counterSelectionVersions.current.get(identity) ?? 0) + 1);
                      if (value === "__new") { setCreatingCounterAt(index); setCounterCreateStatus(""); return; }
                      setCreatingCounterAt(null);
                      updateAction("always_actions", index, { ...action, counter: value });
                    }} allowCounterCreation
                    onCounterDeltaModeChange={(custom) => setCounterDeltaMode(action, custom)}
                    onSceneModeChange={(custom) => setCustomSceneModes((current) => {
                      const next = new Set(current);
                      if (custom) next.add(sceneModeKey);
                      else next.delete(sceneModeKey);
                      return next;
                    })} onRemove={() => removeAlwaysAction(index)} />
                  {type === "counter" && creatingCounterAt === index && <div className="satz-create-counter">
                    <label className="sr-only" htmlFor="new-counter-label">Name des neuen Zählers</label>
                    <input id="new-counter-label" className="satz-control" data-new-counter-label value={newCounterLabel}
                      placeholder="Name des neuen Zählers" aria-label="Name des neuen Zählers"
                      onChange={(event) => setNewCounterLabel(event.currentTarget.value)} />
                    <button type="button" className="satz-small-button" data-create-counter
                      onClick={() => { void createCounter(index); }}>Anlegen</button>
                  </div>}
                  {showExtraMeta && <div className="satz-extra-meta" aria-live="polite">
                    {type === "obs_scene" && (allRulesQuery.isError || sceneNames.length === 0) &&
                      <span>Szenen lassen sich hier über „Andere Szene …“ eintragen.</span>}
                    {type === "webhook" && targets.length === 0 && <span>Wähle ein gespeichertes Discord-Ziel aus.</span>}
                    {type === "counter" && counterCreateStatus && <span data-counter-create-status role="status">{counterCreateStatus}</span>}
                  </div>}
                </div>;
              })}
              {draft.always_actions.map((action, index) => {
                if (action.type !== "ignore") return null;
                if (action.count_as === null) return <div className="satz-preserved-action" data-preserved-action key={`ignore:${String(index)}`}>
                  <strong>Ignorieren</strong><span>Diese gespeicherte Aktion bleibt unter „Immer ausführen“ erhalten.</span>
                  <button type="button" className="satz-remove" aria-label="Ignorieraktion entfernen"
                    onClick={() => removeAlwaysAction(index)}>×</button>
                </div>;
                return <div className="satz-preserved-action" data-counted-ignore key={`counted-ignore:${String(index)}`}>
                  <strong>Ignorieren und Zähler erhöhen</strong>
                  <ControlSelect aria-label="Zähler bei ignoriertem Ereignis" data-count-ignore-counter value={action.count_as ?? ""}
                    onChange={(value) => updateAction("always_actions", index, { ...action, count_as: value || null })}>
                    {!counters.some((counter) => counter.name === action.count_as) &&
                      <option value={String(action.count_as)}>{String(action.count_as)}</option>}
                    {counters.map((counter) => <option value={counter.name} key={counter.name}>{counter.label}</option>)}
                  </ControlSelect>
                  <span>Wird in diesem Ausführungsschritt mitgezählt.</span>
                  <button type="button" className="satz-remove" aria-label="Ignorieraktion entfernen"
                    onClick={() => removeAlwaysAction(index)}>×</button>
                </div>;
              })}
            </div>
            {draft.always_actions.some((action) => action.type === "counter") &&
              <p className="satz-extra-section-meta">Zähler findest du außerdem unter „Zähler“.</p>}
            <SideEffectAddLink onClick={addAlwaysAction} />
          </section>
          <section className="satz-section" id="pause" tabIndex={-1} aria-labelledby="pause-heading">
            <h2 id="pause-heading">Pause danach</h2>
            <div className="satz-pause-row">
              <div className="satz-segmented" role="group" aria-label="Pause danach">
                {[["0", "Keine"], ["60", "1 Min"], ["3600", "1 Std"], ["86400", "1× pro Tag"]].map(([value, label]) =>
                  <button type="button" key={value} data-pause={value} aria-pressed={String(draft.cooldown_s) === value}
                    onClick={() => updateDraft({ cooldown_s: Number(value) })}>{label}</button>)}
              </div>
              <div className="satz-custom-pause">
                <input id="cooldown" className="satz-control satz-number" aria-label="Eigene Pause" type="number" min="1" max="86400"
                  value={cooldownInputValue} placeholder="Eigene Pause"
                  onChange={(event) => updateDraft({ cooldown_s: Number(event.currentTarget.value) * customCooldownUnit })} />
                <ControlSelect aria-label="Pause-Einheit" value={String(customCooldownUnit)}
                  onChange={(value) => {
                    const unit = Number(value);
                    setCustomCooldown({ selection: cooldownSelectionKey, unit });
                    updateDraft({ cooldown_s: Number(cooldownInputValue || 1) * unit });
                  }}>
                  <option value="1">Sek</option><option value="60">Min</option><option value="3600">Std</option><option value="86400">Tage</option>
                </ControlSelect>
              </div>
              {draft.cooldown_s > 0 && <div className="satz-segmented" role="group" aria-label="Pause gilt">
                <button type="button" data-pause-scope="rule" aria-pressed={draft.cooldown_scope === "rule"}
                  onClick={() => updateField("cooldown_scope", "rule")}>für alle</button>
                <button type="button" data-pause-scope="user" aria-pressed={draft.cooldown_scope === "user"}
                  onClick={() => updateField("cooldown_scope", "user")}>pro Zuschauer</button>
              </div>}
            </div>
          </section>
          <section className="satz-section" id="erweitert" tabIndex={-1} aria-labelledby="erweitert-heading" hidden={!advancedOpen}>
            <h2 id="erweitert-heading">Erweitert</h2>
            <div className="satz-advanced-fields" data-advanced-fields>
              <div className="satz-advanced-field">
                <label htmlFor="queue-priority">Wenn mehrere Alerts warten</label>
                <ControlSelect id="queue-priority" value={String(draft.priority)}
                  onChange={(value) => updateField("priority", Number(value) as Rule["priority"])}>
                  <option value="0">Der Reihe nach</option><option value="1">Vor den normalen Alerts</option>
                </ControlSelect>
              </div>
              <div className="satz-advanced-field">
                <label htmlFor="tts-user-text">Nachricht des Zuschauers</label>
                <ControlSelect id="tts-user-text" aria-describedby={usesTopfi ? "tts-user-text-hint" : undefined}
                  value={draft.tts_user_text === null ? "default" : String(draft.tts_user_text)}
                  onChange={(value) => updateField("tts_user_text", value === "default" ? null : value === "true")}>
                  <option value="default">Vorlesen, wenn im Alert an</option><option value="true">Immer vorlesen</option>
                  <option value="false">Nie vorlesen</option>
                </ControlSelect>
                {usesTopfi && <p className="satz-template-hint" id="tts-user-text-hint">Gilt nicht, wenn Topfi spricht.</p>}
              </div>
              <div className="satz-own-text"><TextTemplateEditor eventType={eventType} conditions={draft.conditions}
                label="Eigener Text für diese Regel" hint="Leer = Text aus dem Alert. Gilt für Anzeige und Stimme. KI-Text hat Vorrang."
                value={draft.text_override ?? ""} onChange={(value) => updateField("text_override", value || null)} /></div>
              <p className="satz-tts-note">Ob der Alert spricht, stellst du im Alert-Editor im Reiter „Alert“ ein.</p>
            </div>
          </section>
          <div className="satz-save-row">
            <span className="satz-save-status" data-editor-save-status>{dirty ? "Ungespeicherte Änderungen" : ""}</span>
            <div className="satz-save-actions">
              <button type="button" className="satz-small-button" data-editor-discard disabled={!dirty} onClick={discard}>Verwerfen</button>
              <button type="button" className="satz-small-button" data-editor-test disabled={!testReady || write.isPending}
                onClick={() => { void sendRuleTest(); }}>Test senden</button>
              <button type="button" className="satz-small-button satz-primary" data-editor-save
                disabled={!dirty || !weightsValid || !draftController.valid || write.isPending}
                onClick={() => document.querySelector<HTMLButtonElement>("[data-page-save]")?.click()}>Speichern</button>
            </div>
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
    <label>Variante erzwingen<select data-force-choice value={forceChoiceIsValid ? forceChoice : ""}
      onChange={(event) => { setForceChoice(event.currentTarget.value); ruleCheckGeneration.current += 1; clearPreview(); }}>
      <option value="">Zufällig wählen</option>
      {forceChoices.map((choice, index) => <option key={index} value={index}>
        {"Variante " + String(index + 1) + " (" + String(choice.weight_pct) + " %)"}
      </option>)}
    </select></label>
    {savedIncludesGifts && <fieldset className="test-as" data-test-as-group>
      <legend>Testen als</legend>
      <label className="property-check"><input type="radio" name="rule-test-as" data-test-as="sub" checked={!giftTest}
        onChange={() => { setTestAs("sub"); clearPreview(); }} />Als Sub</label>
      <label className="property-check"><input type="radio" name="rule-test-as" data-test-as="gift" checked={giftTest}
        onChange={() => { setTestAs("gift"); clearPreview(); }} />Als Geschenk</label>
    </fieldset>}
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

  // Eine neue Regel steht ganz im Entwurf, eine schon bekannte auch, wenn ihre Liste noch lädt.
  const ruleSource: PreviewSource = creating || selectedSaved || rulesQuery.data ? "ready" : rulesQuery.isError ? "failed" : "loading";
  const alertSource: PreviewSource = alertsQuery.data ? "ready" : alertsQuery.isError ? "failed" : "loading";
  const rulePreview = <RulePreview channelId={channelId} rule={draft} ruleSource={ruleSource}
    forcedIndex={forceChoiceIsValid ? forcedChoiceIndex : null} alerts={alerts} alertSource={alertSource}
    checkedText={preview?.text ?? null} />;

  return <>
    {form}
    {active && previewMount ? createPortal(rulePreview, previewMount) : null}
    {active && asideMount ? createPortal(ruleAside, asideMount) : null}
  </>;
}

/** The one-line description of a rule in the list. */
function ruleSentence(rule: Rule, alerts: AlertChoice[]): string {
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
  if (rule.is_fallback) return "In allen anderen Fällen: " + (actions.join(" · ") || "Keine Aktionen") + ".";
  if (rule.is_legacy_fallback === true) return "Aus der Umstellung: alle Verlängerungen. " + (actions.join(" · ") || "Keine Aktionen") + ".";
  return "Wenn " + (conditions.length ? conditions.join(" und ") : "ohne zusätzliche Bedingungen") + ": " +
    (actions.join(" · ") || "Keine Aktionen") + ".";
}

function RuleRow({ rule, selected, rules, busy, alerts, personal, includesGifts, warning, onSelect, onEdit, onToggle, onDelete, onMove }: {
  rule: Rule;
  selected: boolean;
  rules: Rule[];
  busy: boolean;
  alerts: AlertChoice[];
  personal: boolean;
  includesGifts: boolean;
  warning: string | null;
  onSelect: () => void;
  onEdit: () => void;
  onToggle: () => void;
  onDelete: () => void;
  onMove: (offset: -1 | 1) => void;
}) {
  const isLegacyFallback = rule.is_legacy_fallback === true;
  const isPinned = rule.is_fallback || isLegacyFallback;
  const movable = rules.filter((item) => !item.is_fallback && !item.is_legacy_fallback);
  const index = movable.findIndex((item) => item.id === rule.id);
  const describedBy = [personal ? "rule-personal-" + String(rule.id) : "", includesGifts ? "rule-gifts-" + String(rule.id) : "",
    warning ? "rule-hint-" + String(rule.id) : ""].filter(Boolean).join(" ");
  const topfi = [...(rule.always_actions ?? []), ...(rule.choices ?? []).flatMap((choice) => choice.actions)]
    .some((action) => action.type === "topfi");

  const info = (
    <button type="button" className="rule-info rule-edit" aria-label={"Regel bearbeiten: " + rule.name} onClick={onSelect}
      aria-describedby={describedBy || undefined}>
      <span className="rule-title">
        <strong>{rule.is_fallback ? "Sonst" : isLegacyFallback ? "Alle Verlängerungen" : rule.name}</strong>
        {personal && <span className="chip" id={"rule-personal-" + String(rule.id)} data-chip="personal">Persönlich</span>}
        {includesGifts && <span className="chip" id={"rule-gifts-" + String(rule.id)} data-chip="gifts">auch Geschenke</span>}
      </span>
      <span className="rule-sentence">{ruleSentence(rule, alerts)}</span>
      {warning && <span className="rule-hint" id={"rule-hint-" + String(rule.id)} data-rule-warning>{warning}</span>}
    </button>
  );
  const tags = (
    <div className="rule-tags">
      {rule.is_fallback ? <span className="chip fallback-lock">fest</span> : <>
        {isLegacyFallback && <span className="chip">Umstellung</span>}
        {rule.priority === 1 && <span className="chip">Vorrang</span>}
        {rule.cooldown_s > 0 && <span className="chip">Cooldown {rule.cooldown_s} s</span>}
        {topfi && <span className="chip">Topfi</span>}
        <button type="button" className="rule-edit" onClick={onEdit}>Bearbeiten</button>
        {!isLegacyFallback && <>
          <button type="button" className="rule-edit" aria-label="Nach oben verschieben" disabled={index === 0 || busy}
            onClick={() => onMove(-1)}>↑</button>
          <button type="button" className="rule-edit" aria-label="Nach unten verschieben"
            disabled={index === movable.length - 1 || busy} onClick={() => onMove(1)}>↓</button>
        </>}
        <button type="button" className="rule-edit" aria-label="Regel löschen" disabled={busy} onClick={onDelete}>Löschen</button>
      </>}
    </div>
  );

  return <article className={"rule-row" + (selected ? " is-selected" : "") +
    (rule.is_fallback ? " fallback-row" : isLegacyFallback ? " legacy-fallback-row" : "")} data-rule-id={rule.id}>
    <button type="button" className="rule-edit" aria-label="Verschieben" disabled={isPinned || busy}
      onKeyDown={(event) => {
        if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
        onMove(event.key === "ArrowUp" ? -1 : 1);
        event.preventDefault();
      }}>{isPinned ? "" : "⠿"}</button>
    {!rule.is_fallback && <button type="button" className="rule-toggle" role="switch"
      aria-checked={Boolean(rule.enabled)} aria-label={"Regel " + rule.name + (rule.enabled ? " deaktivieren" : " aktivieren")} disabled={busy}
      onClick={onToggle} />}
    {rule.is_fallback ? <>{info}{tags}</> : <div className="rule-body">{info}{tags}</div>}
  </article>;
}

type ControlSelectProps = Omit<SelectHTMLAttributes<HTMLSelectElement>, "onChange"> & {
  onChange: (value: string) => void;
};

function ControlSelect({ children, onChange, ...props }: ControlSelectProps) {
  return <span className="satz-select">
    <select {...props} onChange={(event) => onChange(event.currentTarget.value)}>{children}</select>
    <span className="satz-chevron" aria-hidden="true" />
  </span>;
}

function SideEffectAddLink({ variant = false, disabled = false, onClick }: {
  variant?: boolean; disabled?: boolean; onClick: () => void;
}) {
  return <div className="satz-extra-add" data-add-action-link>
    <button type="button" className="satz-link" data-add-always={variant ? undefined : ""}
      data-add-variant-action={variant ? "" : undefined} disabled={disabled} onClick={onClick}>+ Zusatzaktion</button>
  </div>;
}

function SideEffectRow({ action, eventType, conditions, counters, targets, sceneNames, variant = false,
  customCounterDelta = false, customScene = false, allowCounterCreation = false, onChange, onTypeChange,
  onCounterChange, onCounterDeltaModeChange, onSceneModeChange, onRemove }: {
  action: RuleAction; eventType: RuleEventType; conditions: Rule["conditions"];
  counters: CounterItem[]; targets: WebhookTarget[]; sceneNames: string[]; variant?: boolean;
  customCounterDelta?: boolean; customScene?: boolean; allowCounterCreation?: boolean;
  onChange: (action: ActionDraft) => void; onTypeChange: (type: string) => void;
  onCounterChange?: (counter: string) => void; onCounterDeltaModeChange?: (custom: boolean) => void;
  onSceneModeChange?: (custom: boolean) => void; onRemove: () => void;
}) {
  const isCustomDelta = action.type === "counter" &&
    ((typeof action.delta === "number" && action.delta !== 1) || customCounterDelta);
  const sceneName = action.type === "obs_scene" ? action.scene : "";
  return <div className="satz-extra-row" data-action-row>
    <ControlSelect aria-label="Zusatzaktion" data-extra-kind data-variant-kind={variant ? "" : undefined}
      value={action.type} onChange={onTypeChange}>
      <option value="counter">Zähler erhöhen</option>
      <option value="chat_reply">Im Chat antworten</option>
      <option value="obs_scene">OBS-Szene wechseln</option>
      <option value="webhook">An Discord senden</option>
      {variant && <option value="ignore">Ignorieren</option>}
    </ControlSelect>
    {action.type === "counter" && <>
      <ControlSelect aria-label="Zähler" data-action-counter data-variant-counter={variant ? "" : undefined}
        value={String(action.counter ?? "")} onChange={(value) => onCounterChange
          ? onCounterChange(value) : onChange({ ...action, counter: value })}>
        {!action.counter && <option value="">Zähler wählen</option>}
        {action.counter && !counters.some((counter) => counter.name === action.counter) &&
          <option value={String(action.counter)}>{String(action.counter)}</option>}
        {counters.map((counter) => <option value={counter.name} key={counter.name}>{counter.label}</option>)}
        {allowCounterCreation && <option value="__new">+ Neuen Zähler anlegen …</option>}
      </ControlSelect>
      <div className="satz-extra-delta">
        <ControlSelect aria-label="Erhöhen um" data-action-delta data-variant-delta={variant ? "" : undefined}
          value={action.delta === "{amount}" ? "amount" : isCustomDelta ? "custom" : "1"}
          onChange={(value) => {
            onCounterDeltaModeChange?.(value === "custom");
            onChange({ ...action, delta: value === "amount" ? "{amount}" : value === "custom"
              ? typeof action.delta === "number" && action.delta !== 1 ? action.delta : 2 : 1 });
          }}>
          <option value="1">um 1</option>
          {(COUNTER_AMOUNT_TYPES.includes(eventType as EventType) || action.delta === "{amount}") &&
            <option value="amount">um die Menge des Events</option>}
          <option value="custom">Eigener Wert</option>
        </ControlSelect>
        {isCustomDelta && typeof action.delta === "number" && <input className="satz-control satz-number"
          aria-label="Eigene Zähleränderung" data-action-delta-custom data-variant-delta-custom={variant ? "" : undefined}
          type="number" step="1" value={action.delta}
          onChange={(event) => {
            onCounterDeltaModeChange?.(true);
            onChange({ ...action, delta: Number(event.currentTarget.value) });
          }} />}
      </div>
    </>}
    {action.type === "chat_reply" && <TextTemplateEditor eventType={eventType} conditions={conditions} ariaLabel="Chat-Antwort"
      value={String(action.mode === "claude" ? action.prompt ?? "" : action.text ?? "")} dataActionText
      dataAttribute={variant ? "data-variant-chat-reply" : undefined}
      onChange={(value) => onChange({ ...action, [action.mode === "claude" ? "prompt" : "text"]: value })} />}
    {action.type === "obs_scene" && <>
      <ControlSelect aria-label="OBS-Szene" data-action-scene data-variant-scene={variant ? "" : undefined}
        value={customScene ? "__other" : sceneName} onChange={(value) => {
          if (value === "__other") { onSceneModeChange?.(true); return; }
          onSceneModeChange?.(false);
          onChange({ ...action, scene: value });
        }}>
        {sceneNames.map((scene) => <option value={scene} key={scene}>{scene}</option>)}
        <option value="__other">Andere Szene …</option>
      </ControlSelect>
      {customScene && <input className="satz-control" aria-label="Andere OBS-Szene" data-action-scene-other
        data-variant-scene-other={variant ? "" : undefined} value={sceneName} placeholder="Szenenname"
        onChange={(event) => onChange({ ...action, scene: event.currentTarget.value })} />}
    </>}
    {action.type === "webhook" && <>
      <ControlSelect aria-label="Discord-Ziel" data-action-target data-variant-target={variant ? "" : undefined}
        value={String(action.target_id ?? "")} onChange={(value) => onChange({ ...action, target_id: value })}>
        {!action.target_id && <option value="">Kein gespeichertes Ziel vorhanden</option>}
        {action.target_id && !targets.some((target) => target.target_id === action.target_id) &&
          <option value={String(action.target_id)}>{String(action.target_id)}</option>}
        {targets.map((target) => <option value={target.target_id} key={target.target_id}>{target.name}</option>)}
      </ControlSelect>
      <TextTemplateEditor eventType={eventType} conditions={conditions} ariaLabel="Discord-Nachricht"
        value={String(action.template ?? "")} dataActionText
        dataAttribute={variant ? "data-variant-webhook-template" : undefined}
        onChange={(value) => onChange({ ...action, template: value })} />
    </>}
    {action.type === "ignore" && (action.count_as === null ?
      <span>Diese zusätzliche Ignorieren-Aktion bleibt erhalten.</span> : <ControlSelect
        aria-label="Zähler bei ignoriertem Ereignis" value={action.count_as}
        onChange={(value) => onChange({ ...action, count_as: value || null })}>
        {!counters.some((counter) => counter.name === action.count_as) &&
          <option value={action.count_as}>{action.count_as}</option>}
        {counters.map((counter) => <option value={counter.name} key={counter.name}>{counter.label}</option>)}
      </ControlSelect>)}
    <button type="button" className="satz-remove" aria-label="Zusatzaktion entfernen" onClick={onRemove}>×</button>
  </div>;
}

function ConditionEditor({ condition, fields, lists, listsLoading, listsEmpty, onChange, onRemove }: {
  condition: RuleCondition; fields: FieldDescriptor[]; lists: RuleListItem[]; listsLoading: boolean; listsEmpty: boolean;
  onChange: (condition: RuleCondition) => void; onRemove: () => void;
}) {
  const descriptor = fields.find((field) => field.field === condition.field);
  const operators = descriptor?.operators ?? [condition.op];
  const value = conditionObject(condition.value);
  const isCombo = condition.field === "ctx.combo";
  const isLocalTime = condition.field === "ctx.local_time";
  const isList = condition.op === "in_list" || condition.op === "not_in_list";
  const isEnum = descriptor?.type === "enum";
  const isBool = descriptor?.type === "bool";
  const isBetween = condition.op === "between";
  const isMembership = condition.op === "in" || condition.op === "nin";
  const savedListId = isRecordValue(condition.value) && Object.hasOwn(condition.value, "list_id")
    ? condition.value.list_id : undefined;
  const selectedListId = savedListId === undefined ? "" : String(savedListId);
  const unresolvedList = savedListId !== undefined && !lists.some((list) => String(list.id) === selectedListId);

  function updateField(fieldName: string): void {
    const next = fields.find((field) => field.field === fieldName);
    const op = next?.operators[0] ?? "eq";
    onChange({ field: fieldName, op, value: defaultConditionValue(fieldName, next) });
  }

  function updateOperator(operator: ConditionOperator): void {
    let nextValue = condition.value;
    if (operator === "in_list" || operator === "not_in_list") {
      nextValue = isListCondition(condition) ? condition.value : { list_id: lists[0]?.id ?? 0 };
    } else if (operator === "between") {
      if (Array.isArray(condition.value) && condition.value.length === 2) {
        nextValue = rangeFromValues(condition.value, descriptor);
      } else if (Array.isArray(condition.value)) {
        nextValue = rangeFromValues(condition.value, descriptor);
      } else if (typeof condition.value === "string" &&
          (isMembership || condition.value.includes(",") || condition.value.trim().startsWith("["))) {
        const parsed = parseConditionValue({ ...condition, op: "between" }, condition.value, descriptor);
        nextValue = rangeFromValues(Array.isArray(parsed) ? parsed : [parsed], descriptor);
      } else {
        const bound = normalizeRangeBound(condition.value, descriptor);
        nextValue = [bound, bound];
      }
    } else if (operator === "in" || operator === "nin") {
      nextValue = isMembership && typeof condition.value === "string" ? condition.value
        : Array.isArray(condition.value) ? condition.value : [condition.value];
    } else if (Array.isArray(condition.value)) {
      nextValue = condition.value[0] ?? defaultConditionValue(condition.field, descriptor);
    }
    onChange({ ...condition, op: operator, value: nextValue });
  }

  function updateScalar(raw: string): void {
    let nextValue: unknown;
    if (isBool) nextValue = raw === "true";
    else if (isMembership) nextValue = raw;
    else if (isEnum) nextValue = raw;
    else nextValue = parseConditionValue(condition, raw, descriptor);
    onChange({ ...condition, value: nextValue });
  }

  function updateRange(index: number, raw: string): void {
    const current = Array.isArray(condition.value) ? [...condition.value] : ["", ""];
    current[index] = descriptor?.type === "int" ? Number(raw) : raw;
    onChange({ ...condition, value: current });
  }

  function updateTimeRange(index: number, raw: string): void {
    const current = Array.isArray(condition.value) ? [...condition.value] : ["", ""];
    current[index] = raw ? new Date(raw).toISOString() : "";
    onChange({ ...condition, value: current });
  }

  function updateLocalTime(key: "from" | "to", raw: string): void {
    onChange({ ...condition, value: { ...value, [key]: raw } });
  }

  function updateCombo(key: "n" | "minutes" | "scope", raw: string): void {
    onChange({ ...condition, value: { ...value, [key]: key === "scope" ? raw : Number(raw) } });
  }

  const options = ["Häufig", "Alle Felder", "Kontext"] as const;
  const timeDays = Array.isArray(value.days) ? value.days.filter((day): day is number => typeof day === "number") : [1, 2, 3, 4, 5, 6, 7];
  const range = Array.isArray(condition.value) ? condition.value : ["", ""];

  let valueControl: ReactNode;
  if (isCombo) valueControl = <div className="satz-structured satz-combo">
    <label>Anzahl<input className="satz-control satz-number" aria-label="Anzahl" type="number" min="1" max="5000"
      value={String(value.n ?? 2)} onChange={(event) => updateCombo("n", event.currentTarget.value)} /></label>
    <label>Minuten<input className="satz-control satz-number" aria-label="Minuten" type="number" min="1" max="1440"
      value={String(value.minutes ?? 5)} onChange={(event) => updateCombo("minutes", event.currentTarget.value)} /></label>
    <label>Bereich<ControlSelect aria-label="Bereich" value={String(value.scope ?? "any")}
      onChange={(next) => updateCombo("scope", next)}>
      <option value="any">alle</option><option value="same_user">pro Zuschauer</option>
    </ControlSelect></label>
  </div>;
  else if (isLocalTime) valueControl = <div className="satz-time-window">
    <div className="satz-time-range">
      <label>Von<input className="satz-control" type="time" aria-label="Von" value={String(value.from ?? "20:00")}
        onChange={(event) => updateLocalTime("from", event.currentTarget.value)} /></label>
      <span>bis</span>
      <label>Bis<input className="satz-control" type="time" aria-label="Bis" value={String(value.to ?? "23:00")}
        onChange={(event) => updateLocalTime("to", event.currentTarget.value)} /></label>
    </div>
    <div className="satz-days" role="group" aria-label="Wochentage">
      {["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"].map((day, index) => {
        const number = index + 1;
        return <button type="button" data-time-day key={day} aria-pressed={timeDays.includes(number)}
          onClick={() => onChange({ ...condition, value: { ...value, days: timeDays.includes(number)
            ? timeDays.filter((item) => item !== number) : [...timeDays, number].sort((a, b) => a - b) } })}>{day}</button>;
      })}
    </div>
  </div>;
  else if (isList) valueControl = <ControlSelect aria-label="Liste" value={selectedListId} data-condition-value
    onChange={(next) => onChange({ ...condition, value: { list_id: Number(next) } })}>
    {unresolvedList && <option value={selectedListId}>{listsLoading ? "wird geladen" :
      "Liste nicht gefunden (" + selectedListId + ")"}</option>}
    {lists.length === 0 && !unresolvedList && <option value="">{listsLoading ? "wird geladen" : "Keine Listen vorhanden"}</option>}
    {lists.map((list) => <option value={String(list.id)} key={list.id}>{list.name}</option>)}
  </ControlSelect>;
  else if (isEnum && isMembership) valueControl = <input className="satz-control" aria-label="Wert" type="text"
    value={displayConditionValue(condition.value)} placeholder={conditionPlaceholder(condition, descriptor)}
    data-condition-value onChange={(event) => updateScalar(event.currentTarget.value)} />;
  else if (isEnum || isBool) valueControl = <ControlSelect aria-label="Wert" value={displayConditionValue(
    Array.isArray(condition.value) ? condition.value[0] : condition.value)} data-condition-value onChange={updateScalar}>
    {isBool ? <><option value="true">Ja</option><option value="false">Nein</option></> :
      (descriptor?.enumValues ?? []).map((item) => <option key={item} value={item}>{enumValueLabels[item] ?? item}</option>)}
  </ControlSelect>;
  else if (descriptor?.type === "time" && isBetween) valueControl = <div className="satz-time-range">
    <label>Von<input className="satz-control" type="datetime-local" aria-label="Von" value={isoToLocalDateTime(range[0])}
      onChange={(event) => updateTimeRange(0, event.currentTarget.value)} /></label>
    <span>bis</span>
    <label>Bis<input className="satz-control" type="datetime-local" aria-label="Bis" value={isoToLocalDateTime(range[1])}
      onChange={(event) => updateTimeRange(1, event.currentTarget.value)} /></label>
  </div>;
  else if (descriptor?.type === "int" && isBetween) valueControl = <div className="satz-time-range">
    <label>Mindestens<input className="satz-control satz-number" type="number" aria-label="Von"
      value={String(range[0] ?? "")} onChange={(event) => updateRange(0, event.currentTarget.value)} /></label>
    <span>bis</span>
    <label>Höchstens<input className="satz-control satz-number" type="number" aria-label="Bis"
      value={String(range[1] ?? "")} onChange={(event) => updateRange(1, event.currentTarget.value)} /></label>
  </div>;
  else if (descriptor?.type === "time") valueControl = <input className="satz-control" type="datetime-local" aria-label="Wert"
    value={isoToLocalDateTime(condition.value)} onChange={(event) => updateScalar(event.currentTarget.value
      ? new Date(event.currentTarget.value).toISOString() : "")} />;
  else valueControl = <div className="satz-number-value">
    <input className="satz-control" aria-label="Wert" type={descriptor?.type === "int" && !isMembership ? "number" : "text"}
      step={descriptor?.type === "int" ? "1" : undefined} value={displayConditionValue(condition.value)}
      placeholder={conditionPlaceholder(condition, descriptor)} onChange={(event) => updateScalar(event.currentTarget.value)} />
    {descriptor?.type === "int" && <span className="satz-unit">{conditionUnit(descriptor)}</span>}
  </div>;

  return <div className="condition satz-condition-row" data-dirty="true">
    <ControlSelect aria-label="Feld" value={condition.field} onChange={updateField}>
      {!descriptor && <option value={condition.field}>Bedingung</option>}
      {options.map((group) => {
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
    </ControlSelect>
    <ControlSelect aria-label="Operator" value={condition.op} onChange={(next) => updateOperator(next as ConditionOperator)}>
      {operators.map((operator) => <option key={operator} value={operator}>{operatorLabels[operator] ?? "ist"}</option>)}
    </ControlSelect>
    <div className="satz-condition-value">{valueControl}
      {isList && listsEmpty && <div className="satz-condition-hint">Lege zuerst eine Liste unter „Listen“ an.</div>}
    </div>
    <button type="button" className="satz-remove" aria-label="Bedingung entfernen" onClick={onRemove}>×</button>
  </div>;
}

function TextTemplateEditor({ eventType, conditions, ariaLabel, label, hint, value, onChange, dataActionText = false, disabled = false,
  dataAttribute }: {
  eventType: RuleEventType; conditions: Rule["conditions"]; value: string; onChange: (value: string) => void;
  /** Ohne sichtbare Beschriftung dient `ariaLabel` als Name und Platzhalter des Felds. */
  ariaLabel?: string; label?: string; hint?: string;
  dataActionText?: boolean; disabled?: boolean; dataAttribute?: "data-variant-chat-reply" | "data-variant-webhook-template";
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const id = useId();
  const hintId = id + "-hint";
  function insertPlaceholder(placeholder: string): void {
    const input = inputRef.current;
    const start = input?.selectionStart ?? value.length;
    const end = input?.selectionEnd ?? start;
    const before = value.slice(0, start);
    const after = value.slice(end);
    const prefix = before && !/\s$/.test(before) ? " " : "";
    const suffix = after && !/^\s/.test(after) ? " " : "";
    const insertion = prefix + placeholder + suffix;
    const next = before + insertion + after;
    onChange(next);
    requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.setSelectionRange(start + insertion.length, start + insertion.length);
    });
  }
  const previewEventType: EventType = eventType === "alertwerk.sub"
    ? concreteSubType({ conditions }) : eventType;
  const placeholders = eventPlaceholderNames(previewEventType);
  const previewValues = samplePlaceholders(previewEventType);
  const preview = renderActionTemplate(value, previewValues);
  return <div className="satz-template-field">
    {label && <label htmlFor={id}>{label}</label>}
    <input ref={inputRef} id={id} className="satz-control" aria-label={ariaLabel}
      aria-describedby={hint ? hintId : undefined} data-action-text={dataActionText ? "" : undefined}
      {...(dataAttribute ? { [dataAttribute]: "" } : {})} disabled={disabled}
      value={value} placeholder={ariaLabel} onChange={(event) => onChange(event.currentTarget.value)} />
    {hint && <p className="satz-template-hint" id={hintId}>{hint}</p>}
    <div className="satz-placeholder-chips" aria-label="Platzhalter">
      {placeholders.map((name) => <button type="button" key={name}
        data-placeholder={name} disabled={disabled} onClick={() => insertPlaceholder("{" + name + "}")}>{"{" + name + "}"}</button>)}
    </div>
    <div className="satz-text-preview" aria-live="polite"><span className="satz-preview-label">Vorschau:</span>{" "}
      <span data-text-preview>{preview || "—"}</span>
    </div>
  </div>;
}

/**
 * Beispielwerte für die Textvorschau, aus einem geparsten Beispielereignis: So füllt sich genau, was live
 * gefüllt wird. Nur der Chat trägt eine Befehlsnachricht, bei den anderen bleiben `{command}` und `{args}` leer
 * wie bei einer Nachricht ohne `!`. Die Raid-Kategorie fehlt, denn sie füllen nur Alerts.
 */
function samplePlaceholders(type: EventType): Record<string, string | number | null> {
  const event: Record<string, unknown> = { ...fixtureFor(type, { message: type === "channel.chat.message" ? "!hallo an alle" : "Danke" }) };
  switch (type) {
    case "channel.raid": event.viewers = 42; break;
    case "channel.subscribe": event.alertwerk_sub = { v: 1, previous_tier: "1000", kind: "tier", duration_months: 6 }; break;
    case "channel.subscription.gift": event.total = 12; event.cumulative_total = 24; break;
    case "channel.channel_points_custom_reward_redemption.add":
      event.reward = { id: "reward", title: "Belohnung", prompt: "", cost: 50 }; break;
    case "channel.hype_train.begin": case "channel.hype_train.progress": case "channel.hype_train.end":
      event.level = 1; event.goal = 10; event.progress = 5; break;
    default: break;
  }
  const parsed = parseEvent(type, EXPECTED_VERSIONS[type], event);
  if (!parsed.ok) return {};
  const values = { ...parsed.event.placeholders };
  if (values.name) values.name = "Mara";
  return values;
}

async function performRuleWrite(api: string, variables: MutationVariables): Promise<MutationResult> {
  const listPath = api + "/rules?event_type=" + encodeURIComponent(variables.eventType);
  if (variables.kind === "save") {
    const draft = variables.draft;
    const saved = await request<Rule>(draft.id > 0 ? api + "/rules/" + draft.id : api + "/rules", {
      method: draft.id > 0 ? "PUT" : "POST",
      body: rulePayload(draft, variables.original)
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
    is_fallback: false, include_gifts: false, always_actions: [],
    choices: [{ weight_pct: 100, actions: [{ type: "alert", alert_id: alertId }] }],
    needs_remote: false, tts_user_text: null, updated_at: 0, revision: 0
  };
}

function rulePayload(rule: Rule, original?: Rule): Record<string, unknown> {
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
  const preserveOriginalChoices = original && !original.always_actions.some(isPlaybackAction) &&
    JSON.stringify(rule.choices) === JSON.stringify(normalizeRuleForSentenceEditor(original).choices) &&
    (rule.always_actions.length > 0 || original.choices.some((choice) => choice.actions.length > 0));
  return {
    event_type: rule.event_type, name: rule.name.trim(), enabled: rule.enabled, priority: rule.priority,
    conditions, text_override: rule.text_override, cooldown_s: rule.cooldown_s,
    cooldown_scope: rule.cooldown_scope, tts_user_text: rule.tts_user_text,
    ...(rule.event_type === "alertwerk.sub" ? { include_gifts: rule.include_gifts } : {}),
    always_actions: rule.always_actions,
    choices: preserveOriginalChoices ? original.choices : rule.choices,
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
  const fixtureType = rule.event_type === "alertwerk.sub"
    ? concreteSubType({ conditions: rule.conditions ?? { v: 1, all: [] } }) : null;
  const fixtureKind = fixtureType === "channel.subscription.message" ? "renewal" : "new";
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

const COUNTER_AMOUNT_TYPES: EventType[] = ["channel.cheer", "channel.bits.use", "channel.subscription.gift", "channel.raid"];

function distributeShares(shares: number[], target: number): number[] {
  if (shares.length === 0) return [];
  const total = shares.reduce((sum, share) => sum + Math.max(0, share), 0);
  const exact = total > 0 ? shares.map((share) => Math.max(0, share) / total * target)
    : shares.map(() => target / shares.length);
  const result = exact.map(Math.floor);
  let remainder = target - result.reduce((sum, share) => sum + share, 0);
  const order = exact.map((share, index) => ({ index, fraction: share - Math.floor(share) }))
    .sort((left, right) => right.fraction - left.fraction || left.index - right.index);
  for (const item of order) {
    if (remainder <= 0) break;
    result[item.index]! += 1;
    remainder -= 1;
  }
  return result;
}

function normalizeRuleForSentenceEditor(rule: Rule): Rule {
  const migrated = moveAlwaysPlaybackIntoChoices(rule);
  if (migrated.choices.length > 0) return migrated;
  return { ...migrated, choices: [{ weight_pct: 100, actions: [{ type: "ignore", count_as: null }] }] };
}

function moveAlwaysPlaybackIntoChoices(rule: Rule): Rule {
  const playback = rule.always_actions.find(isPlaybackAction);
  const always_actions = playback
    ? rule.always_actions.filter((action) => !isPlaybackAction(action))
    : rule.always_actions;
  const choices: Rule["choices"] = playback
    ? rule.choices.length === 0
      ? [{ weight_pct: 100, actions: [playback] }]
      : rule.choices.map((choice) => choice.actions.some(isPlaybackAction)
        ? choice : { ...choice, actions: [...choice.actions, playback] })
    : rule.choices;
  return always_actions === rule.always_actions && choices === rule.choices
    ? rule : { ...rule, always_actions, choices };
}

function customCooldownValue(seconds: number): { value: string; unit: number } {
  if (seconds === 0 || [60, 3_600, 86_400].includes(seconds)) return { value: "", unit: 60 };
  for (const unit of [86_400, 3_600, 60, 1]) {
    if (seconds % unit === 0) return { value: String(seconds / unit), unit };
  }
  return { value: String(seconds), unit: 1 };
}

function cooldownValueInUnit(seconds: number, unit: number): string {
  return seconds === 0 ? "" : String(seconds / unit);
}

function isListCondition(condition: RuleCondition): boolean {
  return condition.op === "in_list" || condition.op === "not_in_list";
}

function normalizeRangeBound(value: unknown, descriptor?: FieldDescriptor): unknown {
  const scalar = Array.isArray(value) ? value[0] : value;
  if (descriptor?.type === "int" && typeof scalar === "string" && scalar.trim() !== "") {
    const number = Number(scalar);
    return Number.isFinite(number) ? number : scalar;
  }
  return scalar ?? 0;
}

function rangeFromValues(values: unknown[], descriptor?: FieldDescriptor): unknown[] {
  const normalized = values.map((value) => normalizeRangeBound(value, descriptor));
  if (normalized.length === 0) return normalized;
  if (normalized.length === 1) return [normalized[0], normalized[0]];
  const comparable = normalized.map((value) => {
    if (descriptor?.type === "int" && typeof value === "number" && Number.isFinite(value)) return value;
    if (descriptor?.type === "time" && typeof value === "string") return Date.parse(value);
    return Number.NaN;
  });
  if (comparable.some((value) => !Number.isFinite(value))) return normalized;
  const first = comparable.reduce((minimum, value, index) => value < comparable[minimum]! ? index : minimum, 0);
  const last = comparable.reduce((maximum, value, index) => value > comparable[maximum]! ? index : maximum, 0);
  return [normalized[first], normalized[last]];
}

function formatCooldown(seconds: number): string {
  if (seconds === 0) return "ohne Pause";
  if (seconds === 86_400) return "höchstens 1× pro Tag";
  if (seconds % 86_400 === 0) return String(seconds / 86_400) + " Tage Pause";
  if (seconds % 3_600 === 0) return String(seconds / 3_600) + " Std Pause";
  if (seconds % 60 === 0) return String(seconds / 60) + " Min Pause";
  return String(seconds) + " Sek Pause";
}

function playbackColor(action: RuleAction, index: number): string {
  if (action.type === "topfi") return "var(--color-ev-points)";
  if (action.type === "ignore") return "var(--color-line)";
  return ["var(--color-signal)", "var(--color-share-2)", "var(--color-share-3)", "var(--color-share-4)"][index % 4]!;
}

function conditionSummary(condition: RuleCondition, fields: FieldDescriptor[], lists: RuleListItem[]): string {
  const descriptor = fields.find((field) => field.field === condition.field);
  const op = operatorLabels[condition.op] ?? "ist";
  if (condition.field === "ctx.local_time") {
    const value = conditionObject(condition.value);
    return "Uhrzeit " + String(value.from ?? "20:00") + " bis " + String(value.to ?? "23:00");
  }
  if (condition.field === "ctx.combo") {
    const value = conditionObject(condition.value);
    return "Ereigniskombination " + String(value.n ?? 2) + "× in " + String(value.minutes ?? 5) + " Min";
  }
  if (condition.op === "in_list" || condition.op === "not_in_list") {
    const listId = isRecordValue(condition.value) ? condition.value.list_id : null;
    return (descriptor?.label ?? "Nutzer") + " " + op + " „" + (lists.find((list) => list.id === listId)?.name ?? "Liste") + "“";
  }
  const current = Array.isArray(condition.value) ? condition.value.join(" bis ") : displayConditionValue(condition.value);
  const label = descriptor?.type === "enum" ? enumValueLabels[current] ?? current
    : descriptor?.type === "int" ? current + " " + conditionUnit(descriptor) : current;
  return (descriptor?.label ?? "Bedingung") + " " + op + " " + label;
}

function conditionUnit(descriptor: FieldDescriptor): string {
  const field = descriptor.field.toLowerCase();
  if (field.includes("month")) return "Monate";
  if (field.includes("day") || field.includes("age")) return "Tage";
  if (field.includes("minute")) return "Minuten";
  if (field.includes("second")) return "Sekunden";
  if (field.includes("bit")) return "Bits";
  if (field.includes("viewer") || field.includes("contribution")) return "Zuschauer";
  if (field.includes("cost") || field.includes("point")) return "Punkte";
  if (field.includes("level")) return "Level";
  return "Events";
}

function conditionObject(value: unknown): Record<string, unknown> {
  if (isRecordValue(value)) return value;
  if (typeof value === "string") {
    try {
      const parsed: unknown = JSON.parse(value);
      return isRecordValue(parsed) ? parsed : {};
    } catch { return {}; }
  }
  return {};
}

function isRecordValue(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function defaultConditionValue(field: string, descriptor: FieldDescriptor | undefined): unknown {
  if (field === "ctx.combo") return { n: 2, minutes: 5, scope: "any" };
  if (field === "ctx.local_time") return { from: "20:00", to: "23:00", days: [1, 2, 3, 4, 5, 6, 7] };
  if (descriptor?.type === "bool") return false;
  if (descriptor?.type === "int") return 0;
  if (descriptor?.type === "enum") return descriptor.enumValues?.[0] ?? "";
  if (descriptor?.type === "id") return "";
  return "";
}

function isoToLocalDateTime(value: unknown): string {
  if (typeof value !== "string" || value === "") return "";
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "";
  const pad = (part: number): string => String(part).padStart(2, "0");
  return String(date.getFullYear()) + "-" + pad(date.getMonth() + 1) + "-" + pad(date.getDate()) +
    "T" + pad(date.getHours()) + ":" + pad(date.getMinutes());
}

// Der Fehler-Toast kommt schon aus useWrite.onError; hier bleibt nichts zu tun.
function ignoreRejectedWrite(): void { /* bereits gemeldet */ }

function jumpToEditorSection(target: "when" | "what" | "extra" | "pause"): void {
  const id = target === "when" ? "wann" : target === "what" ? "was" : target;
  const section = document.getElementById(id);
  section?.scrollIntoView?.({ behavior: window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth",
    block: "start" });
  section?.focus();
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

function conditionPlaceholder(condition: RuleCondition, descriptor?: FieldDescriptor): string {
  if (condition.field === "ctx.local_time") return "Zeitfenster und Wochentage";
  if (condition.field === "ctx.combo") return "Ereignisanzahl, Minuten und Bereich";
  if (condition.op === "in_list" || condition.op === "not_in_list") return "Listen-ID";
  if (condition.op === "in" || condition.op === "nin" || condition.op === "between") return "Werte getrennt durch Komma";
  return descriptor?.type === "time" ? "ISO-Zeitstempel" : "Wert";
}

function toRuleAction(action: ActionDraft): RuleAction {
  return action as unknown as RuleAction;
}

function makeSideEffect(type: string, counters: CounterItem[], targets: WebhookTarget[], sceneNames: string[]): RuleAction {
  if (type === "counter") return { type, counter: counters[0]?.name ?? "", delta: 1 };
  if (type === "chat_reply") return { type, mode: "fixed", text: "" };
  if (type === "obs_scene") return { type, scene: sceneNames[0] ?? "" };
  if (type === "ignore") return { type, count_as: null };
  return { type: "webhook", target_id: targets[0]?.target_id ?? "", template: "" };
}

function isNoopIgnore(action: RuleAction): boolean {
  return action.type === "ignore" && action.count_as === null;
}

function replaceChoicePlayback(actions: RuleAction[], playback: RuleAction): RuleAction[] {
  const index = actions.findIndex(isPlaybackAction);
  if (index < 0) return [...actions, playback];
  return actions.flatMap((action, at) => isPlaybackAction(action) ? at === index ? [playback] : [] : [action]);
}

function isRule(value: unknown): value is Rule {
  return typeof value === "object" && value !== null && "id" in value && "event_type" in value && "revision" in value;
}

function ruleError(error: unknown): string {
  if (!(error instanceof Error)) return "Die Regel konnte nicht gespeichert werden.";
  const history = historyError(error);
  if (history) return history;
  if (error instanceof ApiError) {
    const first = error.data?.fields?.[0];
    if (first?.field === "as" && first.code === "include_gifts") {
      return "Der Haken für verschenkte Subs ist nicht gespeichert. Speichere die Regel und prüfe erneut.";
    }
    if (first?.field === "as" && first.code === "enum") return "Diese Testart gibt es nicht. Wähle „Als Sub“ oder „Als Geschenk“.";
    if (first?.field === "include_gifts") {
      return first.code === "boolean" ? "Der Haken für verschenkte Subs ist ungültig."
        : "Der Haken für verschenkte Subs gilt nur für Sub-Regeln, nicht für die übernommene Verlängerungsregel.";
    }
  }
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
