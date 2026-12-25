import { request } from "../data/api";

/** Holt den Export und speichert ihn als Datei. So erscheinen Fehler als Text statt als rohes JSON. */
export async function exportConfig(channelId: string, login: string): Promise<void> {
  const data = await request(`/admin/c/${encodeURIComponent(channelId)}/export`);
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `alertwerk-${login}.json`;
  link.click();
  URL.revokeObjectURL(url);
}
