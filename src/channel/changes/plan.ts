import { RESTORE_PLAN_ELEMENTS, RESTORE_PLAN_KEPT, RESTORE_PLAN_RELATED_BYTES, type ChatSlotState, type ImportRemoval,
  type RelatedRule, type RestoreElement, type RestorePlan, type RestoreRequest } from "../../shared/changes";
import { areImports, elementsOf, entriesExist, readRestoreRequest, type HistoryElement } from "./history";
import { planRules, type PlannedRules } from "./plan-rules";
import { contentPrint } from "./print";
import { hasSelectedState, putBack, readRuleNeeds, replacedFallbacks, separateImported, separateSwapped, type Groups, type ImportedElement,
  type ImportedElements, type KeptElement } from "./removal";
import { inOrder, type RemoveStep, type RestoreStep } from "./steps";
import { buildTargetState, type RestoreContext, type TargetState } from "./target";

export type { RestoreContext } from "./target";

/** The kinds that can come back, in the order of the answer. */
const RESTORABLE: readonly string[] = ["alert", "rule", "rule_order", "list", "list_members", "counter", "overlay", "widget", "media",
  "settings"];

export type PlannedRestore =
  | { ok: true;
    /** The answer, cut to a size that can be sent. */
    plan: RestorePlan;
    /** All elements of the plan. */
    elements: RestoreElement[];
    steps: RestoreStep[];
    /** Names of counters that nobody may use afterwards. */
    reserved: string[] }
  | { ok: false; status: 400 | 404; error: "invalid_restore_request" | "change_not_found" };

/**
 * What a restore would do: the answer for the user, and the steps that do exactly that. It only reads and never waits, so
 * within a transaction the steps fit the state they are applied to. Apply them only if `plan.applicable` is true and
 * `plan.plan_id` is the one the user has seen.
 *
 * `plan_id` covers the request, the whole answer before it is cut, the steps with all future ids, and the current print of
 * every element that the result depends on. The running value of a counter is in none of them: it moves with every event,
 * and `CounterValue` says how the value follows from the one at the moment of applying. The state of the chat slot is only
 * part of it if a rule for chat comes back.
 */
export function planRestore(ctx: Omit<RestoreContext, "now">, request: unknown, chat: ChatSlotState, now: number): PlannedRestore {
  const input = readRestoreRequest(request);
  if (!input) return { ok: false, status: 400, error: "invalid_restore_request" };
  const context: RestoreContext = { ...ctx, now };
  if (!entriesExist(context, input.seqs)) return { ok: false, status: 404, error: "change_not_found" };
  const imports = input.remove_imported.map(({ seq }) => seq);
  if (!areImports(context, imports)) return { ok: false, status: 400, error: "invalid_restore_request" };

  const { groups, excluded, created } = select(elementsOf(context, input.seqs), input.exclude, imports);
  const imported = separateImported(context, created, groups, input.seqs);
  separateSwapped(context, groups, imported);
  const { target, rules, removed, kept, reserved, steps: restored } = settle(context, { groups, excluded }, imported, imports, input.rules, chat);
  const steps = inOrder([...[...removed.values()].map(({ kind, key, seq, seqs }): RemoveStep =>
    ({ kind: "remove", element_kind: kind, key, source_seq: seq, source_seqs: seqs })), ...restored]);

  const elements = [...target.elements].sort((a, b) => rank(a.kind) - rank(b.kind));
  const count = (status: string): number => elements.filter((element) => element.status === status).length;
  const isOverLimit = elements.some((element) => element.issues.some((issue) => issue.code === "limit_reached"));
  const plan = {
    elements, related: rules.related,
    imported: imports.map((seq): ImportRemoval => ({ seq, removable: [...removed.values()].filter((element) => element.seq === seq).length,
      kept: kept.filter((element) => element.seq === seq).map(({ kind, name, reason }) => ({ kind, name, reason })) })),
    counts: { full: count("full"), limited: count("limited"), impossible: count("impossible") },
    needs_choice: rules.needsChoice, applicable: steps.length > 0 && !rules.needsChoice && !isOverLimit,
    needs_chat_slot: steps.some((step) => step.kind === "rule" && step.needs_chat_slot)
  };
  // Each step for itself, because together their contents can be larger than the memory.
  const planId = contentPrint({ input, plan, steps: steps.map((step) => contentPrint(step)), reserved,
    prints: { ...imported.prints, ...target.prints }, chat: rules.usesChat ? chat : null });
  return { ok: true, plan: { plan_id: planId, ...plan, ...cutElements(elements), ...cutRelated(rules.related),
    imported: plan.imported.map(cutKept) }, elements, steps, reserved };
}

function rank(kind: string): number {
  const index = RESTORABLE.indexOf(kind);
  return index < 0 ? RESTORABLE.length : index;
}

interface Settled {
  target: TargetState;
  rules: PlannedRules;
  steps: RestoreStep[];
  removed: Map<string, ImportedElement>;
  kept: KeptElement[];
  reserved: string[];
}

/**
 * Plans with everything imported removed, looks what of it is still needed then, and starts again without removing that,
 * until nothing is missing. What stays takes a name, an id or a place, so all the rest depends on it, and selected changes of
 * it have to be taken back. Each round keeps at least one more element.
 */
function settle(ctx: RestoreContext, selection: { groups: Groups; excluded: Set<string> }, imported: ImportedElements,
  imports: readonly number[], decisions: NonNullable<RestoreRequest["rules"]>, chat: ChatSlotState): Settled {
  const gone = new Map(imported.gone);
  const removed = new Map(imported.there);
  const kept = [...imported.changed];
  const present = removed.size + gone.size > 0 ? readRuleNeeds(ctx) : new Map<string, never>();
  const replaced = [...removed.values()].some((element) => element.kind === "rule") ? replacedFallbacks(ctx, imports, gone) : new Set<string>();
  for (;;) {
    const chosen = { ...selection, removed };
    const target = buildTargetState(ctx, chosen);
    for (const [kind, elements] of selection.groups) {
      if (!RESTORABLE.includes(kind)) for (const changes of elements.values()) target.refuse(changes, "not_restorable");
    }
    const rules = planRules(ctx, target, chosen, gone, decisions, chat);
    target.planSettings();
    const steps = [...target.finish(), ...rules.steps];

    // A rule that is written asked the target for what it needs then, all others need what they need today.
    const written = new Set(rules.steps.filter((step) => step.kind === "rule").map((step) => step.key));
    const needed = new Set([...present].filter(([key]) => !written.has(key) && !removed.has(`rule:${key}`)).flatMap(([, rule]) => rule.needs));
    const isNeeded = (id: string): boolean => needed.has(id) || target.isAskedFor(id);
    const staying = [...removed].filter(([id, { kind, key, swapped }]) => {
      if (kind !== "rule") return isNeeded(id);
      const rule = present.get(key);
      // An event type that had a rule „Sonst“ before must not end up without one.
      return rule?.isFallback === true && (swapped !== undefined || replaced.has(rule.type)) && !rules.fallbacks.has(rule.type);
    });
    // Missing already, but something that comes back brings it along.
    // Only counts once everything else is settled, because what asks for it may not come back in the end.
    const back = staying.length > 0 ? [] : [...gone].filter(([id]) => target.isAskedFor(id) &&
      target.elements.some((element) => `${element.kind}:${element.key}` === id && element.status !== "impossible"));
    for (const [id, element] of [...staying, ...back]) {
      const { seq, kind, name, swapped } = element;
      removed.delete(id);
      gone.delete(id);
      putBack(selection.groups, element);
      if (!swapped) kept.push({ seq, kind, name, reason: "in_use" });
    }
    if (staying.length > 0 || back.some(([, element]) => hasSelectedState(element))) continue;

    for (const { swapped, seqs, name } of removed.values()) if (swapped) target.elements.push({ kind: "rule", key: swapped.key, name,
      status: "full", issues: [], removed: true, source_seqs: seqs });
    const reserved = [...removed, ...gone].filter(([id, element]) => element.wasReserved && !isNeeded(id)).map(([, element]) => element.key).sort();
    return { target, rules, steps, removed, kept, reserved };
  }
}

/**
 * Groups what was chosen. What an import created is no loss, so it is not named; if it is to be removed (`imports`), it is
 * `created`.
 */
function select(elements: readonly HistoryElement[], exclude: ReadonlyArray<{ seq: number; kind: string; key: string }>,
  imports: readonly number[]): { groups: Map<string, Map<string, HistoryElement[]>>; excluded: Set<string>;
    created: Map<string, Map<string, HistoryElement[]>> } {
  const out = new Set(exclude.map(({ seq, kind, key }) => JSON.stringify([seq, kind, key])));
  const groups = new Map<string, Map<string, HistoryElement[]>>();
  const created = new Map<string, Map<string, HistoryElement[]>>();
  const excluded = new Set<string>();
  for (const element of elements) {
    if (out.has(JSON.stringify([element.seq, element.kind, element.key]))) {
      excluded.add(`${element.kind}:${element.key}`);
      continue;
    }
    const isCreated = element.action === "import" && element.stateVersion === null;
    if (isCreated && !imports.includes(element.seq)) continue;
    const all = isCreated ? created : groups;
    const group = all.get(element.kind) ?? new Map<string, HistoryElement[]>();
    all.set(element.kind, group.set(element.key, [...group.get(element.key) ?? [], element]));
  }
  // Another selected entry can bring back what is excluded from this one.
  for (const [kind, keys] of groups) for (const key of keys.keys()) excluded.delete(`${kind}:${key}`);
  return { groups, excluded, created };
}

/** What did not go smoothly is named first, then what comes along unasked. The order stays. */
export function cutElements(elements: RestoreElement[]): Pick<RestorePlan, "elements" | "elements_omitted"> {
  if (elements.length <= RESTORE_PLAN_ELEMENTS) return { elements };
  const importance = (element: RestoreElement): number => element.status !== "full" || element.overwrites || element.removed ? 0 : element.required ? 1 : 2;
  const named = new Set([...elements].sort((a, b) => importance(a) - importance(b)).slice(0, RESTORE_PLAN_ELEMENTS));
  return { elements: elements.filter((element) => named.has(element)), elements_omitted: elements.length - named.size };
}

/** Always names at least one, so that whoever decides rule by rule gets on. */
export function cutRelated(related: RelatedRule[]): Pick<RestorePlan, "related" | "related_omitted"> {
  const encoder = new TextEncoder();
  const isOpen = (rule: RelatedRule): number => Number(rule.mode === null || rule.choices === null && rule.mode === "insert");
  let bytes = 0;
  const named = new Set<RelatedRule>();
  for (const rule of [...related].sort((a, b) => isOpen(b) - isOpen(a))) {
    bytes += encoder.encode(JSON.stringify(rule)).byteLength;
    if (named.size > 0 && bytes > RESTORE_PLAN_RELATED_BYTES) break;
    named.add(rule);
  }
  return named.size === related.length ? { related }
    : { related: related.filter((rule) => named.has(rule)), related_omitted: related.length - named.size };
}

function cutKept(removal: ImportRemoval): ImportRemoval {
  const { kept } = removal;
  return kept.length <= RESTORE_PLAN_KEPT ? removal
    : { ...removal, kept: kept.slice(0, RESTORE_PLAN_KEPT), kept_omitted: kept.length - RESTORE_PLAN_KEPT };
}
