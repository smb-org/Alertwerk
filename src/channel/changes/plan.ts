import type { ChatSlotState, RestorePlan } from "../../shared/changes";
import { elementsOf, entriesExist, readRestoreRequest, type HistoryElement } from "./history";
import { planRules } from "./plan-rules";
import { contentPrint } from "./print";
import { inOrder, type RestoreStep } from "./steps";
import { buildTargetState, type RestoreContext, type RestoreSelection } from "./target";

export type { RestoreContext } from "./target";

/** The kinds that can come back, in the order of the answer. */
const RESTORABLE: readonly string[] = ["alert", "rule", "rule_order", "list", "list_members", "counter", "media", "settings"];

export type PlannedRestore =
  | { ok: true; plan: RestorePlan; steps: RestoreStep[] }
  | { ok: false; status: 400 | 404; error: "invalid_restore_request" | "change_not_found" };

/**
 * What a restore would do: the answer for the user, and the steps that do exactly that. It only reads and never waits, so
 * within a transaction the steps fit the state they are applied to. Apply them only if `plan.applicable` is true and
 * `plan.plan_id` is the one the user has seen.
 *
 * `plan_id` covers the request, the answer, the steps with all future ids, and the current print of every element that the
 * result depends on. The running value of a counter is in none of them: it moves with every event, and `CounterValue` says
 * how the value follows from the one at the moment of applying. The state of the chat slot is only part of it if a rule for
 * chat comes back.
 */
export function planRestore(ctx: Omit<RestoreContext, "now">, request: unknown, chat: ChatSlotState, now: number): PlannedRestore {
  const input = readRestoreRequest(request);
  if (!input) return { ok: false, status: 400, error: "invalid_restore_request" };
  const context: RestoreContext = { ...ctx, now };
  if (!entriesExist(context, input.seqs)) return { ok: false, status: 404, error: "change_not_found" };

  const selection = select(elementsOf(context, input.seqs), input.exclude);
  const target = buildTargetState(context, selection);
  for (const [kind, elements] of selection.groups) {
    if (!RESTORABLE.includes(kind)) for (const changes of elements.values()) target.refuse(changes, "not_restorable");
  }
  const rules = planRules(context, target, selection, input.rules, chat);
  target.planSettings();
  const steps = inOrder([...target.finish(), ...rules.steps]);

  const elements = [...target.elements].sort((a, b) => rank(a.kind) - rank(b.kind));
  const count = (status: string): number => elements.filter((element) => element.status === status).length;
  const isOverLimit = elements.some((element) => element.issues.some((issue) => issue.code === "limit_reached"));
  const plan = {
    elements, related: rules.related, counts: { full: count("full"), limited: count("limited"), impossible: count("impossible") },
    needs_choice: rules.needsChoice, applicable: steps.length > 0 && !rules.needsChoice && !isOverLimit,
    needs_chat_slot: steps.some((step) => step.kind === "rule" && step.needs_chat_slot)
  };
  const planId = contentPrint({ input, plan, steps, prints: target.prints, chat: rules.usesChat ? chat : null });
  return { ok: true, plan: { plan_id: planId, ...plan }, steps };
}

function rank(kind: string): number {
  const index = RESTORABLE.indexOf(kind);
  return index < 0 ? RESTORABLE.length : index;
}

/** Groups what was chosen. What an import created is no loss, so it is not named; removing it is another step. */
function select(elements: readonly HistoryElement[],
  exclude: ReadonlyArray<{ seq: number; kind: string; key: string }>): RestoreSelection {
  const out = new Set(exclude.map(({ seq, kind, key }) => JSON.stringify([seq, kind, key])));
  const groups = new Map<string, Map<string, HistoryElement[]>>();
  const excluded = new Set<string>();
  for (const element of elements) {
    if (out.has(JSON.stringify([element.seq, element.kind, element.key]))) {
      excluded.add(`${element.kind}:${element.key}`);
      continue;
    }
    if (element.action === "import" && element.stateVersion === null) continue;
    const group = groups.get(element.kind) ?? new Map<string, HistoryElement[]>();
    groups.set(element.kind, group.set(element.key, [...group.get(element.key) ?? [], element]));
  }
  // Another selected entry can bring back what is excluded from this one.
  for (const [kind, keys] of groups) for (const key of keys.keys()) excluded.delete(`${kind}:${key}`);
  return { groups, excluded };
}
