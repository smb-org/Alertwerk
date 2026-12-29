import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { ApiError } from "../../src/dashboard/data/api";
import { giftTestFields } from "../../src/dashboard/rules/gift-rules-ui";
import {
  effectiveTestPerson, personCheckFields, personSendTest, personTestError, testPeople
} from "../../src/dashboard/rules/rule-test-person";
import { NO_TEST_INPUT, ruleTestValues } from "../../src/dashboard/rules/rule-test-values";
import { RuleTestPanel } from "../../src/dashboard/rules/RuleTestPanel";
import type { PersonalMediaPerson } from "../../src/shared/personal-media";
import type { Rule, RuleCondition } from "../../src/shared/types";

const anna: PersonalMediaPerson = { user_id: "1001", login: "person_a", display_name: "Person_A", media_ids: [1] };
const ben: PersonalMediaPerson = { user_id: "1002", login: "person_b", display_name: "Person_B", media_ids: [] };

function rule(all: RuleCondition[]): Rule {
  return { event_type: "alertwerk.sub", conditions: { v: 1, all } } as unknown as Rule;
}

const table: RuleCondition = { field: "twitch.user_id", op: "personal_media", value: { people: [anna, ben] } };

describe("people of a rule test", () => {
  it("offers the rows of the table and none without one", () => {
    expect(testPeople(rule([{ field: "ctx.sub_months", op: "gte", value: 3 }, table]))).toEqual([anna, ben]);
    expect(testPeople(rule([{ field: "ctx.sub_months", op: "gte", value: 3 }]))).toEqual([]);
    expect(testPeople(undefined)).toEqual([]);
  });

  it("takes the chosen person while they are in the table, else the first row", () => {
    expect(effectiveTestPerson([anna, ben], "1002")).toBe(ben);
    expect(effectiveTestPerson([anna, ben], "1009")).toBe(anna);
    expect(effectiveTestPerson([anna, ben], null)).toBe(anna);
    expect(effectiveTestPerson([], "1002")).toBeNull();
  });
});

describe("test values of the chosen person", () => {
  const fields = { "ctx.sub_months": 3 };

  it("gives a check the ID and the names, so that the table matches", () => {
    expect(personCheckFields(fields, ben))
      .toEqual({ "ctx.sub_months": 3, user_id: "1002", user_login: "person_b", user_name: "Person_B" });
  });

  it("sends a test the names as fields and the ID only as force_person_id", () => {
    // Eine Bedingung auf die Nutzer-ID füllt `user_id` schon vorher; die echte ID bleibt trotzdem draußen.
    expect(personSendTest({ ...fields, user_id: "1002" }, ben)).toEqual({
      fields: { "ctx.sub_months": 3, user_login: "person_b", user_name: "Person_B" },
      body: { force_person_id: "1002" }
    });
  });

  it("changes nothing without a table", () => {
    expect(personCheckFields(fields, null)).toBe(fields);
    const sent = personSendTest(fields, null);
    expect(sent.fields).toBe(fields);
    expect(sent.body).toEqual({});
  });

  it("survives the filter of a gift test", () => {
    expect(giftTestFields(personCheckFields(fields, anna)))
      .toEqual({ user_id: "1001", user_login: "person_a", user_name: "Person_A" });
    expect(giftTestFields(personSendTest(fields, anna).fields))
      .toEqual({ user_login: "person_a", user_name: "Person_A" });
  });
});

describe("error of a test with a person", () => {
  const invalid = (field: string, code: string) =>
    new ApiError(400, "validation_failed", { error: "validation_failed", fields: [{ field, code }] });

  it("says that the person is not in the stored table", () => {
    expect(personTestError(invalid("force_person_id", "not_in_table")))
      .toBe("Diese Person steht nicht in der gespeicherten Tabelle. Speichere die Regel und teste erneut.");
  });

  it("leaves every other error to the caller", () => {
    expect(personTestError(invalid("force_rule_id", "event_type"))).toBeNull();
    expect(personTestError(invalid("force_person_id", "member"))).toBeNull();
    expect(personTestError(new ApiError(409, "channel_suspended"))).toBeNull();
    expect(personTestError(new Error("not_in_table"))).toBeNull();
    expect(personTestError(undefined)).toBeNull();
  });
});

describe("rule test panel", () => {
  afterEach(cleanup);

  const test = ruleTestValues(rule([]), [], NO_TEST_INPUT, { gift: false, person: null });

  function panel(extra: Partial<Parameters<typeof RuleTestPanel>[0]> = {}) {
    const view = render(<RuleTestPanel target="Regel" pane="edit" who="Mara" facts={["Stufe 1"]} preview={null} lists={[]}
      forceValue="" forceChoices={[]} onForceChoice={() => {}} includesGifts={false} giftTest={false}
      onTestAs={() => {}} sideEffects={false} runActions={false} onRunActions={() => {}} dirty={false} confirmed checkable loaded
      busy={false} testReady testing={false} onCheck={async () => {}} onSend={async () => {}} people={[]} personId={null}
      onPerson={() => {}} ruleKey="1" test={test} input={NO_TEST_INPUT} onInput={() => {}} onReset={() => {}} {...extra} />);
    fireEvent.click(view.getByRole("button", { name: "Testwerte einstellen" }));
    return view;
  }

  const select = (container: HTMLElement) =>
    container.querySelector("[data-test-person]") as unknown as HTMLSelectElement | null;

  it("shows nothing new without people", () => {
    expect(select(panel().container)).toBeNull();
  });

  it("offers the people by display name above the variant, preset to the first row", () => {
    const view = panel({ people: [anna, ben] });
    const field = view.getByRole("combobox", { name: /^Person/u }) as unknown as HTMLSelectElement;
    expect(field).toBe(select(view.container));
    expect(field.value).toBe("1001");
    expect([...field.options].map((option) => option.textContent)).toEqual(["Person_A", "Person_B"]);
    const forced = view.getByRole("combobox", { name: "Variante" });
    expect(field.compareDocumentPosition(forced) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("shows the first row when the chosen person left the table", () => {
    expect(select(panel({ people: [anna, ben], personId: "1009" }).container)!.value).toBe("1001");
  });

  it("reports the chosen person", () => {
    const onPerson = vi.fn();
    const view = panel({ people: [anna, ben], personId: "1001", onPerson });
    fireEvent.change(select(view.container)!, { target: { value: "1002" } });
    expect(onPerson).toHaveBeenCalledExactlyOnceWith("1002");
  });

  it("opens the same window from the text", () => {
    const view = panel();
    fireEvent.submit(view.container.querySelector("dialog form")!);
    expect(view.queryByRole("dialog")).toBeNull();
    fireEvent.click(view.getByRole("button", { name: "Test Regel: Mara · Stufe 1" }));
    expect(view.getByRole("dialog")).toBeInTheDocument();
  });
});
