import { useState } from "react";

/**
 * Profilbild des Kanals im Kreis des Anfangsbuchstabens. Der Buchstabe bleibt darunter stehen: Ohne Adresse, beim
 * Laden und bei einem Fehler ändert sich nichts an Größe oder Umbruch.
 */
export function ChannelAvatar({ name, src, lazy = false }: { name: string; src?: string | null; lazy?: boolean }) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  return <span className="channel-initial" aria-hidden="true">
    {[...name][0]?.toLocaleUpperCase("de-DE")}
    {src && failedSrc !== src &&
      <img src={src} alt="" loading={lazy ? "lazy" : undefined} decoding="async" referrerPolicy="no-referrer"
        onError={() => setFailedSrc(src)} />}
  </span>;
}
