/** Das Zeichen „Stellhebel“. Pfad wie in `assets/favicon.svg`; der Name steht daneben als Text. */
export function Logo({ size }: { size: number }) {
  return <svg className="logo" viewBox="0 0 16 16" width={size} height={size} fill="currentColor" aria-hidden="true" focusable="false">
    <path d="M3.5 0a3.5 3.5 0 0 1 2.9 5.46L9.1 13H12v-3h4v6H0v-3h5.9L3.75 6.99A3.5 3.5 0 0 1 3.5 0z" />
  </svg>;
}
