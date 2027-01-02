/** Eine Meldung zu einem Widget, das nur in der Bibliothek steht, mit dem Weg dorthin. */
import { clearToast, toast } from "../shell/toast";
import { GO_TO_ALERTS_LABEL, GO_TO_WIDGETS_LABEL } from "./scene-texts";

export interface LibraryWay { label: string; open: () => void }

export function tellWithWaysToLibraries(text: string, ways: readonly LibraryWay[]): void {
  toast.action(<>{text}{ways.map(({ label, open }) => <span key={label}>{" "}<button type="button" className="toast-action"
    onClick={() => { clearToast(); open(); }}>{label}</button></span>)}</>);
}

export function tellWithWayToWidgets(text: string, open: () => void): void {
  tellWithWaysToLibraries(text, [{ label: GO_TO_WIDGETS_LABEL, open }]);
}

export function tellWithWayToAlerts(text: string, open: () => void): void {
  tellWithWaysToLibraries(text, [{ label: GO_TO_ALERTS_LABEL, open }]);
}
