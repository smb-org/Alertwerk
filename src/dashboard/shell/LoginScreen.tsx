export function LoginScreen() {
  return <main className="login-screen">
    <section className="login-card card">
      <div className="global-brand login-brand"><strong>Alertwerk</strong></div>
      <div className="login-copy">
        <h1>Anmelden</h1>
        <p className="panel-intro">Melde dich mit Twitch an, um Alerts, Regeln und Overlay deines Kanals zu verwalten.</p>
      </div>
      <a className="channel-action login-action" href="/auth/login">Mit Twitch anmelden</a>
    </section>
  </main>;
}
