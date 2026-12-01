import { useSyncExternalStore } from "react";
import { getToastSnapshot, subscribeToast } from "./toast";

export function Toasts({ channel = false }: { channel?: boolean }) {
  const message = useSyncExternalStore(subscribeToast, getToastSnapshot, getToastSnapshot);
  return <div
    className="toast-region"
    data-toast=""
    data-channel-toast={channel ? "" : undefined}
    data-kind={message?.kind}
    role={message?.role ?? "status"}
    aria-live={message?.live ?? "polite"}
    hidden={!message}
    style={{ pointerEvents: "none" }}
  >{message?.content}</div>;
}
