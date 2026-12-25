import { fireEvent, screen, waitFor } from "@testing-library/react";
import { QueryClient, useQuery } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { ApiError, displayError } from "../../src/dashboard/data/api";
import { keys } from "../../src/dashboard/data/keys";
import { useWrite } from "../../src/dashboard/data/writes";
import { useDraft } from "../../src/dashboard/shell/drafts";
import { Toasts } from "../../src/dashboard/shell/Toasts";
import { renderDashboard } from "./test-utils";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function WriteButton({ label, fn, channelId = "1234", resource = "config" }: {
  label: string; fn: (value: { value: string }) => Promise<{ value: string; revision: number }>;
  channelId?: string; resource?: string;
}) {
  const write = useWrite({ channelId, resource, fn });
  return <button type="button" onClick={() => { void write.run({ value: label }).catch(() => undefined); }}>{label}</button>;
}

describe("displayError", () => {
  it("explains the delete lock", () => {
    expect(displayError(new ApiError(503, "delete_locked")))
      .toBe("Löschen und Entfernen ist vorübergehend gesperrt. Bitte später erneut versuchen.");
  });

  it("explains a full history and a change that could not be recorded", () => {
    expect(displayError(new ApiError(409, "change_history_full"))).toBe("Der Änderungsverlauf ist voll, deshalb wurde nichts " +
      "geändert. Löschen und Entfernen geht wieder, sobald ältere Einträge nach 90 Tagen ablaufen.");
    expect(displayError(new ApiError(500, "change_log_failed"))).toBe("Die Änderung ließ sich nicht im Änderungsverlauf " +
      "festhalten und wurde deshalb nicht ausgeführt. Bitte erneut versuchen.");
  });

  it("says that a medium in the trash is already deleted", () => {
    expect(displayError(new ApiError(409, "media_delete_pending"))).toBe("Das Medium ist bereits gelöscht.");
  });
});

describe("useWrite", () => {
  it("runs only one request when submitted twice while pending", async () => {
    const gate = deferred<{ value: string; revision: number }>();
    const fn = vi.fn(() => gate.promise);
    renderDashboard(<WriteButton label="Save" fn={fn} />);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(fn).toHaveBeenCalledTimes(1));
    gate.resolve({ value: "saved", revision: 2 });
  });

  it("serializes writes from separate hooks for the same resource", async () => {
    const firstGate = deferred<{ value: string; revision: number }>();
    const first = vi.fn(() => firstGate.promise);
    const second = vi.fn(async () => ({ value: "second", revision: 3 }));
    renderDashboard(<>
      <WriteButton label="First" fn={first} />
      <WriteButton label="Second" fn={second} />
    </>);
    fireEvent.click(screen.getByRole("button", { name: "First" }));
    fireEvent.click(screen.getByRole("button", { name: "Second" }));

    await waitFor(() => expect(first).toHaveBeenCalledTimes(1));
    expect(second).not.toHaveBeenCalled();
    firstGate.resolve({ value: "first", revision: 2 });
    await waitFor(() => expect(second).toHaveBeenCalledTimes(1));
  });

  it("ignores a late GET response after a successful write", async () => {
    const lateRead = deferred<{ value: string; revision: number }>();
    const fn = vi.fn(async () => ({ value: "new", revision: 2 }));
    function Reader() {
      const result = useQuery({
        queryKey: keys.channel("1234", "config"),
        queryFn: () => lateRead.promise
      });
      const write = useWrite({ channelId: "1234", resource: "config", fn });
      return <div>
        <output data-testid="value">{result.data?.value ?? "loading"}</output>
        <button type="button" onClick={() => { void write.run({ value: "new" }); }}>Save</button>
      </div>;
    }
    renderDashboard(<Reader />);
    await waitFor(() => expect(screen.getByTestId("value")).toHaveTextContent("loading"));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.getByTestId("value")).toHaveTextContent("new"));
    lateRead.resolve({ value: "old", revision: 1 });

    await waitFor(() => expect(screen.getByTestId("value")).toHaveTextContent("new"));
  });

  it("lets a parallel write run while another write of the resource is pending", async () => {
    const gate = deferred<{ value: string; revision: number }>();
    const slow = vi.fn(() => gate.promise);
    const quick = vi.fn(async () => ({ value: "quick", revision: 3 }));
    function Parallel() {
      const write = useWrite({ channelId: "1234", resource: "media", parallel: true, fn: quick });
      return <button type="button" onClick={() => { void write.run({ value: "Quick" }); }}>Quick</button>;
    }
    renderDashboard(<>
      <WriteButton label="Slow" fn={slow} resource="media" />
      <Parallel />
    </>);
    fireEvent.click(screen.getByRole("button", { name: "Slow" }));
    await waitFor(() => expect(slow).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: "Quick" }));

    await waitFor(() => expect(quick).toHaveBeenCalledTimes(1));
    gate.resolve({ value: "slow", revision: 2 });
  });

  it("reloads the list a failed write cancelled", async () => {
    const reads = [deferred<{ value: string }>(), deferred<{ value: string }>()];
    let read = 0;
    const fn = vi.fn(async () => { throw new ApiError(500, "boom"); });
    function Reader() {
      const result = useQuery({ queryKey: keys.channel("1234", "media"), queryFn: () => reads[read++]!.promise });
      const write = useWrite({ channelId: "1234", resource: "media", fn });
      return <div>
        <output data-testid="value">{result.data?.value ?? "loading"}</output>
        <button type="button" onClick={() => { void write.run({ value: "x" }).catch(() => undefined); }}>Save</button>
      </div>;
    }
    renderDashboard(<Reader />);
    await waitFor(() => expect(read).toBe(1));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => expect(read).toBe(2));
    reads[1]!.resolve({ value: "fresh" });
    await waitFor(() => expect(screen.getByTestId("value")).toHaveTextContent("fresh"));
  });

  it("does not reload after a failed write that cancelled nothing", async () => {
    const fn = vi.fn(async () => { throw new ApiError(500, "boom"); });
    const queryFn = vi.fn(async () => ({ value: "a" }));
    function Reader() {
      const result = useQuery({ queryKey: keys.channel("1234", "media"), queryFn });
      const write = useWrite({ channelId: "1234", resource: "media", fn });
      return <div>
        <output data-testid="value">{result.data?.value ?? "loading"}</output>
        <button type="button" onClick={() => { void write.run({ value: "x" }).catch(() => undefined); }}>Save</button>
      </div>;
    }
    renderDashboard(<Reader />);
    await waitFor(() => expect(screen.getByTestId("value")).toHaveTextContent("a"));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(fn).toHaveBeenCalled());
    await new Promise((done) => setTimeout(done, 50));
    expect(queryFn).toHaveBeenCalledTimes(1);
  });

  it("does not adopt a reload that an earlier failed write started before a later write saved", async () => {
    let server = "old";
    let calls = 0;
    const lateReload = deferred<void>();
    const failGate = deferred<void>();
    const failing = async (): Promise<{ value: string; revision: number }> => {
      await failGate.promise;
      throw new ApiError(500, "boom");
    };
    const saving = async (): Promise<{ value: string; revision: number }> => { server = "new"; return { value: "new", revision: 2 }; };
    function Reader() {
      const result = useQuery({
        queryKey: keys.channel("1234", "media"),
        queryFn: async () => {
          const call = ++calls;
          const seen = server;
          if (call === 1) return new Promise<{ value: string }>(() => undefined);
          if (call === 2) { await lateReload.promise; return { value: seen }; }
          return { value: server };
        }
      });
      const first = useWrite({ channelId: "1234", resource: "media", queue: true, fn: failing });
      const second = useWrite({ channelId: "1234", resource: "media", queue: true, fn: saving });
      return <div>
        <output data-testid="value">{result.data?.value ?? "loading"}</output>
        <button type="button" onClick={() => {
          void first.run({ value: "a" }).catch(() => undefined);
          void second.run({ value: "b" }).catch(() => undefined);
        }}>Both</button>
      </div>;
    }
    renderDashboard(<Reader />);
    await waitFor(() => expect(calls).toBe(1));
    fireEvent.click(screen.getByRole("button", { name: "Both" }));
    failGate.resolve();
    await waitFor(() => expect(calls).toBeGreaterThanOrEqual(2));
    await waitFor(() => expect(server).toBe("new"));
    lateReload.resolve();

    await waitFor(() => expect(screen.getByTestId("value")).toHaveTextContent("new"));
  });

  it("keeps drafts after a 409 until the reload toast is used", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
    const serverValue = { value: "initial", revision: 1 };
    function Conflict() {
      const current = useQuery({ queryKey: keys.config("1234"), queryFn: async () => serverValue,
        initialData: serverValue, staleTime: Infinity });
      const write = useWrite({ channelId: "1234", resource: "config", fn: async () => {
        throw new ApiError(409, "revision_conflict", { error: "revision_conflict" });
      } });
      const draft = useDraft("lists", current.data, { save: (submitted) => write.run(submitted) });
      return <>
        <Toasts />
        <output data-testid="draft">{JSON.stringify(draft.draft)}</output>
        <button type="button" onClick={() => draft.setDraft({ ...draft.draft, value: "draft" })}>Edit</button>
        <button type="button" onClick={() => { void draft.save().catch(() => undefined); }}>Save</button>
      </>;
    }
    renderDashboard(<Conflict />, client);
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    const reload = await screen.findByRole("button", { name: "Neu laden" });
    expect(screen.getByText(/Konflikt:/)).toBeInTheDocument();
    expect(document.querySelector("[data-toast]")).toHaveAttribute("data-kind", "error");
    expect(screen.getByTestId("draft")).toHaveTextContent('{"value":"draft","revision":1}');
    fireEvent.click(reload);
    await waitFor(() => expect(screen.getByTestId("draft")).toHaveTextContent('{"value":"initial","revision":1}'));
  });

  it("keeps the draft and shows an error when conflict reload fails", async () => {
    const serverValue = { value: "initial", revision: 1 };
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
    const refetch = vi.fn(async () => { throw new ApiError(503, "temporary_failure", { error: "temporary_failure" }); });
    function Conflict() {
      const current = useQuery({ queryKey: keys.config("1234"), queryFn: refetch,
        initialData: serverValue, staleTime: Infinity });
      const write = useWrite({ channelId: "1234", resource: "config", fn: async () => {
        throw new ApiError(409, "revision_conflict", { error: "revision_conflict" });
      } });
      const draft = useDraft("lists", current.data, { save: (submitted) => write.run(submitted) });
      return <>
        <Toasts />
        <output data-testid="draft">{JSON.stringify(draft.draft)}</output>
        <button type="button" onClick={() => draft.setDraft({ ...draft.draft, value: "draft" })}>Edit</button>
        <button type="button" onClick={() => { void draft.save().catch(() => undefined); }}>Save</button>
      </>;
    }
    renderDashboard(<Conflict />, client);
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    fireEvent.click(await screen.findByRole("button", { name: "Neu laden" }));

    await waitFor(() => expect(refetch).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId("draft")).toHaveTextContent('{"value":"draft","revision":1}');
    expect(await screen.findByText("Die aktuellen Daten konnten nicht geladen werden. Bitte erneut versuchen.")).toBeInTheDocument();
  });

  it("invalidates the filtered rule list and aggregate counts without caching a single rule as a list", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
    const listKey = keys.rules("1234");
    const filteredKey = keys.rules("1234", "channel.follow");
    const countsKey = keys.ruleCounts("1234");
    const initialList = { rules: [{ id: 1, event_type: "channel.follow", revision: 1 }] };
    const initialFiltered = { rules: [{ id: 1, event_type: "channel.follow", revision: 1 }] };
    const initialCounts = { counts: { "channel.follow": 1 } };
    client.setQueryData(listKey, initialList);
    client.setQueryData(filteredKey, initialFiltered);
    client.setQueryData(countsKey, initialCounts);
    const savedRule = { id: 2, event_type: "channel.follow", revision: 1 };
    function RuleWrite() {
      const write = useWrite({ channelId: "1234", resource: "rules", fn: async () => savedRule });
      return <button type="button" onClick={() => { void write.run({ event_type: "channel.follow" }); }}>Save rule</button>;
    }

    renderDashboard(<RuleWrite />, client);
    fireEvent.click(screen.getByRole("button", { name: "Save rule" }));

    await waitFor(() => expect(client.getQueryState(filteredKey)?.isInvalidated).toBe(true), { timeout: 1000 });
    expect(client.getQueryData(listKey)).toEqual(initialList);
    expect(client.getQueryData(filteredKey)).toEqual(initialFiltered);
    expect(client.getQueryState(countsKey)?.isInvalidated).toBe(true);
  });

  it("shows a correctable 409 message without offering to discard the draft", async () => {
    const initial = { value: "initial", revision: 1 };
    function DuplicateName() {
      const write = useWrite({ channelId: "1234", resource: "alerts", fn: async () => {
        throw new ApiError(409, "alert_name_exists", { error: "alert_name_exists" });
      } });
      const draft = useDraft("alerts", initial, {
        save: (submitted) => write.run(submitted)
      });
      return <>
        <Toasts />
        <output data-testid="draft">{JSON.stringify(draft.draft)}</output>
        <button type="button" onClick={() => draft.setDraft({ ...draft.draft, value: "new name" })}>Edit</button>
        <button type="button" onClick={() => { void draft.save().catch(() => undefined); }}>Save</button>
      </>;
    }

    renderDashboard(<DuplicateName />);
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(await screen.findByText("Ein Alert mit diesem Namen existiert bereits.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Neu laden" })).not.toBeInTheDocument();
    expect(screen.getByTestId("draft")).toHaveTextContent('{"value":"new name","revision":1}');
  });
});
