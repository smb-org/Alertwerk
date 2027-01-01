/** Eine Meldung zu einem Widget, das nur in der Bibliothek steht, mit dem Weg dorthin. */
import { clearToast, toast } from "../shell/toast";
import { GO_TO_WIDGETS_LABEL } from "./scene-texts";

export function tellWithWayToWidgets(text: string, open: () => void): void {
  toast.action(<>{text}{" "}<button type="button" className="toast-action" onClick={() => { clearToast(); open(); }}>
    {GO_TO_WIDGETS_LABEL}</button></>);
}
