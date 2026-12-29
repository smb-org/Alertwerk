import "../styles/test-values.css";

/** Das Regler-Symbol der Testwerte. */
export function TestValuesIcon() {
  return <svg className="icon" viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor"
    strokeWidth="1.75" strokeLinecap="round" aria-hidden="true" focusable="false">
    <path d="M4 8h9M19 8h1M4 16h1M11 16h9" /><circle cx="16" cy="8" r="2.5" /><circle cx="8" cy="16" r="2.5" />
  </svg>;
}

/** Regler-Knopf neben einem Testknopf; er öffnet die Testwerte. */
export function TestValuesButton({ label, onClick }: { label: string; onClick: () => void }) {
  return <button type="button" className="lv-tune" aria-label={label} aria-haspopup="dialog" onClick={onClick}><TestValuesIcon /></button>;
}
