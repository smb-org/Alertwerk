/** Wie eine Szene in OBS ankommt; der Ton in einem Aufklapper. */
export function ObsHint() {
  return <div className="sc-obs">
    <p>In OBS: je Szene eine Browserquelle in ihrer Größe, „Audio über OBS steuern“ an.</p>
    <details>
      <summary>Mehr zum Ton</summary>
      <p>Ohne den Haken ist der Ton je offener Szene einmal zu hören. Mit dem Haken hörst du Alerts selbst nur über
        „Erweiterte Audioeigenschaften“ › „Monitor und Ausgabe“. Liegen zwei Szenen mit demselben Alert übereinander,
        siehst und hörst du ihn doppelt.</p>
    </details>
  </div>;
}
