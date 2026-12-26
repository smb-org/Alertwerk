import { useQuery } from "@tanstack/react-query";
import type { Rule } from "../../shared/types";
import { request } from "../data/api";
import { keys } from "../data/keys";
import { lineName } from "../rules/rule-line";
import type { JumpTarget } from "../shell/jump";
import { ruleLineOf, ruleOfEvent } from "./rule-of";

/** Die Wege von einem Ereignis zu seinen Regeln. Gespeichert wird dabei nichts. */
export function RuleLinks({ channelId, type, event, admin, className, onJump }: {
  channelId: string; type: unknown; event: Record<string, unknown>; admin: boolean; className: string; onJump: (target: JumpTarget) => void;
}) {
  const id = typeof event.rule_id === "number" ? event.rule_id : null;
  const rules = useQuery({
    queryKey: keys.rules(channelId),
    queryFn: ({ signal }) => request<{ rules: Rule[] }>(`/api/c/${encodeURIComponent(channelId)}/rules`, { signal }),
    enabled: id !== null
  });
  const line = ruleLineOf(type, admin);
  const match = rules.data && line ? ruleOfEvent(rules.data.rules, line, event) : undefined;
  return <>
    {id !== null && line && (!match
      ? <button type="button" className={className} disabled={!rules.isError}
        onClick={() => { void rules.refetch(); }}>{rules.isError ? "Regeln erneut laden" : "Zur Regel"}</button>
      : match.rule ? <>
        <button type="button" className={className} title={match.rule.name}
          onClick={() => onJump({ kind: "rule", ruleId: match.rule.id })}>Zur Regel</button>
        {match.state === "changed" && <span className="rule-gone">Seitdem geändert</span>}
      </> : <span className="rule-gone">{match.state === "gone" ? "Regel gelöscht" : "Regel nicht eindeutig"}</span>)}
    {line && <button type="button" className={className}
      onClick={() => onJump({ kind: "newRule", eventType: line })}>Neue Regel für {lineName(line)}</button>}
  </>;
}
