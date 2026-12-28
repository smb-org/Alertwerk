import { fireEvent, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { useDraft } from "../../src/dashboard/shell/drafts";
import { renderDashboard } from "./test-utils";

interface DraftValue { value: string; revision: number }

function DraftHarness({ serverValue, save, draftValue = "local" }: {
  serverValue: DraftValue;
  save?: (value: DraftValue) => Promise<DraftValue>;
  draftValue?: string;
}) {
  const draftState = useDraft("rules", serverValue, { save: save ?? (async (value) => value) });
  return <div>
    <output data-testid="draft">{JSON.stringify(draftState.draft)}</output>
    <output data-testid="dirty">{String(draftState.dirty)}</output>
    <button type="button" onClick={() => draftState.setDraft({ ...draftState.draft, value: draftValue })}>Edit</button>
    <button type="button" onClick={() => draftState.setDraft({ ...draftState.draft, value: "submitted" })}>Submit edit</button>
    <button type="button" onClick={() => void draftState.save()}>Save draft</button>
    <button type="button" onClick={() => draftState.setDraft({ ...draftState.draft, value: "later edit" })}>Edit during save</button>
  </div>;
}

describe("draft registry", () => {
  it("does not replace a dirty draft when server data changes", async () => {
    const { rerender } = renderDashboard(<DraftHarness serverValue={{ value: "server", revision: 1 }} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));

    rerender(<DraftHarness serverValue={{ value: "other manager", revision: 2 }} />);

    await waitFor(() => expect(screen.getByTestId("draft")).toHaveTextContent('{"value":"local","revision":1}'));
    expect(screen.getByTestId("dirty")).toHaveTextContent("true");
  });

  it("adopts server updates while the draft is clean", async () => {
    const { rerender } = renderDashboard(<DraftHarness serverValue={{ value: "old", revision: 1 }} />);

    rerender(<DraftHarness serverValue={{ value: "new", revision: 2 }} />);

    await waitFor(() => expect(screen.getByTestId("draft")).toHaveTextContent('{"value":"new","revision":2}'));
    expect(screen.getByTestId("dirty")).toHaveTextContent("false");
  });

  it("advances the base revision while preserving a newer draft edited during save", async () => {
    let finishSave!: (value: DraftValue) => void;
    const save = vi.fn((value: DraftValue) => {
      void value;
      return new Promise<DraftValue>((resolve) => { finishSave = resolve; });
    });
    const Harness = () => {
      const [serverValue, setServerValue] = useState({ value: "server", revision: 1 });
      return <>
        <DraftHarness serverValue={serverValue} draftValue="submitted" save={async (submitted) => {
          const saved = await save(submitted);
          setServerValue(saved);
          return saved;
        }} />
      </>;
    };
    renderDashboard(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Submit edit" }));
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(save).toHaveBeenCalledWith({ value: "submitted", revision: 1 }));
    fireEvent.click(screen.getByRole("button", { name: "Edit during save" }));
    finishSave({ value: "submitted", revision: 2 });

    await waitFor(() => expect(screen.getByTestId("draft")).toHaveTextContent('{"value":"later edit","revision":2}'),
      { timeout: 1000 });
    expect(screen.getByTestId("dirty")).toHaveTextContent("true");
  });

  it.each([["keeps an edit during save that leads back to the old value", "Take back", '{"value":"server","revision":2}', "true"],
    ["still drops the draft when it is discarded during save", "Discard", '{"value":"submitted","revision":2}', "false"]
  ])("%s", async (_name, step, draftAfter, dirty) => {
    let finishSave!: (value: DraftValue) => void;
    function Harness() {
      const [serverValue, setServerValue] = useState({ value: "server", revision: 1 });
      const { draft, setDraft, save, discard, dirty: unsaved } = useDraft("rules", serverValue, { save: async () => {
        const saved = await new Promise<DraftValue>((resolve) => { finishSave = resolve; });
        // The list arrives and renders before the save itself is done.
        setServerValue(saved);
        await new Promise((done) => setTimeout(done, 20));
        return saved;
      } });
      return <>
        <output data-testid="draft">{JSON.stringify(draft)}</output>
        <output data-testid="dirty">{String(unsaved)}</output>
        <button type="button" onClick={() => setDraft({ ...draft, value: "submitted" })}>Submit edit</button>
        <button type="button" onClick={() => void save()}>Save draft</button>
        <button type="button" onClick={() => setDraft({ ...draft, value: "server" })}>Take back</button>
        <button type="button" onClick={discard}>Discard</button>
      </>;
    }
    renderDashboard(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Submit edit" }));
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    fireEvent.click(screen.getByRole("button", { name: step }));
    finishSave({ value: "submitted", revision: 2 });
    await waitFor(() => expect(screen.getByTestId("draft")).toHaveTextContent(draftAfter));
    await new Promise((done) => setTimeout(done, 40));
    expect(screen.getByTestId("draft")).toHaveTextContent(draftAfter);
    expect(screen.getByTestId("dirty")).toHaveTextContent(dirty);
  });

  it("does not advance the revision when a save acknowledgement belongs to another record", async () => {
    let finishSave!: (value: { record_id: string; value: string; revision: number }) => void;
    const save = vi.fn((value: { record_id: string; value: string; revision: number }) => {
      void value;
      return new Promise<{ record_id: string; value: string; revision: number }>((resolve) => { finishSave = resolve; });
    });
    function IdentityHarness() {
      const [serverValue, setServerValue] = useState({ record_id: "record-a", value: "server", revision: 1 });
      const draft = useDraft("identity", serverValue, { save: async (submitted) => {
        const saved = await save(submitted);
        setServerValue(saved);
        return saved;
      } });
      return <>
        <output data-testid="draft">{JSON.stringify(draft.draft)}</output>
        <button type="button" onClick={() => draft.setDraft({ ...draft.draft, value: "submitted" })}>Submit edit</button>
        <button type="button" onClick={() => void draft.save()}>Save draft</button>
        <button type="button" onClick={() => draft.setDraft({ ...draft.draft, record_id: "record-b", value: "other record" })}>Switch record</button>
      </>;
    }

    renderDashboard(<IdentityHarness />);
    fireEvent.click(screen.getByRole("button", { name: "Submit edit" }));
    fireEvent.click(screen.getByRole("button", { name: "Save draft" }));
    await waitFor(() => expect(save).toHaveBeenCalledWith({ record_id: "record-a", value: "submitted", revision: 1 }));
    fireEvent.click(screen.getByRole("button", { name: "Switch record" }));
    finishSave({ record_id: "record-a", value: "submitted", revision: 2 });

    await waitFor(() => expect(screen.getByTestId("draft")).toHaveTextContent(
      '{"record_id":"record-b","value":"other record","revision":1}'
    ));
  });
});
