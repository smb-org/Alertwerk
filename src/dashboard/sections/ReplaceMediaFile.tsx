import { useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useQueryClient } from "@tanstack/react-query";
import { validateUpload } from "../../editor";
import { useWrite } from "../data/writes";
import { measureUploaded } from "../loudness/after-upload";
import { toast } from "../shell/toast";
import { acceptedTypes, readDuration, sendUpload } from "./media-upload";
import { uploadMessages } from "./upload-messages";

const kindWords: Record<string, string> = { image: "Bild", audio: "Audio", video: "Video" };

const messages: Record<string, string> = {
  ...uploadMessages,
  media_limit: "Die Datei passt nicht mehr in die Medien dieses Kanals (höchstens 500 MB).",
  media_file_present: "Die Datei ist wieder da, es gibt nichts zu ersetzen.",
  media_changed: "Das Medium wurde inzwischen geändert oder gelöscht.",
  media_delete_pending: "Das Medium wurde inzwischen gelöscht.",
  media_not_found: "Das Medium wurde inzwischen gelöscht."
};

/** Lädt für ein Medium, dessen Datei fehlt, eine neue hoch. Name, Zuschnitt, Lautstärke und Verwendungen bleiben. */
export function ReplaceMediaFile({ channelId, media, className }: {
  channelId: string;
  media: { id: number; name: string; kind: string };
  className: string;
}) {
  const queryClient = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const kind = kindWords[media.kind];
  // Die Datei, in die der Zuschnitt nicht passt, bis entschieden ist.
  const [tooShort, setTooShort] = useState<File | null>(null);
  const dialog = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();
  const write = useWrite<{ file: File; dropTrim?: boolean }, "trim" | "done">({
    channelId,
    resource: "media",
    // Ohne Zuschnitt ist dieselbe, schon bestätigte Aktion.
    ask: ({ dropTrim }) => dropTrim ? false : "save",
    fn: async ({ file, dropTrim }) => {
      try {
        const invalid = validateUpload(file) ?? (file.type.startsWith(`${media.kind}/`) ? null : "kind");
        if (invalid) throw new Error(invalid);
        const duration = media.kind === "image" ? 0 : await readDuration(file);
        const saved = await sendUpload(`/api/c/${encodeURIComponent(channelId)}/media/${String(media.id)}/file`, file, duration,
          undefined, dropTrim ? { "x-aw-drop-trim": "1" } : {});
        measureUploaded(queryClient, channelId, saved, file);
        toast(`Datei von „${media.name}“ ersetzt.`);
      } catch (error) {
        const code = error instanceof Error ? error.message : "";
        if (code === "trim_exceeds_file") return "trim";
        toast(code === "kind" || code === "media_kind_mismatch" ? `Bitte wieder eine Datei dieser Art wählen: ${kind}.`
          : messages[code] ?? "Die Datei konnte nicht ersetzt werden. Bitte erneut versuchen.", "error");
      }
      return "done";
    }
  });
  // Der Dialog öffnet erst, wenn der Schreibvorgang fertig ist: Solange er läuft, nimmt `useWrite` keinen zweiten an.
  async function upload(file: File, dropTrim?: boolean): Promise<void> {
    if (await write.run({ file, dropTrim }) === "trim") setTooShort(file);
  }
  // Erst schließen, dann entfernen: So geht der Fokus an den Knopf zurück.
  const close = () => { dialog.current?.close(); setTooShort(null); };
  return <>
    <input ref={input} type="file" hidden data-media-replace={media.id}
      accept={acceptedTypes.split(",").filter((type) => type.startsWith(`${media.kind}/`)).join(",")}
      onChange={(event) => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = "";
        if (file) void upload(file);
      }} />
    <button type="button" className={className} disabled={write.isPending} aria-label={`Datei von ${media.name} ersetzen`}
      onClick={() => input.current?.click()}>{write.isPending ? "Lädt …" : "Ersetzen"}</button>
    {tooShort && createPortal(<dialog className="media-trim-ask" aria-labelledby={titleId} data-media-trim-ask
      ref={(element) => {
        dialog.current = element;
        if (!element || element.open) return;
        element.showModal();
        element.querySelector<HTMLButtonElement>(".btn-primary")?.focus();
      }}
      onCancel={(event) => { event.preventDefault(); close(); }} onKeyDown={(event) => event.stopPropagation()}>
      <h2 id={titleId}>Der Zuschnitt passt nicht</h2>
      <p>„{tooShort.name}“ ist kürzer als der Zuschnitt von „{media.name}“.</p>
      <div className="media-trim-ask-actions">
        <button type="button" className="btn-small" onClick={close}>Abbrechen</button>
        <button type="button" className="btn-small" onClick={() => {
          close();
          void upload(tooShort, true);
        }}>Ohne Zuschnitt ersetzen</button>
        <button type="button" className="btn-primary" onClick={() => {
          close();
          input.current?.click();
        }}>Andere Datei wählen</button>
      </div>
    </dialog>, document.body)}
  </>;
}
