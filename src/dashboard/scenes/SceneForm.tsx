import { useEffect, useRef, useState, type FormEvent } from "react";
import { OVERLAY_NAME_MAX, OVERLAY_SIZE_MAX, OVERLAY_SIZE_MIN, type OverlayInfo } from "../../shared/overlays";
import { ApiError } from "../data/api";
import { toast } from "../shell/toast";
import { Field } from "../widgets/WidgetField";
import "../styles/widgets.css";
import { useSceneWrites } from "./scene-data";
import { SIZE_PRESETS } from "./scene-geometry";
import { sceneErrorText } from "./scene-texts";

type ErrorField = "name" | "w" | "h" | "";
/** Eine selbst gewählte Größe, wie sie in den Feldern steht. */
interface OwnSize { w: string; h: string; isCustom: boolean }

/** Dialog „Szene hinzufügen“: Name, leer oder als Kopie, Größe. */
export function SceneForm({ channelId, scenes, onClose, onCreated }: {
  channelId: string;
  /** Alle Szenen, die erste vorn: Vorlagen für eine Kopie. */
  scenes: readonly OverlayInfo[];
  onClose: () => void;
  onCreated: (key: string) => void;
}) {
  const { createScene } = useSceneWrites(channelId);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const [name, setName] = useState("");
  const [copyOf, setCopyOf] = useState("");
  /** `null`, solange niemand die Größe geändert hat: Dann folgt sie der Vorlage. */
  const [own, setOwn] = useState<OwnSize | null>(null);
  const [error, setError] = useState<{ field: ErrorField; text: string } | null>(null);

  // Ist die Vorlage inzwischen gelöscht, ist wieder „Leer“ gewählt.
  const source = scenes.find((scene) => scene.key === copyOf);
  const model = source ?? scenes[0]!;
  const width = own?.w ?? String(model.w);
  const height = own?.h ?? String(model.h);
  const preset = own?.isCustom ? "custom"
    : Object.entries(SIZE_PRESETS).find(([, [w, h]]) => String(w) === width && String(h) === height)?.[0] ?? "custom";

  useEffect(() => {
    const dialog = dialogRef.current!;
    const opener = dialog.ownerDocument.activeElement as HTMLElement | null;
    if (!dialog.open) dialog.showModal();
    nameRef.current?.focus();
    return () => {
      dialog.close();
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);

  useEffect(() => {
    if (error?.field) dialogRef.current?.querySelector<HTMLElement>(`#scene-new-${error.field}`)?.focus();
  }, [error]);

  const errorOf = (field: ErrorField): string => error?.field === field ? error.text : "";
  const clear = (...fields: ErrorField[]): void => setError((current) => current && fields.includes(current.field) ? null : current);

  function choosePreset(value: string): void {
    const size = SIZE_PRESETS[value];
    setOwn(size ? { w: String(size[0]), h: String(size[1]), isCustom: false } : { w: width, h: height, isCustom: true });
    clear("w", "h", "");
  }

  function setSize(field: "w" | "h", value: string): void {
    setOwn({ w: width, h: height, isCustom: true, [field]: value });
    // Der Fehler nennt beide Maße.
    clear("w", "h", "");
  }

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault();
    setError(null);
    try {
      const made = await createScene.run({ name: name.trim(), w: Number(width), h: Number(height),
        ...(source ? { copy_of: source.key } : {}) });
      if (!made) return;
      toast("Szene angelegt. Füge ihre URL in OBS als Browserquelle ein.");
      onClose();
      onCreated(made.key);
    } catch (failure) {
      const field = failure instanceof ApiError && failure.code === "validation_failed" ? failure.data?.fields?.[0]?.field : undefined;
      setError({ field: field === "name" || field === "w" || field === "h" ? field : "", text: sceneErrorText(failure) });
    }
  }

  return <dialog ref={dialogRef} className="sc-dialog" aria-labelledby="scene-new-title"
    onCancel={(event) => { event.preventDefault(); if (!createScene.isPending) onClose(); }}>
    <form noValidate onSubmit={(event) => { void submit(event); }}>
      <h2 id="scene-new-title">Szene hinzufügen</h2>
      <Field id="scene-new-name" label="Name" error={errorOf("name")}>
        {(aria) => <input {...aria} ref={nameRef} type="text" autoComplete="off" maxLength={OVERLAY_NAME_MAX} value={name}
          onChange={(event) => { setName(event.currentTarget.value); clear("name", ""); }} />}
      </Field>
      <Field id="scene-new-copy" label="Inhalt" error="" help={source ? "Widgets sind in der Kopie zuerst ausgeblendet." : ""}>
        {(aria) => <select {...aria} value={source?.key ?? ""} onChange={(event) => { setCopyOf(event.currentTarget.value); setError(null); }}>
          <option value="">Leer</option>
          {scenes.map((scene) => <option key={scene.key} value={scene.key}>Kopie von {scene.name}</option>)}
        </select>}
      </Field>
      <div className="sc-size">
        <Field id="scene-new-size" label="Größe" error="">
          {(aria) => <select {...aria} value={preset} onChange={(event) => choosePreset(event.currentTarget.value)}>
            {Object.keys(SIZE_PRESETS).map((key) => <option key={key} value={key}>{key}</option>)}
            <option value="custom">Eigene</option>
          </select>}
        </Field>
        {([["w", "Breite", width], ["h", "Höhe", height]] as const).map(([field, label, value]) =>
          <Field key={field} id={`scene-new-${field}`} label={label} error="">
            {(aria) => <input {...aria} aria-invalid={errorOf("w") !== "" || errorOf("h") !== "" ? errorOf(field) !== "" : false}
              aria-describedby="scene-new-size-error" type="number" min={OVERLAY_SIZE_MIN} max={OVERLAY_SIZE_MAX} value={value}
              onChange={(event) => setSize(field, event.currentTarget.value)} />}
          </Field>)}
      </div>
      {/* Eine Zeile für Größe und alles ohne eigenes Feld: Der Text zur Größe ist breiter als ein Zahlenfeld. */}
      <p id="scene-new-size-error" className="sc-error" role="alert">{errorOf("w") || errorOf("h") || errorOf("")}</p>
      <div className="sc-dialog-actions">
        <button type="button" disabled={createScene.isPending} onClick={onClose}>Abbrechen</button>
        <button type="submit" className="btn-primary" disabled={createScene.isPending}>Anlegen</button>
      </div>
    </form>
  </dialog>;
}
