/** Die Adresse einer Szene kopieren, in der Liste und im Kopf des Editors. */
import { useState } from "react";
import { useSceneWrites } from "./scene-data";

/** `manual`: die Adresse zum Markieren, wenn der Browser das Kopieren abgelehnt hat. */
export function useSceneUrlCopy(channelId: string, key: string, url: string | null | undefined) {
  const { copySceneUrl } = useSceneWrites(channelId);
  const [isCopying, setIsCopying] = useState(false);
  const [manual, setManual] = useState<string | null>(null);
  // Nach einer neuen Adresse gilt die gezeigte nicht mehr.
  if (manual && manual !== url) setManual(null);

  async function copy(): Promise<void> {
    setIsCopying(true);
    const result = await copySceneUrl(key);
    setIsCopying(false);
    setManual(result && !result.copied ? result.url : null);
  }

  return { copy, isCopying, manual };
}

export function SceneUrlField({ name, url, className }: { name: string; url: string; className: string }) {
  return <input className={className} type="text" readOnly value={url} aria-label={`URL von ${name}`}
    onFocus={(event) => event.currentTarget.select()} />;
}
