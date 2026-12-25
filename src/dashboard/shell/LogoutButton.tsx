import { request } from "../data/api";
import { useWrite } from "../data/writes";
import { toast } from "./toast";

export function LogoutButton() {
  const logoutWrite = useWrite<void, null>({ channelId: "session", resource: "logout", ask: false,
    fn: () => request<null>("/auth/logout", { method: "POST", body: {} }) });

  async function logout(): Promise<void> {
    if (logoutWrite.isPending) return;
    try {
      await logoutWrite.run(undefined);
      window.location.assign("/channels");
    } catch {
      toast("Abmelden fehlgeschlagen. Bitte erneut versuchen.", "error");
    }
  }

  return <button type="button" className="btn-small logout-link" data-logout disabled={logoutWrite.isPending}
    onClick={() => { void logout(); }}>Abmelden</button>;
}
