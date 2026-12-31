/** Sign beside „deutlich lauter“: a speaker with waves. A hint, not an error, so it is not red. */
export function LoudnessMark() {
  return <svg className="loudness-mark" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
    <path d="M11 5 6 9H3v6h3l5 4Z" />
    <path d="M15 9.5a4 4 0 0 1 0 5M17.8 6.5a8 8 0 0 1 0 11" />
  </svg>;
}
