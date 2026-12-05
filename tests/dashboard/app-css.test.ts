import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

const css = readFileSync("src/dashboard/styles/app.css", "utf8");

describe("dashboard mobile styles", () => {
  it("places template text and placeholder controls in the webhook content column", () => {
    expect(css).toMatch(/\.satz-extra-row>\.satz-select:not\(:first-child\),\.satz-extra-row>\.satz-control,\.satz-extra-row>\.satz-template-field\{grid-column:1\}/u);
  });
});
