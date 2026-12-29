import type { CSSProperties } from "react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { RULE_EVENT_TYPES, type Rule, type RuleAction, type RuleCondition, type RuleEventType } from "../../shared/types";
import { TOPFI_TYPES } from "../../topfi";
import { ApiError, request } from "../data/api";
import { keys } from "../data/keys";
import { catalog, eventLabels } from "../labels";
import { useWrite } from "../data/writes";
import { useDraft } from "../shell/drafts";
import { useJump, type Jump } from "../shell/jump";
import { AdvancedSection } from "./AdvancedSection";
import { ConditionsSection } from "./ConditionsSection";
import { PersonalMediaSection } from "./PersonalMediaSection";
import { ExtrasSection } from "./ExtrasSection";
import { OutcomesSection } from "./OutcomesSection";
import { LinePlan } from "./LinePlan";
import { lineColor } from "./rule-line";
import "../styles/rules.css";
import { PauseSection } from "./PauseSection";
import { RuleListPanel } from "./RuleListPanel";
import { RulePreview, type PreviewSource } from "./RulePreview";
import { RuleLineHead } from "./RuleLineHead";
import { RuleTestPanel, type RuleCheckResult } from "./RuleTestPanel";
import { isPlaybackAction, previewOfRule, shownChoiceIndex } from "./rule-preview";
import { revealRuleEditor } from "./reveal-editor";
import { RUN_ACTIONS_ASK } from "../live/RunActionsCheck";
import { confirmLive } from "../shell/live-ask";
import { toast } from "../shell/toast";
import { conditionObject, defaultConditionValue, isListCondition } from "./rule-conditions";
import { makeBlankRule, makeRuleCopy, makeSideEffect, makeTemplateRule, moveAlwaysPlaybackIntoChoices, normalizeRuleForSentenceEditor,
  rulePayload, ruleTemplateAllowed, toRuleAction } from "./rule-draft";
import { allowsPersonalTable, conditionLimitReached, hasPersonalTable, lostTableNote, personalTableSavable,
  refreshPersonNames, visibleConditions } from "./personal-media-draft";
import { usePersonalMediaLibrary, usePersonNames } from "./personal-media-library";
import { effectiveTestPerson, personCheckFields, personSendTest, testPeople } from "./rule-test-person";
import { hasSideEffects, NO_TEST_INPUT, ruleTestValues } from "./rule-test-values";
import { applyWriteResult, originalMissing, performRuleWrite, ruleError, ruleWriteErrorText } from "./rule-write";
import { adoptSaved, draftKey, rebaseDraft, useKeptDrafts } from "./kept-drafts";
import { toastDeleted } from "../changes/restore";
import type { ActionDraft, AlertChoice, CounterItem, MutationResult, MutationVariables, RuleDraft, RuleList, RuleListItem,
  WebhookTarget } from "./rule-types";

const eventTypes = RULE_EVENT_TYPES;
interface RuleCounts { counts: Record<string, number> }
const noAlerts: AlertChoice[] = [];
const noRules: Rule[] = [];
const noLists: RuleListItem[] = [];
const noCounters: CounterItem[] = [];
const noTargets: WebhookTarget[] = [];

export function RulesSection({ channelId, active = true, showInternalEvents = false, jump }: {
  channelId: string; active?: boolean; showInternalEvents?: boolean; jump?: Jump;
}) {
  const queryClient = useQueryClient();
  const [eventType, setEventType] = useState<RuleEventType>("channel.raid");
  const [view, setView] = useState<"plan" | "line">("plan");
  // Auf dem Handy steht nur eine Ebene: die Liste oder die Werkbank.
  const [pane, setPane] = useState<"list" | "edit">("list");
  const [selectedRuleState, setSelectedRuleState] = useState<Rule | null>(null);
  const [creating, setCreating] = useState(false);
  const [rulesLoadingAnnounced, setRulesLoadingAnnounced] = useState(false);
  const [preview, setPreview] = useState<RuleCheckResult | null>(null);
  const [forceChoice, setForceChoice] = useState("");
  const [testPersonId, setTestPersonId] = useState<string | null>(null);
  const [testInput, setTestInput] = useState(NO_TEST_INPUT);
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
  // Bearbeitungsstand von „Video je Person“: Was unter einem älteren Stand begann, ändert den Entwurf nicht mehr.
  const editGeneration = useRef(0);
  const [editVersion, setEditVersion] = useState(0);
  const nextEdit = useCallback(() => { setEditVersion(editGeneration.current += 1); }, []);
  const testInFlight = useRef(new Set<number>());
  // Vom Server als gelöscht bestätigte Originale: Eine Kopie geht nicht mehr unter sie, auch wenn die Liste sie noch zeigt.
  const goneOriginals = useRef(new Set<string>());
  const actionIdentities = useRef(new WeakMap<object, number>());
  const counterSelectionVersions = useRef(new Map<number, number>());
  // Aktionen mit bestätigter, noch laufender Zähler-Anlage.
  const countersInFlight = useRef(new Set<number>());
  const [creatingCounterFor, setCreatingCounterFor] = useState<ReadonlySet<number>>(() => new Set());
  const nextActionIdentity = useRef(0);
  const pendingListConditions = useRef(new WeakSet<RuleCondition>());
  const resetAfterDiscard = useCallback(() => {
    nextEdit();
    // Das Ergebnis galt dem Entwurf, auch das einer noch laufenden Prüfung.
    ruleCheckGeneration.current += 1;
    setPreview(null);
    setCreatingCounterAt(null);
    setNewCounterLabel("");
    setCounterCreateStatus("");
    setCustomCounterDeltaActions(new Set());
  }, [nextEdit]);
  const [testingRules, setTestingRules] = useState<ReadonlySet<number>>(() => new Set());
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
    const closeOutside = (event: Event) => {
      if (!(event.target as Element).closest(".rule-template-control")) setTemplateOpen(false);
    };
    document.addEventListener("keydown", closeOnEscape);
    document.addEventListener("pointerdown", closeOutside, true);
    return () => {
      document.removeEventListener("keydown", closeOnEscape);
      document.removeEventListener("pointerdown", closeOutside, true);
    };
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
    errorText: ruleWriteErrorText,
    onSaved: (result, variables) => {
      queryClient.setQueryData<RuleList>(keys.rules(channelId, variables.eventType), (previous) =>
        applyWriteResult(previous, variables, result));
      const saved = result.saved;
      if (saved) setSelectedRuleState((current) => current?.id === saved.id ? saved : current);
      if (variables.kind === "delete" && variables.rule.record_id) {
        toastDeleted(channelId, "Regel gelöscht.", { kind: "rule", key: variables.rule.record_id });
      }
    }
  });

  /** A write cancels every rules query; the gift tab's sub rules are loaded again afterwards, also when the write failed. */
  const runWrite = useCallback(async (variables: MutationVariables, confirmed?: true): Promise<MutationResult | undefined> => {
    try { return await write.run(variables, confirmed); }
    catch (error) {
      if (originalMissing(error)) {
        if (variables.kind === "save" && variables.after) goneOriginals.current.add(variables.after);
        void queryClient.invalidateQueries({ queryKey: keys.rules(channelId, variables.eventType) });
      }
      throw error;
    }
    finally {
      // Writes on the sub tab already reload this key (writes.tsx); a second load would keep the test buttons locked longer.
      if (variables.event_type !== "alertwerk.sub") void queryClient.invalidateQueries({ queryKey: keys.rules(channelId, "alertwerk.sub") });
    }
  }, [write, queryClient, channelId]);

  const firstAlertId = alerts[0]?.id ?? 0;
  const blankRule = useMemo(() => makeBlankRule(eventType, firstAlertId), [eventType, firstAlertId]);
  const serverValue = useMemo(() => normalizeRuleForSentenceEditor(
    selectedRule?.event_type === eventType ? selectedRule : blankRule), [blankRule, eventType, selectedRule]);
  const openDraftRef = useRef<() => void>(() => undefined);
  const openNextDraft = useCallback(() => openDraftRef.current(), []);
  const keptDrafts = useKeptDrafts(view === "plan", openNextDraft);
  const { kept, keptRef, drop: dropDraft } = keptDrafts;
  const draftRef = useRef(serverValue);
  const draftController = useDraft("rules", serverValue, {
    // Eine gespeicherte Regel heißt überall wie gespeichert (Liste, Plan, Suche), auch während man sie umbenennt.
    subject: (value) => selectedRule?.event_type === eventType
      ? (selectedRule.is_fallback ? "Sonst" : selectedRule.name) : value.name.trim() || "Neue Regel",
    validate: (value) => !write.isPending && value.name.trim().length > 0 && (!allowsPersonalTable(value) || personalTableSavable(value)) &&
      (value.choices.length === 0 || value.choices.reduce((sum, choice) => sum + choice.weight_pct, 0) === 100) &&
      (!value.conditions.all.some(isListCondition) || (!listsQuery.isFetching && (!listsQuery.isSuccess ||
        value.conditions.all.every((condition) => !isListCondition(condition) ||
          lists.some((list) => list.id === conditionObject(condition.value).list_id))))),
    onDiscard: resetAfterDiscard,
    save: async (submitted: RuleDraft, approved) => {
      if (write.isPending) throw new Error("write_pending");
      const generation = selectionGeneration.current;
      // Eine Kopie steht unter ihrem Original, auch mit Tabelle; gibt es das nicht mehr, ist sie eine neue Regel wie jede andere.
      const after = submitted.id === 0 ? rules.find((rule) => rule.record_id && rule.record_id === submitted.copy_of &&
        !goneOriginals.current.has(rule.record_id))?.record_id : undefined;
      const result = await runWrite({ kind: "save", eventType: submitted.event_type, event_type: submitted.event_type,
        draft: refreshPersonNames(submitted, personNames), ...(selectedSaved ? { original: selectedSaved } : {}),
        ...(after ? { after } : submitted.id === 0 && hasPersonalTable(submitted) ? { toFront: rules } : {}) }, approved);
      if (!result?.saved) return undefined;
      const base = result.created ?? result.saved;
      keptDrafts.saved(submitted, base);
      const editorSaved = normalizeRuleForSentenceEditor(result.saved);
      if (selectionGeneration.current === generation && eventType === submitted.event_type) {
        const current = draftRef.current;
        if (draftKey(current) === draftKey(submitted)) {
          const adopted = JSON.stringify(current) === JSON.stringify(submitted) ? editorSaved : adoptSaved(current, base);
          draftRef.current = adopted;
          commitDraft(adopted);
        }
        setSelectedRuleState(result.saved);
        setCreating(false);
        // Dieselbe Regel bleibt offen: Was gerade eingetragen wird, geht weiter.
        if (submitted.id === 0) nextEdit();
      }
      if (result.before && result.rules) rebaseDrafts(result.before, result.rules);
      if (result.atFront === false) toast("Regel gespeichert. Sie steht noch unten: Zieh sie nach oben, damit sie zuerst geprüft wird.", "hint");
      else toast("Regel gespeichert.");
      return editorSaved;
    }
  });
  const { draft, dirty, discard, setDraft: commitDraft } = draftController;
  const commitDraftRef = useRef(commitDraft);
  useLayoutEffect(() => { draftRef.current = draft; }, [draft]);
  useLayoutEffect(() => { commitDraftRef.current = commitDraft; }, [commitDraft]);
  const setDraft = useCallback((next: Rule) => {
    ruleCheckGeneration.current += 1;
    // Sofort: Die nächste Änderung kann vor dem Zeichnen kommen, etwa mit einer Antwort.
    draftRef.current = next;
    commitDraftRef.current(next);
    setPreview(null);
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
  const choicesSaved = selectedSaved !== null && JSON.stringify(draft.choices) ===
    JSON.stringify(normalizeRuleForSentenceEditor(selectedSaved).choices);
  // Liegt für die gezeigte Regel ein Entwurf bereit, kommt er zurück. Läuft nach dem Abgleich in `useDraft`.
  const selectedKey = selectedSaved ? draftKey(selectedSaved) : creating ? "new:" + eventType : null;
  useLayoutEffect(() => {
    const entry = selectedKey === null ? undefined : keptRef.current.get(selectedKey);
    if (!entry || selectedKey === null) return;
    dropDraft(selectedKey);
    draftRef.current = entry.draft;
    commitDraftRef.current(entry.draft);
    if (selectedSaved && selectedSaved.revision !== entry.draft.revision) {
      toast("Diese Regel wurde inzwischen geändert. „Speichern“ meldet den Konflikt, „Verwerfen“ zeigt den neuen Stand.", "hint");
    }
  }, [dropDraft, kept, keptRef, selectedKey, selectedSaved]);
  // Die Auswahl wechselt auch von selbst, etwa wenn die gezeigte Regel gelöscht wurde.
  useLayoutEffect(() => { nextEdit(); }, [nextEdit, selectedKey]);
  const personalMedia = usePersonalMediaLibrary(channelId, active &&
    (hasPersonalTable(draft) || rules.some(hasPersonalTable) || (onGiftTab && Boolean(subRulesQuery.data?.rules.some(hasPersonalTable)))));
  const personNames = usePersonNames(channelId, selectedSaved && allowsPersonalTable(selectedSaved) ? selectedSaved : null, active);
  // Wurde eine Regel anderswo gelöscht, fällt ihr beiseitegelegter Entwurf weg.
  useEffect(() => {
    const all = allRulesQuery.data?.rules;
    if (!all || allRulesQuery.isFetching) return;
    for (const [key, entry] of kept) {
      if (entry.draft.id <= 0 || allRulesQuery.dataUpdatedAt <= entry.at || all.some((rule) => draftKey(rule) === key)) continue;
      dropDraft(key);
      toast("Entwurf für „" + entry.draft.name + "“ verworfen: Die Regel gibt es nicht mehr.", "error");
    }
  }, [allRulesQuery.data, allRulesQuery.dataUpdatedAt, allRulesQuery.isFetching, dropDraft, kept]);
  const testReady = !dirty && confirmed && Boolean(selectedSaved && selectedSaved.id > 0) && choicesSaved;
  // Geprüft wird, was der Editor zeigt: der Entwurf, wenn es einen gibt, sonst die gespeicherte Regel.
  const checkDraft = dirty || (creating && !selectedSaved);
  const checkSource = checkDraft || !selectedSaved ? draft : selectedSaved;
  const savedIncludesGifts = checkSource.event_type === "alertwerk.sub" && checkSource.include_gifts === true;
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
  // Eigene Testwerte gelten je Regel, auch wenn die Auswahl von selbst wechselt. Eine neue Regel behält sie beim Speichern.
  const testInputKey = selectedSaved ? draftKey(selectedSaved) : null;
  const [seenTestInputKey, setSeenTestInputKey] = useState(testInputKey);
  if (seenTestInputKey !== testInputKey) {
    setSeenTestInputKey(testInputKey);
    if (seenTestInputKey !== null) setTestInput(NO_TEST_INPUT);
  }
  const forceChoices = checkSource.choices;
  const forcedChoiceIndex = Number(forceChoice);
  const forceChoiceIsValid = forceChoice !== "" && Number.isInteger(forcedChoiceIndex) &&
    forcedChoiceIndex >= 0 && forcedChoiceIndex < forceChoices.length;
  // Ein Prüfergebnis gilt nur für den Stand der Regel, der geprüft wurde. Schalter, Löschen und Änderungen
  // von anderswo laufen nicht über den Entwurf, deshalb zählt hier die gespeicherte Regel. Dazu gehört der
  // Alert, den die Vorschau zeigt: Wurde er danach geändert, passt der geprüfte Text nicht mehr zum Bild.
  const checkedAlertId = selectedSaved ? previewOfRule(selectedSaved, forceChoiceIsValid ? forcedChoiceIndex : null) : null;
  const checkedAlert = checkedAlertId?.kind === "alert" ? alerts.find((item) => item.id === checkedAlertId.alert_id) : undefined;
  // Dasselbe gilt für die Person und die eigenen Testwerte, mit denen geprüft wurde.
  const people = allowsPersonalTable(checkSource) ? testPeople(checkSource) : [];
  const testPerson = effectiveTestPerson(people, testPersonId);
  const checkedRuleKey = JSON.stringify([selectedSaved?.id, selectedSaved?.record_id, selectedSaved?.revision,
    checkedAlert?.id, checkedAlert?.revision, testPerson?.user_id, testInput]);
  const [seenCheckedRuleKey, setSeenCheckedRuleKey] = useState(checkedRuleKey);
  if (seenCheckedRuleKey !== checkedRuleKey) {
    setSeenCheckedRuleKey(checkedRuleKey);
    clearPreview();
  }
  useLayoutEffect(() => { ruleCheckGeneration.current += 1; }, [checkedRuleKey]);
  // Zusammenfassung, Vorschau, Prüfen und Abspielen nehmen dieselben Werte.
  const test = useMemo(() => ruleTestValues(checkDraft ? { event_type: checkSource.event_type,
    conditions: rulePayload(checkSource).conditions as Rule["conditions"] } : checkSource, catalog[checkSource.event_type], testInput,
  { gift: giftTest, person: testPerson }), [checkDraft, checkSource, giftTest, testInput, testPerson]);
  // Ohne Zusatzaktionen ist der Haken verborgen und gilt nicht, auch wenn er von einer anderen Regel noch gesetzt ist.
  // Mit erzwungener Variante laufen nur ihre und die, die immer laufen.
  const forcedSaved = forceChoiceIsValid ? selectedSaved?.choices[forcedChoiceIndex] : undefined;
  const runFx = runActions && selectedSaved !== null && hasSideEffects(forcedSaved
    ? { always_actions: selectedSaved.always_actions, choices: [forcedSaved] } : selectedSaved);
  function updateDraft(patch: Partial<Rule>): void {
    setDraft({ ...draftRef.current, ...patch });
  }

  function changeConditions(change: (all: RuleCondition[]) => RuleCondition[]): void {
    const { conditions } = draftRef.current;
    updateDraft({ conditions: { ...conditions, all: change(conditions.all) } });
  }

  function updateCondition(index: number, condition: RuleCondition): void {
    changeConditions((all) => all.map((item, at) => at === index ? condition : item));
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

  function clearPreview(): void {
    setPreview(null);
  }

  /** „Zurücksetzen“ im Fenster „Testwerte“. */
  function resetTest(): void {
    ruleCheckGeneration.current += 1;
    setTestInput(NO_TEST_INPUT);
    setTestPersonId(null);
    setForceChoice("");
    setTestAs("sub");
    setRunActions(false);
    clearPreview();
  }

  /** Neue Auswahl im Editor. `next` ist ihr `draftKey`: Dieselbe Regel und derselbe Entwurf behalten die eigenen Testwerte. */
  function nextSelection(next: string | null): void {
    selectionGeneration.current += 1;
    nextEdit();
    setForceChoice("");
    setTestPersonId(null);
    if (next === null || next !== selectedKey) setTestInput(NO_TEST_INPUT);
  }

  function switchType(next: RuleEventType): void {
    if (next === eventType) return;
    setView("line");
    stash();
    nextSelection(null);
    setEventType(next);
    setSelectedRuleState(null);
    setCreating(false);
    setCreatingCounterAt(null);
    setCustomCooldown(null);
    setCustomSceneModes(new Set());
    setCustomCounterDeltaActions(new Set());
    setTemplateOpen(false);
    setPane("list");
    clearPreview();
  }

  /** Legt den offenen Entwurf beiseite; er kommt mit seiner Regel zurück. */
  function stash(): void {
    if (!dirty) return;
    keptDrafts.keep(draftRef.current);
    discard();
  }

  function selectRule(rule: Rule): void {
    if (dirty && selectedRule?.id === rule.id) { setPane("edit"); return; }
    stash();
    nextSelection(draftKey(rule));
    setPane("edit");
    setSelectedRuleState(rule);
    setDraft(normalizeRuleForSentenceEditor(rule));
    setCreating(false);
    setCustomCounterDeltaActions(new Set());
    setCreatingCounterAt(null);
    setCustomCooldown(null);
    setCustomSceneModes(new Set());
    clearPreview();
  }

  function startNewRule(type: RuleEventType = eventType): void {
    // Eine schon begonnene neue Regel dieser Art geht weiter: Ihr Entwurf kommt mit der Auswahl zurück.
    // Nach „Verwerfen“ beginnt sie neu, auch mit den Testwerten.
    const key = "new:" + type;
    const goesOn = dirty || keptRef.current.has(key);
    stash();
    nextSelection(goesOn ? key : null);
    setView("line");
    setEventType(type);
    setPane("edit");
    setSelectedRuleState(null);
    setCreating(true);
    setCreatingCounterAt(null);
    setCustomCooldown(null);
    setCustomSceneModes(new Set());
    setCustomCounterDeltaActions(new Set());
    setTemplateOpen(false);
    setDraft(type === eventType ? blankRule : makeBlankRule(type, firstAlertId));
    clearPreview();
    requestReveal();
  }

  function addCondition(condition?: RuleCondition): void {
    if (conditionLimitReached(draftRef.current)) return;
    const descriptor = fields[0];
    const field = descriptor?.field ?? "ctx.blocked";
    const next = condition ?? { field, op: descriptor?.operators[0] ?? "eq",
      value: defaultConditionValue(field, descriptor) };
    changeConditions((all) => [...all, next]);
  }

  function removeCondition(index: number): void {
    changeConditions((all) => all.filter((_, at) => at !== index));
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
  function changeCondition(index: number, next: RuleCondition): void {
    const condition = draft.conditions.all[index]!;
    const wasPending = pendingListConditions.current.has(condition);
    if (wasPending) pendingListConditions.current.delete(condition);
    const nextListId = conditionObject(next.value).list_id;
    if ((wasPending && isListCondition(next) && nextListId === 0) ||
        (!isListCondition(condition) && isListCondition(next) && lists.length === 0 && nextListId === 0)) {
      pendingListConditions.current.add(next);
    }
    updateCondition(index, next);
  }

  function selectCounter(index: number, action: RuleAction, value: string): void {
    const identity = getActionIdentity(action);
    counterSelectionVersions.current.set(identity, (counterSelectionVersions.current.get(identity) ?? 0) + 1);
    if (value === "__new") { setCreatingCounterAt(index); setCounterCreateStatus(""); return; }
    setCreatingCounterAt(null);
    updateAction("always_actions", index, { ...action, counter: value });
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
    const ok = confirmLive("save");
    if (ok !== true && !(await ok)) return;
    if (targetIdentity !== null) {
      if (countersInFlight.current.has(targetIdentity)) return;
      countersInFlight.current.add(targetIdentity);
      setCreatingCounterFor(new Set(countersInFlight.current));
    }
    // Erst ein bestätigter Versuch löst die früheren ab, ein abgebrochener nicht.
    const targetCounterVersion = targetIdentity === null ? 0 : (counterSelectionVersions.current.get(targetIdentity) ?? 0) + 1;
    if (targetIdentity !== null) counterSelectionVersions.current.set(targetIdentity, targetCounterVersion);
    try {
      const counter = await request<CounterItem>(api + "/counters", { method: "POST", body: { label } });
      queryClient.setQueryData<{ counters: CounterItem[] }>(keys.channel(channelId, "counters"), (current) => ({
        // Der Cache gehört auch der Zähler-Seite, etwa mit ihrer `generation`.
        ...current, counters: [...(current?.counters ?? []).filter((item) => item.name !== counter.name), counter]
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
    } finally {
      if (targetIdentity !== null) {
        countersInFlight.current.delete(targetIdentity);
        setCreatingCounterFor(new Set(countersInFlight.current));
      }
    }
  }

  /** Öffnet einen fertigen Entwurf als neue Regel. Je Ereignisart gibt es nur einen; einen begonnenen ersetzt er erst nach Rückfrage. */
  function openNewDraft(next: RuleDraft): void {
    const newKey = "new:" + eventType;
    const editingNew = creating && !selectedSaved;
    if ((keptRef.current.has(newKey) || (editingNew && dirty)) &&
        !window.confirm("Den offenen Entwurf der neuen Regel ersetzen?")) return;
    if (editingNew) discard();
    else stash();
    dropDraft(newKey);
    nextSelection(null);
    // Ersetzt er eine neue Regel, bleibt der Schlüssel von „Testen als“ gleich und setzt es nicht selbst zurück.
    setTestAs("sub");
    setPane("edit");
    setSelectedRuleState(null);
    setCreating(true);
    setCreatingCounterAt(null);
    setCustomCounterDeltaActions(new Set());
    setCustomCooldown(null);
    setCustomSceneModes(new Set());
    setTemplateOpen(false);
    setDraft(next);
    requestReveal();
  }

  function makeTemplate(kind: string): void {
    if (ruleTemplateAllowed(kind, eventType)) openNewDraft(makeTemplateRule(kind, eventType, alerts));
  }

  /** Kopiert, was der Editor zu dieser Regel zeigt: ihren offenen oder beiseitegelegten Entwurf, sonst den gespeicherten Stand. */
  function duplicateRule(rule: Rule): void {
    const key = draftKey(rule);
    // Was man duplizieren kann, gibt es, etwa nach dem Zurückholen.
    if (rule.record_id) goneOriginals.current.delete(rule.record_id);
    openNewDraft(makeRuleCopy(rule, dirty && draftKey(draftRef.current) === key ? draftRef.current : keptRef.current.get(key)?.draft));
  }

  async function moveRule(rule: Rule, offset: number): Promise<void> {
    if (write.isPending) return;
    const currentRules = queryClient.getQueryData<RuleList>(keys.rules(channelId, eventType))?.rules ?? rules;
    const movable = currentRules.filter((item) => !item.is_fallback && !item.is_legacy_fallback);
    const index = movable.findIndex((item) => item.id === rule.id);
    const target = index + offset;
    if (index < 0 || target < 0 || target >= movable.length) return;
    // Die Reihenfolge wirkt sofort im Stream.
    const ok = confirmLive("save");
    if (ok !== true && !(await ok)) return;
    const reordered = [...movable];
    reordered.splice(target, 0, ...reordered.splice(index, 1));
    const expectedRevisions = Object.fromEntries(currentRules.map((item) => [String(item.id), item.revision]));
    const expectedRecordIds = Object.fromEntries(currentRules.map((item) => [String(item.id), item.record_id]));
    const result = await runWrite({
      kind: "reorder", eventType, event_type: eventType, ids: reordered.map((item) => item.id), expectedRevisions, expectedRecordIds
    }, true);
    if (result?.rules) rebaseDrafts(currentRules, result.rules);
  }

  function rebaseDrafts(before: Rule[], after: Rule[]): void {
    keptDrafts.rebase(before, after);
    const current = draftRef.current;
    const next = rebaseDraft(current, before, after);
    if (next !== current) setDraft(next);
  }

  async function toggleRule(rule: Rule): Promise<void> {
    if (write.isPending || rule.is_fallback) return;
    const ok = confirmLive("save");
    if (ok !== true && !(await ok)) return;
    const before = queryClient.getQueryData<RuleList>(keys.rules(channelId, eventType))?.rules ?? rules;
    const normalizedRule = moveAlwaysPlaybackIntoChoices(rule);
    const body: Record<string, unknown> = {
      ...normalizedRule, event_type: eventType, enabled: !rule.enabled,
      expected_revision: rule.revision, expected_record_id: rule.record_id
    };
    for (const key of ["id", "record_id", "position", "is_fallback", "is_legacy_fallback", "needs_remote",
      "updated_at", "revision"]) delete body[key];
    const result = await runWrite({ kind: "toggle", eventType, event_type: eventType, rule, body }, true);
    if (result) rebaseDrafts(before, result.rules ?? before.map((item) => item.id === rule.id && result.saved ? result.saved : item));
  }

  async function deleteRule(rule: Rule): Promise<void> {
    if (write.isPending || rule.is_fallback) return;
    const key = draftKey(rule);
    const current = dirty && draftKey(draftRef.current) === key ? draftRef.current : null;
    // Ohne Stream wird sofort gelöscht („Rückgängig“ in der Meldung); nur ein Entwurf ließe sich nicht zurückholen.
    const unsaved = Boolean(current) || keptRef.current.has(key);
    const ok = confirmLive("delete", "Regel „" + rule.name + "“ löschen?" +
      (unsaved ? " Der ungespeicherte Entwurf geht verloren." : ""), unsaved ? undefined : () => true);
    if (ok !== true && !(await ok)) return;
    // Vor dem Löschen verwerfen, sonst stünde der Entwurf danach über der nächsten Regel.
    if (current) discard();
    setForceChoice("");
    setTestPersonId(null);
    try {
      if (await runWrite({ kind: "delete", eventType, event_type: eventType, rule }, true)) dropDraft(key);
      else if (current) setDraft(current);
    } catch (error) {
      if (current) setDraft(current);
      throw error;
    }
  }

  async function checkRule(): Promise<void> {
    // Warum nicht, steht dann schon neben dem Knopf.
    if (!confirmed || !(selectedSaved || creating)) return;
    if (checkDraft && draft.name.trim() === "") {
      toast("Gib der Regel zuerst einen Namen, dann lässt sie sich prüfen.", "error");
      return;
    }
    const ruleId = selectedSaved?.id;
    const asDraft = checkDraft;
    const currentEventType = eventType;
    const generation = selectionGeneration.current;
    const checkGeneration = ++ruleCheckGeneration.current;
    const askedAsGift = giftTest;
    // Geprüft wird die Variante, die die Vorschau zeigt, sonst fiele der Text auf eine zufällige.
    const sent = asDraft ? rulePayload(draft, selectedSaved ?? undefined) : null;
    // Die Variante zählt in dem, was der Server bekommt: Eine leere Verzweigung steht im Editor als „Nichts“.
    const source = (sent ?? checkSource) as Pick<Rule, "always_actions" | "choices">;
    const shown = shownChoiceIndex(source, forceChoiceIsValid ? forcedChoiceIndex : null);
    const choice = shown === null ? {} : { force_choice: shown };
    const severalChoices = source.choices.length > 1;
    // Das alte Ergebnis bleibt bis zur Antwort stehen, so flackert das Fenster nicht.
    try {
      const result = await request<{ matched: boolean; delegated_to_topfi?: boolean;
        conditions: Array<{ field: string; matched: boolean }>; text?: string; history?: RuleCheckResult["history"];
        plan?: { actions: Rule["always_actions"] };
        decision?: { trace?: { rules: Array<{ conditions: Array<{ actual: unknown }> }> } } }>(
        api + "/rules/" + (ruleId ? ruleId + "/" : "") + "preview", {
          method: "POST", body: { ...choice, ...(giftTest ? { as: "gift" } : {}),
            ...(sent ? { draft: sent } : {}), fields: personCheckFields(test.fields, testPerson) }
        });
      if (checkGeneration !== ruleCheckGeneration.current || generation !== selectionGeneration.current || currentEventType !== eventType ||
          askedAsGift !== giftTestRef.current) return;
      const checked = (sent ?? rulePayload(checkSource)) as Pick<Rule, "conditions">;
      const actual = result.decision?.trace?.rules[0]?.conditions;
      setPreview({ conditions: (result.conditions ?? []).map((item, index) => ({ ...item, actual: actual?.[index]?.actual })),
        matched: result.matched, delegated: Boolean(result.delegated_to_topfi), draft: asDraft, history: result.history,
        rule: { ...checkSource, conditions: checked.conditions },
        silent: Boolean(result.plan) && !result.plan!.actions.some(isPlaybackAction),
        below: rules.some((item) => item.enabled && item.id !== checkSource.id &&
          (checkSource.id <= 0 || Boolean(checkSource.is_fallback) || item.position < checkSource.position)),
        text: result.text ?? (!result.matched ? "Die Bedingungen treffen nicht zu."
          : result.delegated_to_topfi ? "Topfi spielt diesen Alert."
          : severalChoices && forceChoiceIsValid ? "Diese Variante zeigt keinen Alert." : "Diese Regel zeigt keinen Alert.") });
    } catch (error) {
      if (checkGeneration === ruleCheckGeneration.current && generation === selectionGeneration.current && currentEventType === eventType &&
          askedAsGift === giftTestRef.current) {
        clearPreview();
        toast(ruleError(error, asDraft && error instanceof ApiError && error.code === "validation_failed"
          ? "Der Entwurf lässt sich so nicht speichern und darum nicht prüfen." : "Die Regel konnte nicht geprüft werden."), "error");
      }
    }
  }

  async function sendRuleTest(): Promise<void> {
    if (!testReady || !selectedSaved) return;
    const ruleId = selectedSaved.id;
    if (testInFlight.current.has(ruleId)) return;
    const ok = confirmLive("test", runFx ? RUN_ACTIONS_ASK : undefined);
    if (ok !== true && !(await ok)) return;
    const { fields, body: personBody } = personSendTest(test.fields, testPerson);
    const body: Record<string, unknown> = {
      type: test.type, fields, run_fx: runFx, force_rule_id: selectedSaved.id, ...personBody
    };
    if (forceChoiceIsValid) body.force_choice = forcedChoiceIndex;
    testInFlight.current.add(ruleId);
    setTestingRules(new Set(testInFlight.current));
    try {
      await request(api + "/test", { method: "POST", body });
      toast("Test gesendet.");
    } catch (error) {
      toast(ruleError(error, "Der Test konnte nicht gesendet werden."), "error");
    } finally {
      testInFlight.current.delete(ruleId);
      setTestingRules(new Set(testInFlight.current));
    }
  }

  function updateField(field: keyof Rule, value: Rule[keyof Rule]): void {
    updateDraft({ [field]: value });
  }

  const subRules = subRulesQuery.data?.rules ?? noRules;
  const focusRuleId = useRef<number | null>(null);
  const [focusRequest, requestFocus] = useReducer((count: number) => count + 1, 0);
  const [ruleQuery, setRuleQuery] = useState("");
  const [revealRequest, requestReveal] = useReducer((count: number) => count + 1, 0);
  useLayoutEffect(() => { if (revealRequest > 0) revealRuleEditor(); }, [revealRequest]);
  useEffect(() => {
    if (focusRuleId.current === null || view !== "line") return;
    // Am Handy ist die Liste hinter dem Editor ausgeblendet, dort bekommt dessen Kopf den Fokus.
    const target = document.querySelector<HTMLElement>(window.matchMedia?.("(max-width: 899px)").matches ? "#rules-editor-head"
      : `#rules [data-rule-id='${String(focusRuleId.current)}'] .rule-info`);
    if (!target) return;
    focusRuleId.current = null;
    target.focus();
  }, [view, eventType, rules, focusRequest]);
  function openSubRule(listed: Rule): void {
    openRule(subRules.find((item) => item.id === listed.id) ?? listed);
  }
  /** Öffnet eine Regel auf ihrer Linie, auch wenn das eine andere als die gezeigte ist. */
  function openRule(rule: Rule): void {
    setPane("edit");
    if (dirty && rule.id === selectedRule?.id && rule.event_type === eventType) {
      setView("line");
      setRuleQuery("");
      focusRuleId.current = rule.id;
      requestFocus();
      return;
    }
    stash();
    nextSelection(draftKey(rule));
    setView("line");
    setEventType(rule.event_type);
    clearPreview();
    setSelectedRuleState(rule);
    setCreating(false);
    setCreatingCounterAt(null);
    setCustomCooldown(null);
    setCustomSceneModes(new Set());
    setCustomCounterDeltaActions(new Set());
    setTemplateOpen(false);
    setDraft(normalizeRuleForSentenceEditor(rule));
    setRuleQuery("");
    focusRuleId.current = rule.id;
    requestFocus();
  }
  /** Aus der Speicherleiste: zum nächsten offenen Entwurf; im Linienplan erst zu dem, der schon gewählt ist. */
  useLayoutEffect(() => {
    openDraftRef.current = () => {
      if (view === "plan" && dirty) { setView("line"); setPane("edit"); return; }
      const next = keptRef.current.values().next().value?.draft;
      if (!next) return;
      if (next.id > 0) openRule(allRulesQuery.data?.rules.find((item) => item.id === next.id) ?? next);
      else startNewRule(next.event_type);
    };
  });
  function openLine(type: RuleEventType, rule?: Rule): void {
    // Der Plan zeichnet bei verschenkten Subs Kopien mit neuer Position; der Entwurf braucht die gespeicherte Regel.
    if (rule) { openRule(allRulesQuery.data?.rules.find((item) => item.id === rule.id) ?? rule); return; }
    if (type !== eventType) switchType(type);
    setView("line");
  }
  useJump(jump, active, (target) => {
    if (target.kind === "plan") setView("plan");
    else if (target.kind === "line") openLine(target.eventType);
    else if (target.kind === "newRule") {
      if (!alertsQuery.data && !alertsQuery.isError) return false;
      startNewRule(target.eventType);
    } else if (target.kind === "rule") {
      const rule = allRulesQuery.data?.rules.find((item) => item.id === target.ruleId);
      if (!rule && allRulesQuery.isFetching) return false;
      if (rule) openRule(rule);
      else toast(allRulesQuery.data ? "Diese Regel wurde gelöscht." : "Die Regeln konnten nicht geladen werden.", "error");
    } else return false;
    return true;
  });
  const editorTitle = selectedSaved ? "Regel „" + selectedSaved.name + "“" : "Neue Regel";
  const choiceSum = draft.choices.reduce((sum, choice) => sum + Number(choice.weight_pct || 0), 0);
  const weightsValid = draft.choices.length === 0 || choiceSum === 100;
  const eventLabel = eventLabels[eventType] ?? "Ereignis";
  const supportsTopfi = eventType === "alertwerk.sub" || TOPFI_TYPES.includes(eventType as typeof TOPFI_TYPES[number]);
  const fallback = Boolean(selectedSaved?.is_fallback);
  const advancedChanged = draft.priority !== 0 || draft.tts_user_text !== null || draft.text_override !== null;
  // Eine neue Regel steht ganz im Entwurf, eine schon bekannte auch, wenn ihre Liste noch lädt.
  const ruleSource: PreviewSource = creating || selectedSaved || rulesQuery.data ? "ready" : rulesQuery.isError ? "failed" : "loading";
  const alertSource: PreviewSource = alertsQuery.data ? "ready" : alertsQuery.isError ? "failed" : "loading";
  const facts = [...test.facts, ...(forceChoiceIsValid ? ["Variante " + String(forcedChoiceIndex + 1)] : []),
    ...(runFx ? ["mit Zusatzaktionen"] : [])];
  const testPanel = <RuleTestPanel who={test.who} facts={!test.who && facts.length === 0 ? ["Beispielwerte"] : facts}
    pane={pane} ruleKey={testInputKey} test={test} input={testInput} onInput={setTestInput} onReset={resetTest}
    target={selectedSaved ? "„" + (selectedSaved.is_fallback ? "Sonst" : selectedSaved.name) + "“" : "Neue Regel"}
    preview={preview} lists={lists} forceValue={forceChoiceIsValid ? forceChoice : ""} forceChoices={forceChoices}
    onForceChoice={(value) => { setForceChoice(value); ruleCheckGeneration.current += 1; clearPreview(); }}
    includesGifts={savedIncludesGifts} giftTest={giftTest} onTestAs={(value) => { setTestAs(value); clearPreview(); }}
    people={people} personId={testPersonId} onPerson={setTestPersonId}
    sideEffects={selectedSaved !== null && hasSideEffects(selectedSaved)} runActions={runActions} onRunActions={setRunActions}
    dirty={checkDraft} confirmed={confirmed} checkable={(Boolean(selectedSaved) || creating) && visibleConditions(checkSource).length > 0}
    loaded={Boolean(rulesQuery.data)} busy={write.isPending} testReady={testReady}
    testing={selectedSaved ? testingRules.has(selectedSaved.id) : undefined} onCheck={checkRule} onSend={sendRuleTest} />;

  const openDrafts = new Set(kept.keys());
  if (dirty) openDrafts.add(draftKey(draft));
  const newDraftKept = kept.get("new:" + eventType);
  if (view === "plan") return <LinePlan openDrafts={openDrafts} rules={allRulesQuery.data?.rules} visibleEventTypes={visibleEventTypes}
    alerts={alerts} lists={lists} counters={counters} failed={allRulesQuery.isError && !allRulesQuery.data}
    onRetry={() => { void allRulesQuery.refetch(); }} onOpen={openLine} />;

  return <>
    <RuleLineHead channelId={channelId} active={active} eventType={eventType} visibleEventTypes={visibleEventTypes}
      counts={countsQuery.data?.counts} onSwitch={switchType} onShowPlan={() => setView("plan")} test={testPanel} />
    <div className="rule-layout panel-body rules-line" data-pane={pane} style={{ "--line": lineColor(eventType) } as CSSProperties}>
      <RuleListPanel query={ruleQuery} onQuery={setRuleQuery} eventType={eventType} eventLabel={eventLabel} rules={rules} subRules={subRules}
        allRules={allRulesQuery.data?.rules} alerts={alerts} lists={lists} counters={counters} selectedId={selectedSaved?.id} busy={write.isPending}
        loading={rulesQuery} subLoading={subRulesQuery} loadingAnnounced={rulesLoadingAnnounced} templateOpen={templateOpen}
        onToggleTemplates={() => setTemplateOpen((open) => !open)}
        onTemplate={makeTemplate}
        onNewRule={() => startNewRule()} onOpenSubRule={openSubRule} onSelect={selectRule}
        onEdit={(rule) => { selectRule(rule); requestReveal(); }} onDuplicate={duplicateRule} openDrafts={openDrafts}
        onToggle={toggleRule} onDelete={deleteRule} onMove={moveRule} mediaLibrary={personalMedia.library}
        {...(creating ? { newDraft: { name: draft.name, selected: true, onOpen: () => setPane("edit") } }
          : newDraftKept ? { newDraft: { name: newDraftKept.draft.name, selected: false, onOpen: () => startNewRule() } } : {})} />
      <section className="rule-editor satz-editor">
        <button type="button" className="bench-back link-plain" data-pane-back onClick={() => setPane("list")}>← Zur Liste</button>
        <div className="bench-preview" data-rule-preview-mount>
          <RulePreview channelId={channelId} rule={draft} ruleSource={ruleSource}
            forcedIndex={forceChoiceIsValid ? forcedChoiceIndex : null} alerts={alerts} alertSource={alertSource}
            checkedText={preview?.text ?? null} sample={test.sample} />
        </div>
        <form id="rule-form" noValidate data-dirty={String(dirty)} onSubmit={(event) => event.preventDefault()}>
          <input id="rule-id" type="hidden" value={selectedSaved?.id ?? ""} readOnly />
          <input id="revision" type="hidden" value={draft.revision} readOnly />
          <div className="satz-head" id="rules-editor-head" role="group" aria-label={editorTitle} tabIndex={-1}>
            <label className="satz-rule-name"><span className="sr-only">Name der Regel</span>
              {/* Umbrechen statt abschneiden: ein Feld, das mitwächst, ohne Zeilenumbrüche anzunehmen. */}
              <textarea id="name" rows={1} maxLength={80} required value={draft.name} disabled={fallback}
                aria-label="Name der Regel" placeholder="Name der Regel"
                onKeyDown={(event) => { if (event.key === "Enter") event.preventDefault(); }}
                onChange={(event) => updateField("name", event.currentTarget.value.replace(/\n/gu, " "))} />
            </label>
            <span className="satz-event-label" data-rule-editor-event>{eventLabel}</span>
            <button type="button" className="satz-advanced-toggle" data-advanced-toggle aria-expanded={advancedOpen}
              aria-controls="erweitert" onClick={() => setAdvancedOpen((open) => !open)}>
              Erweitert
              {!advancedOpen && advancedChanged && <>
                <span className="satz-advanced-dot" data-advanced-changed aria-hidden="true" />
                <span className="sr-only"> (Einstellungen angepasst)</span>
              </>}
            </button>
            <h2 className="sr-only" data-rule-editor-title>{editorTitle}</h2>
            <span className="sr-only" data-rule-revision>{selectedSaved ? "Revision " + String(draft.revision) : ""}</span>
          </div>
          <p className="bench-when" data-summary-sentence><span className="bench-word">Wenn</span>
            <span className="bench-event">{fallback ? "keine Regel darüber passt" : eventLabel}</span>
            {!fallback && <span>kommt</span>}</p>
          <ConditionsSection draft={draft} eventType={eventType} eventLabel={eventLabel} fallback={fallback}
            ruleId={selectedSaved?.id} fields={fields} lists={lists} listsLoading={listsQuery.isFetching}
            listsEmpty={listsQuery.data !== undefined && lists.length === 0} onConditionChange={changeCondition}
            onConditionRemove={removeCondition} onConditionAdd={addCondition} updateField={updateField} />
          <PersonalMediaSection channelId={channelId} draft={draft} editVersion={editVersion} source={personalMedia} names={personNames}
            lostTable={lostTableNote(selectedSaved ?? undefined, draft)} limitReached={conditionLimitReached(draft)}
            onChange={(change) => {
              const next = change(draftRef.current);
              if (editVersion === editGeneration.current && next !== draftRef.current) setDraft(next);
            }} />
          <OutcomesSection draft={draft} eventType={eventType} sample={test.sample} ruleId={selectedSaved?.id} supportsTopfi={supportsTopfi} mediaLibrary={personalMedia.library}
            weightsValid={weightsValid} alerts={alerts} counters={counters} targets={targets} sceneNames={sceneNames}
            customCounterDeltaActions={customCounterDeltaActions} setCustomCounterDeltaActions={setCustomCounterDeltaActions}
            setCounterDeltaMode={setCounterDeltaMode} customSceneModes={customSceneModes}
            setCustomSceneModes={setCustomSceneModes} updateDraft={updateDraft} updateAction={updateAction} />
          <ExtrasSection draft={draft} eventType={eventType} sample={test.sample} ruleId={selectedSaved?.id} counters={counters} targets={targets}
            sceneNames={sceneNames} scenesFailed={allRulesQuery.isError} customCounterDeltaActions={customCounterDeltaActions}
            setCounterDeltaMode={setCounterDeltaMode} customSceneModes={customSceneModes}
            setCustomSceneModes={setCustomSceneModes} creatingCounterAt={creatingCounterAt} newCounterLabel={newCounterLabel}
            setNewCounterLabel={setNewCounterLabel} counterCreateStatus={counterCreateStatus}
            counterPending={(action) => creatingCounterFor.has(getActionIdentity(action))} updateAction={updateAction}
            onTypeChange={setExtraType} onCounterSelect={selectCounter} onCreateCounter={createCounter} onAdd={addAlwaysAction}
            onRemove={removeAlwaysAction} />
          <PauseSection draft={draft} selectionKey={cooldownSelectionKey} customCooldown={customCooldown}
            setCustomCooldown={setCustomCooldown} updateDraft={updateDraft} updateField={updateField} />
          <AdvancedSection draft={draft} eventType={eventType} sample={test.sample} open={advancedOpen} updateField={updateField} />
        </form>
      </section>
    </div>
  </>;
}
