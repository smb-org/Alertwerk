import { Glyph } from "../event-log/icons";
import { Icon } from "../shell/icons";
import type { BranchKind } from "./rule-line";

/** Das Zeichen am Ende eines Abzweigs; „Nichts“ ist ein Prellbock. */
export function BranchMark({ kind }: { kind: BranchKind }) {
  if (kind === "none") return <span className="branch-buffer" aria-hidden="true" />;
  return <span className="branch-mark" aria-hidden="true">
    {kind === "alert" ? <Glyph name="test" size={12} /> : kind === "topfi" ? <Icon name="alerts" size={12} />
      : <Icon name={kind === "counter" ? "material" : "rules"} size={12} />}
  </span>;
}
