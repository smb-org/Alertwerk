import { useState, type ComponentProps } from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TestValuesButton } from "../../src/dashboard/live/TestValuesButton";
import { TestValuesDialog } from "../../src/dashboard/live/TestValuesDialog";

HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) { this.open = true; };

type Props = Partial<ComponentProps<typeof TestValuesDialog>> & { type: string; start?: Record<string, string> };

function Host({ start = {}, onChange, onClose, ...props }: Props) {
  const [values, setValues] = useState(start);
  const [open, setOpen] = useState(false);
  return <>
    <TestValuesButton label="Testwerte öffnen" onClick={() => setOpen(true)} />
    {open && <TestValuesDialog {...props} values={values}
      onChange={(next) => { setValues(next); onChange?.(next); }}
      onClose={() => { setOpen(false); onClose?.(); }} />}
  </>;
}

function show(props: Props) {
  render(<Host {...props} />);
  const trigger = screen.getByRole("button", { name: "Testwerte öffnen" });
  trigger.focus();
  fireEvent.click(trigger);
  return { trigger, dialog: screen.getByRole("dialog") };
}

const range = (label: RegExp) => screen.getByRole("slider", { name: label }) as HTMLInputElement;
const select = () => screen.getByRole("combobox", { name: /Stufe/u });
const options = () => within(select()).getAllByRole("option").map((option) => option.textContent);

afterEach(cleanup);

describe("Testwerte-Fenster ohne Senden", () => {
  it("has reset and done, no send and no checkbox", () => {
    show({ type: "channel.raid" });
    expect(screen.getByRole("button", { name: "Zurücksetzen" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Fertig" })).toHaveAttribute("type", "submit");
    expect(screen.queryByRole("button", { name: "Test senden" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Abbrechen" })).not.toBeInTheDocument();
    expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
  });

  it("applies changes at once, resets them and stays open", () => {
    const onChange = vi.fn();
    show({ type: "channel.raid", onChange });
    fireEvent.change(screen.getByRole("textbox", { name: "Name" }), { target: { value: "Kim" } });
    expect(onChange).toHaveBeenLastCalledWith({ from_broadcaster_user_name: "Kim" });
    fireEvent.click(screen.getByRole("button", { name: "Zurücksetzen" }));
    expect(onChange).toHaveBeenLastCalledWith({});
    expect(screen.getByRole("textbox", { name: "Name" })).toHaveValue("");
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("closes on submit and on Escape and gives the focus back", () => {
    const onClose = vi.fn();
    const { trigger, dialog } = show({ type: "channel.raid", onClose });
    screen.getByRole("textbox", { name: "Name" }).focus();
    fireEvent.submit(dialog.querySelector("form")!);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    fireEvent.click(trigger);
    fireEvent(screen.getByRole("dialog"), new Event("cancel", { cancelable: true }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("closes on „Zurück“ of the browser with the current callback", () => {
    const [first, current] = [vi.fn(), vi.fn()];
    const dialog = (onClose: () => void) => <TestValuesDialog type="channel.raid" values={{}} onChange={vi.fn()} onClose={onClose} />;
    const view = render(dialog(first));
    view.rerender(dialog(current));
    fireEvent.popState(window);
    expect(first).not.toHaveBeenCalled();
    expect(current).toHaveBeenCalledOnce();
    view.unmount();
    fireEvent.popState(window);
    expect(current).toHaveBeenCalledOnce();
  });

  it("gives the focus back after „Zurück“ only when the view is still shown", () => {
    for (const hidden of [false, true]) {
      const { trigger } = show({ type: "channel.raid" });
      screen.getByRole("textbox", { name: "Name" }).focus();
      trigger.parentElement!.hidden = hidden;
      fireEvent.popState(window);
      expect(document.querySelector("dialog")).toBeNull();
      expect(document.activeElement === trigger, String(hidden)).toBe(!hidden);
      cleanup();
    }
  });

  it("keeps typed keys away from the page behind", () => {
    const onKeyDown = vi.fn();
    render(<div onKeyDown={onKeyDown}><TestValuesDialog type="channel.raid" values={{}} onChange={vi.fn()} onClose={vi.fn()} /></div>);
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Name" }), { key: "Escape" });
    expect(onKeyDown).not.toHaveBeenCalled();
  });

  it("leaves the reset to the caller when asked", () => {
    const onChange = vi.fn();
    const onReset = vi.fn();
    show({ type: "channel.raid", onChange, onReset });
    fireEvent.click(screen.getByRole("button", { name: "Zurücksetzen" }));
    expect(onReset).toHaveBeenCalledOnce();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("shows extra controls above the fields and leaves hidden ones out", () => {
    show({ type: "channel.subscription.message", hidden: ["user_name"], children: <p>Wahl</p> });
    expect(screen.queryByRole("textbox", { name: "Name" })).not.toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Nachricht" })).toBeInTheDocument();
    expect(screen.getByText("Wahl").previousElementSibling?.tagName).toBe("H2");
  });
});

describe("Vorgaben von außen", () => {
  it("shows them as placeholder and slider number", () => {
    show({ type: "channel.raid", defaults: { from_broadcaster_user_name: "Kim", viewers: 42 } });
    expect(screen.getByRole("textbox", { name: "Name" })).toHaveAttribute("placeholder", "Kim");
    expect(range(/Zuschauer/u).value).toBe("42");
    expect(range(/Zuschauer/u).max).toBe("500");
  });

  it("grows the limit instead of capping", () => {
    show({ type: "channel.raid", defaults: { viewers: 5001 } });
    expect(range(/Zuschauer/u).max).toBe("5001");
    expect(range(/Zuschauer/u).value).toBe("5001");
    fireEvent.change(range(/Zuschauer/u), { target: { value: "20" } });
    expect(range(/Zuschauer/u).max).toBe("5001");
    expect(range(/Zuschauer/u).value).toBe("20");
  });

  it("grows the lower limit and keeps an own value beyond the range", () => {
    show({ type: "channel.raid", defaults: { viewers: 0 }, start: { viewers: "900" } });
    expect(range(/Zuschauer/u).min).toBe("0");
    expect(range(/Zuschauer/u).max).toBe("900");
    expect(range(/Zuschauer/u).value).toBe("900");
  });

  it("does not round a preset between two steps", () => {
    show({ type: "channel.channel_points_custom_reward_redemption.add", defaults: { "reward.cost": 150 } });
    expect(range(/Punkte/u).step).toBe("1");
    expect(range(/Punkte/u).value).toBe("150");
  });

  it("keeps the step for a preset on it", () => {
    show({ type: "channel.channel_points_custom_reward_redemption.add", defaults: { "reward.cost": 20_000 } });
    expect(range(/Punkte/u).step).toBe("100");
    expect(range(/Punkte/u).max).toBe("20000");
  });

  it("keeps the limit it opened with while an own value gets smaller", () => {
    show({ type: "channel.raid", start: { viewers: "900" } });
    fireEvent.change(range(/Zuschauer/u), { target: { value: "20" } });
    expect(range(/Zuschauer/u).max).toBe("900");
    fireEvent.click(screen.getByRole("button", { name: "Zurücksetzen" }));
    expect(range(/Zuschauer/u).max).toBe("900");
    expect(range(/Zuschauer/u).value).toBe("5");
  });

  it("keeps the finer step it opened with", () => {
    show({ type: "channel.channel_points_custom_reward_redemption.add", start: { "reward.cost": "150" } });
    expect(range(/Punkte/u).step).toBe("1");
    fireEvent.change(range(/Punkte/u), { target: { value: "300" } });
    expect(range(/Punkte/u).step).toBe("1");
  });

  it("reaches round values from a preset below the lower limit", () => {
    show({ type: "channel.channel_points_custom_reward_redemption.add", defaults: { "reward.cost": 50 } });
    expect(range(/Punkte/u)).toMatchObject({ min: "50", step: "1", value: "50" });
    cleanup();
    show({ type: "channel.channel_points_custom_reward_redemption.add", defaults: { "reward.cost": 0 } });
    expect(range(/Punkte/u)).toMatchObject({ min: "0", step: "100", value: "0" });
  });

  it("falls back to the sample event for an empty or invalid preset", () => {
    for (const preset of [Number.NaN, "", null, "abc"]) {
      show({ type: "channel.raid", defaults: { viewers: preset } });
      expect(range(/Zuschauer/u), String(preset)).toMatchObject({ min: "1", max: "500", value: "5" });
      cleanup();
    }
    show({ type: "channel.raid", defaults: { from_broadcaster_user_name: "" } });
    expect(screen.getByRole("textbox", { name: "Name" })).toHaveAttribute("placeholder", "Raider42");
  });

  it("names the preset tier and keeps tier 1 selectable", () => {
    const onChange = vi.fn();
    show({ type: "channel.subscribe", defaults: { tier: "2000" }, onChange });
    expect(options()).toEqual(["Stufe 2 (Vorgabe)", "Stufe 1", "Stufe 3"]);
    expect(select()).toHaveValue("");
    fireEvent.change(select(), { target: { value: "1000" } });
    expect(onChange).toHaveBeenLastCalledWith({ tier: "1000" });
    expect(select()).toHaveValue("1000");
  });

  it("shows an own tier equal to the preset as the preset", () => {
    show({ type: "channel.subscribe", defaults: { tier: "3000" }, start: { tier: "3000" } });
    expect(select()).toHaveValue("");
    expect(options()[0]).toBe("Stufe 3 (Vorgabe)");
  });
});

describe("Beschenkter bei verschenkten Subs", () => {
  const field = () => screen.getByRole("textbox", { name: /Beschenkter/u });

  it("works for one sub only, says why, and keeps the typed name", () => {
    show({ type: "channel.subscription.gift" });
    expect(field()).toBeEnabled();
    // Der Hinweis steht immer da: Erschiene er erst beim Ziehen, verschöbe er den Regler unter dem Zeiger.
    expect(screen.getByText("Nur bei genau einem verschenkten Sub")).toBeInTheDocument();
    expect(field()).toHaveAttribute("maxlength", "25");
    fireEvent.change(field(), { target: { value: "Kim" } });
    fireEvent.change(range(/Anzahl Subs/u), { target: { value: "3" } });
    expect(field()).toBeDisabled();
    expect(field()).toHaveValue("Kim");
    expect(screen.getByText("Nur bei genau einem verschenkten Sub")).toBeInTheDocument();
    fireEvent.change(range(/Anzahl Subs/u), { target: { value: "1" } });
    expect(field()).toBeEnabled();
  });

  it("stays usable while the derived amount is unfinished", () => {
    show({ type: "channel.subscription.gift", defaults: { total: Number.NaN } });
    expect(range(/Anzahl Subs/u)).toHaveValue("1");
    expect(field()).toBeEnabled();
  });

  it("follows a derived amount", () => {
    show({ type: "channel.subscription.gift", defaults: { total: 5 } });
    expect(field()).toBeDisabled();
  });
});
