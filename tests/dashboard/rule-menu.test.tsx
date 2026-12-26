import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { RuleMenu } from "../../src/dashboard/rules/RuleMenu";

describe("rule menu", () => {
  it("keeps the focus while a menu button is pressed, so Safari does not close it before the click", () => {
    render(<RuleMenu label="Aktionen"><button type="button">Regel löschen</button></RuleMenu>);
    expect(fireEvent.mouseDown(screen.getByText("Regel löschen"))).toBe(false);
  });
});
