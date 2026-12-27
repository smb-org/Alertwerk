/** Meldungen zu Fehlercodes, die für neue Medien und für das Ersetzen einer fehlenden Datei gleich lauten. */
export const uploadMessages: Readonly<Record<string, string>> = {
  empty: "Datei ist leer.",
  too_large: "Datei ist größer als 50 MB.",
  upload_too_large: "Datei ist größer als 50 MB.",
  unsupported_type: "Dateityp wird nicht unterstützt.",
  upload_timeout: "Das Hochladen hat zu lange gedauert. Bitte erneut versuchen, am besten mit einer kleineren Datei oder einer schnelleren Verbindung.",
  forbidden: "Du darfst in diesem Kanal keine Medien hochladen.",
  authorization_unavailable: "Die Berechtigung ließ sich gerade nicht prüfen. Bitte erneut versuchen."
};
