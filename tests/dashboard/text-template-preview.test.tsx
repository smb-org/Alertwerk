import { expect, it } from "vitest";
import { render } from "@testing-library/react";
import { TextTemplateEditor } from "../../src/dashboard/rules/TextTemplateEditor";
import type { RuleCondition } from "../../src/shared/types";

it("previews a text with the event fields of the rule test for both sub types", () => {
  const preview = (condition: RuleCondition) => {
    const view = render(<TextTemplateEditor eventType="alertwerk.sub" conditions={{ v: 1, all: [condition] }}
      value="{name} [{months}|{duration_months}]" onChange={() => undefined} />);
    const text = view.container.querySelector("[data-text-preview]")?.textContent;
    view.unmount();
    return text;
  };
  expect(preview({ field: "twitch.is_gift", op: "eq", value: true })).toBe("Mara [|1]");
  expect(preview({ field: "twitch.duration_months", op: "eq", value: 3 })).toBe("Mara [6|3]");
});
