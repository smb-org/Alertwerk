import { useQuery } from "@tanstack/react-query";
import type { Rule } from "../../shared/types";
import { request } from "../data/api";
import { keys } from "../data/keys";
import { lineName } from "../rules/rule-line";
import type { JumpTarget } from "../shell/jump";
import { ruleLineOf, ruleOfEvent } from "./rule-of";

/** Die Wege von einem Ereignis zu seinen Regeln. Gespeichert wird dabei nichts. */
export function RuleLinks({ channelId, type, ruleId, admin, className, onJump }: {
  channelId: string; type: unknown; ruleId: unknown; admin: boolean; className: string; onJump: (target: JumpTarget) => void;
}) {
  const id = typeof ruleId === "number" ? ruleId : null;
  const rules = useQuery({
    queryKey: keys.rules(channelId),
    queryFn: ({ signal }) => request<{ rules: Rule[] }>(`/api/c/${encodeURIComponent(channelId)}/rules`, { signal }),
    enabled: id !== null
  });
  const line = ruleLineOf(type, admin);
  const rule = ruleOfEvent(rules.data?.rules, line, id);
  return <>
    {id !== null && line && (!rules.data
      ? <button type="button" className={className} disabled={!rules.isError}
        onClick={() => { void rules.refetch(); }}>{rules.isError ? "Regeln erneut laden" : "Zur Regel"}</button>
      : rule ? <button type="button" className={className} title={rule.name}
        onClick={() => onJump({ kind: "rule", ruleId: rule.id })}>Zur Regel</button>
      : <span className="rule-gone">Die Regel wurde gelöscht.</span>)}
    {line && <button type="button" className={className}
      onClick={() => onJump({ kind: "newRule", eventType: line })}>Neue Regel für {lineName(line)}</button>}
  </>;
}
