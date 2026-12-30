import { afterEach, describe, expect, it, vi } from "vitest";
import { copyLoadedText, copyText } from "../../src/dashboard/shell/clipboard";
import { clearToast, getToastSnapshot } from "../../src/dashboard/shell/toast";

const messages = { success: "Kopiert.", failure: "Nicht kopiert." };
let execCommandDescriptor: PropertyDescriptor | undefined;

function stubExecCommand(result: boolean | Error): ReturnType<typeof vi.fn> {
  execCommandDescriptor = Object.getOwnPropertyDescriptor(document, "execCommand");
  const execCommand = vi.fn(() => { if (result instanceof Error) throw result; return result; });
  Object.defineProperty(document, "execCommand", { configurable: true, value: execCommand });
  return execCommand;
}

afterEach(() => {
  clearToast();
  vi.unstubAllGlobals();
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
  if (execCommandDescriptor) Object.defineProperty(document, "execCommand", execCommandDescriptor);
  else Reflect.deleteProperty(document, "execCommand");
  execCommandDescriptor = undefined;
  document.body.innerHTML = "";
});

describe("copyText", () => {
  it("copies through the clipboard API and reports success once", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });

    await expect(copyText("https://example.test/o", messages)).resolves.toBe(true);

    expect(writeText).toHaveBeenCalledOnce();
    expect(writeText).toHaveBeenCalledWith("https://example.test/o");
    expect(getToastSnapshot()).toMatchObject({ content: "Kopiert.", kind: "status" });
  });

  it("reports a rejected clipboard write as an error", async () => {
    const writeText = vi.fn(async () => { throw new Error("denied"); });
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });

    await expect(copyText("x", messages)).resolves.toBe(false);

    expect(getToastSnapshot()).toMatchObject({ content: "Nicht kopiert.", kind: "error" });
  });

  it("reports a rejected fallback copy and removes the textarea", async () => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
    const execCommand = stubExecCommand(false);

    await expect(copyText("x", messages)).resolves.toBe(false);

    expect(execCommand).toHaveBeenCalledWith("copy");
    expect(getToastSnapshot()).toMatchObject({ content: "Nicht kopiert.", kind: "error" });
    expect(document.querySelector("textarea")).toBeNull();
  });

  it("removes the textarea and reports an error when the fallback throws", async () => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
    stubExecCommand(new Error("boom"));

    await expect(copyText("x", messages)).resolves.toBe(false);

    expect(getToastSnapshot()).toMatchObject({ kind: "error" });
    expect(document.querySelector("textarea")).toBeNull();
  });

  it("returns the focus after the fallback copy", async () => {
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: undefined });
    const execCommand = stubExecCommand(true);
    const button = document.createElement("button");
    document.body.appendChild(button);
    button.focus();
    let focusDuringCopy: Element | null = null;
    execCommand.mockImplementation(() => {
      // Wie im Browser: select() holt den Fokus ins Textfeld.
      document.querySelector("textarea")?.focus();
      focusDuringCopy = document.activeElement;
      return true;
    });

    await expect(copyText("x", messages)).resolves.toBe(true);

    expect(focusDuringCopy).toBeInstanceOf(HTMLTextAreaElement);

    expect(document.activeElement).toBe(button);
    expect(document.querySelector("textarea")).toBeNull();
    expect(getToastSnapshot()).toMatchObject({ content: "Kopiert.", kind: "status" });
  });
});

describe("copyLoadedText", () => {
  function stubClipboard(write: (items: unknown[]) => Promise<void>) {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { write, writeText } });
    return writeText;
  }

  it("falls back when the browser accepts no promise as data", async () => {
    vi.stubGlobal("ClipboardItem", class { constructor() { throw new TypeError("not a Blob"); } });
    const write = vi.fn(async () => undefined);
    const writeText = stubClipboard(write);

    await expect(copyLoadedText(Promise.resolve("x"), messages)).resolves.toBe(true);

    expect(write).not.toHaveBeenCalled();
    expect(writeText).toHaveBeenCalledExactlyOnceWith("x");
    expect(getToastSnapshot()).toMatchObject({ content: "Kopiert.", kind: "status" });
  });

  it("stays silent and copies nothing when the text does not load", async () => {
    // Ein Browser, der das Scheitern gar nicht beachtet: Auch dann bleibt keine Ablehnung unbehandelt.
    vi.stubGlobal("ClipboardItem", class {});
    const writeText = stubClipboard(async () => { await new Promise(() => undefined); });

    await expect(copyLoadedText(Promise.reject(new Error("offline")), messages)).resolves.toBeNull();

    expect(writeText).not.toHaveBeenCalled();
    expect(getToastSnapshot()).toBeNull();
  });
});
