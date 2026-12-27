import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { keys } from "../../src/dashboard/data/keys";
import { AlertDeleteDialog } from "../../src/dashboard/editor/AlertDeleteDialog";
import type { EditorAlert } from "../../src/dashboard/editor/preview";
import { ApiError } from "../../src/dashboard/data/api";

const alert = { id: 1, record_id: "a", name: "Standard", revision: 2 } as EditorAlert;
const other = { id: 2, record_id: "b", name: "Anderer", revision: 1 } as EditorAlert;
const rule = (id: number, extra: Record<string, unknown> = {}) => ({ id, record_id: `r${String(id)}`, revision: 3,
  event_type: "channel.follow", name: "Sonst", enabled: true, topfi_fallback: false, ...extra });

beforeAll(() => {
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) { this.open = true; };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) { this.open = false; };
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function open(usage: { alert?: unknown; rules?: unknown[]; events?: unknown[] }, alerts: EditorAlert[] = [alert, other],
  onDelete = vi.fn(async () => undefined)) {
  const fetcher = vi.fn(async () => Response.json({ alert: usage.alert ?? { id: 1, revision: 2, record_id: "a" },
    rules: usage.rules ?? [], events: usage.events ?? [] }));
  vi.stubGlobal("fetch", fetcher);
  render(<QueryClientProvider client={new QueryClient()}>
    <AlertDeleteDialog channelId="kanal" alert={alert} alerts={alerts} onDelete={onDelete} onClose={() => undefined} />
  </QueryClientProvider>);
  return { onDelete, fetcher };
}

const confirmButton = () => screen.getByRole("button", { name: "Löschen" });

describe("Löschdialog für Alerts", () => {
  it("lists every rule with event and name and applies one choice with per rule exceptions", async () => {
    const { onDelete } = open({ rules: [rule(5), rule(6, { event_type: "channel.raid", name: "Groß", enabled: false })] });
    expect(await screen.findByText("Neuer Follower: Sonst")).toBeInTheDocument();
    expect(screen.getByText("ausgeschaltet")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/In allen 2 Regeln/u), { target: { value: "b" } });
    fireEvent.change(screen.getByRole("combobox", { name: "Raid: Groß" }), { target: { value: "none" } });
    fireEvent.click(confirmButton());
    await waitFor(() => expect(onDelete).toHaveBeenCalledWith({ expected_revision: 2, expected_record_id: "a", rules: [
      { id: 5, expected_revision: 3, expected_record_id: "r5", replacement_alert_id: 2, replacement_expected_record_id: "b" },
      { id: 6, expected_revision: 3, expected_record_id: "r6", replacement_alert_id: null }
    ] }));
  });

  it("says that the alert can be brought back for 90 days and that its media stay", async () => {
    open({});
    expect(await screen.findByText("Keine Regel nutzt diesen Alert.")).toBeInTheDocument();
    expect(document.querySelector("[data-alert-delete-summary]")).toHaveTextContent(
      "Der Alert ist danach 90 Tage unter „Änderungen“ zurückholbar, seine Medien bleiben erhalten.");
    expect(screen.queryByText(/endgültig/u)).not.toBeInTheDocument();
  });

  it("does not delete the alert that took over the number of the chosen one", async () => {
    const { onDelete } = open({ alert: { id: 1, revision: 1, record_id: "z" } });
    expect(await screen.findByText(/inzwischen ersetzt/u)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Löschen" })).toBeNull();
    expect(onDelete).not.toHaveBeenCalled();
  });

  it("says before the confirmation that the alert changed", async () => {
    open({ alert: { id: 1, revision: 3, record_id: "a" } });
    expect(await screen.findByText(/inzwischen geändert/u)).toBeInTheDocument();
    expect(confirmButton()).toBeEnabled();
  });

  it("tells rules of the same name apart and marks the fallback", async () => {
    open({ rules: [rule(5, { name: "Groß", position: 1 }), rule(6, { name: "Groß", position: 2 }),
      rule(7, { name: "", position: 3, is_fallback: true })] });
    expect(await screen.findByRole("combobox", { name: "Neuer Follower, Regel 1: Groß" })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Neuer Follower, Regel 2: Groß" })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Neuer Follower: Sonst" })).toBeInTheDocument();
    expect(screen.getByText("Neuer Follower, Regel 2: Groß")).toBeInTheDocument();
  });

  it.each([["für alle Regeln", /In der Regel stattdessen/u], ["für eine Regel", /^Neuer Follower: Sonst$/u]])(
    "keeps a vanished replacement %s visible and blocks until a new choice", async (_, name) => {
      vi.stubGlobal("fetch", vi.fn(async () => Response.json({ alert: { id: 1, revision: 2, record_id: "a" },
        rules: [rule(5)], events: [] })));
      const onDelete = vi.fn(async () => undefined);
      const client = new QueryClient();
      const view = (alerts: EditorAlert[]) => <QueryClientProvider client={client}>
        <AlertDeleteDialog channelId="kanal" alert={alert} alerts={alerts} onDelete={onDelete} onClose={() => undefined} />
      </QueryClientProvider>;
      const { rerender } = render(view([alert, other]));
      const select = await screen.findByRole("combobox", { name });
      fireEvent.change(select, { target: { value: "b" } });
      rerender(view([alert]));
      expect(select).toHaveDisplayValue("nicht mehr vorhanden");
      expect(confirmButton()).toBeDisabled();
      fireEvent.change(select, { target: { value: "" } });
      expect(confirmButton()).toBeEnabled();
    });

  it("says in the same dialog that a running stream is affected", async () => {
    const client = new QueryClient();
    client.setQueryData(keys.status("kanal"), { live_since: Date.now() - 60_000 });
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ alert: { id: 1, revision: 2, record_id: "a" }, rules: [], events: [] })));
    render(<QueryClientProvider client={client}>
      <AlertDeleteDialog channelId="kanal" alert={alert} alerts={[alert]} onDelete={vi.fn()} onClose={() => undefined} />
    </QueryClientProvider>);
    expect(await screen.findByText(/Das Löschen wirkt sofort im Stream/u)).toBeInTheDocument();
  });

  it("requires a replacement where Topfi speaks", async () => {
    open({ rules: [rule(5, { topfi_fallback: true })] });
    await screen.findByText("Neuer Follower: Sonst");
    expect(confirmButton()).toBeDisabled();
    expect(screen.queryByRole("option", { name: "Nichts abspielen", hidden: false })
      ?.closest("select")).not.toBe(screen.getByRole("combobox", { name: "Neuer Follower: Sonst" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Neuer Follower: Sonst" }), { target: { value: "b" } });
    expect(confirmButton()).toBeEnabled();
  });

  it("stays blocked without another alert where Topfi speaks", async () => {
    open({ rules: [rule(5, { topfi_fallback: true })] }, [alert]);
    expect(await screen.findByText(/Lege erst einen anderen Alert an/u)).toBeInTheDocument();
    expect(confirmButton()).toBeDisabled();
  });

  it("offers a new check instead of deleting while the alert waits or plays", async () => {
    const { fetcher } = open({ events: [{ seq: 1, status: "playing" }] });
    fireEvent.click(await screen.findByRole("button", { name: "Erneut prüfen" }));
    expect(screen.queryByRole("button", { name: "Löschen" })).toBeNull();
    expect(screen.getByRole("alert")).toHaveTextContent("wartet oder läuft");
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
  });

  it("shows the new rules and asks again after usage_changed", async () => {
    const onDelete = vi.fn().mockRejectedValueOnce(new ApiError(409, "usage_changed",
      { rules: [rule(5), rule(7, { name: "Neu" })] }));
    open({ rules: [rule(5)] }, [alert, other], onDelete);
    await screen.findByText("Neuer Follower: Sonst");
    fireEvent.click(confirmButton());
    expect(await screen.findByText("Neuer Follower: Neu")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("bestätige erneut");
    expect(onDelete).toHaveBeenCalledTimes(1);
  });
});
