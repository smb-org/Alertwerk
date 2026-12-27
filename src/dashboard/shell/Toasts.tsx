import { useSyncExternalStore } from "react";
import { Icon } from "./icons";
import { getToastSnapshot, holdToast, subscribeToast } from "./toast";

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
    onPointerEnter={() => holdToast(true)}
    onPointerLeave={() => holdToast(false)}
    onFocus={() => holdToast(true)}
    onBlur={() => holdToast(false)}
  >{message && <><Icon name={message.kind === "error" ? "warning" : message.kind === "hint" ? "info" : "check"} size={18} />
    <div>{message.content}</div></>}</div>;
}
