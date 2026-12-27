import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { CloseButton } from "../../src/dashboard/shell/close-details";
import { toast } from "../../src/dashboard/shell/toast";
import { Toasts } from "../../src/dashboard/shell/Toasts";

describe("floating windows", () => {
  afterEach(cleanup);
  const setup = () => {
    render(<>
      <button type="button">daneben</button>
      <div data-window-scope>
        <details open><summary>Auslöser</summary><div className="float">
          <CloseButton />
          <select aria-label="Auswahl"><option>eins</option></select>
          <p>innen</p>
        </div></details>
        <button type="button">gehört dazu</button>
      </div>
      <details open data-testid="plain"><summary>ohne Fenster</summary><p>Text</p></details>
    </>);
    return screen.getByText("Auslöser").closest("details")!;
  };

  it("stays open for clicks on its content, its trigger, a select and its scope", () => {
    const window = setup();
    for (const target of [screen.getByText("innen"), screen.getByText("Auslöser"), screen.getByLabelText("Auswahl"),
      screen.getByText("gehört dazu")]) fireEvent.pointerDown(target);
    expect(window.open).toBe(true);
  });

  it("closes on a click beside it, lets the click through and leaves other details alone", () => {
    const window = setup();
    expect(fireEvent.pointerDown(screen.getByText("daneben"))).toBe(true);
    expect(window.open).toBe(false);
    expect(screen.getByTestId<HTMLDetailsElement>("plain").open).toBe(true);
  });

  it("closes by its button and returns the focus to the trigger", () => {
    const window = setup();
    fireEvent.click(screen.getByRole("button", { name: "Schließen" }));
    expect(window.open).toBe(false);
    expect(document.activeElement).toBe(screen.getByText("Auslöser"));
  });
});

describe("message kinds", () => {
  it("marks success, hint and error by kind and symbol; only the error interrupts", () => {
    const { container } = render(<Toasts />);
    const region = container.querySelector<HTMLElement>("[data-toast]")!;
    const symbols = new Set<string>();
    for (const [kind, role] of [["status", "status"], ["hint", "status"], ["error", "alert"]] as const) {
      act(() => toast("Meldung", kind));
      expect(region.dataset.kind).toBe(kind);
      expect(region.getAttribute("role")).toBe(role);
      symbols.add(region.querySelector("svg")!.innerHTML);
    }
    expect(symbols.size).toBe(3);
  });
});
