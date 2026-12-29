/** Das Zeichen „Gestellte Weiche“. Pfad wie in `assets/favicon.svg`; der Name steht daneben als Text. */
export function Logo({ size }: { size: number }) {
  return <svg className="logo" viewBox="0 0 16 16" width={size} height={size} fill="currentColor" aria-hidden="true" focusable="false">
    <path d="M0 10h5l5-7h6v3h-4.5l-5 7H0zM11 10h5v3h-5z" />
  </svg>;
}
