# TODO

## P2: Weitere TTS-Anbieter hinter `speak()`

- **What:** Azure, ElevenLabs und Workers AI als Anbieter hinter derselben `speak()`-Schnittstelle ergänzen.
- **Why:** Google TTS bleibt bis zum Demo der einzige Anbieter; weitere Stimmen und Ausweichmöglichkeiten kommen danach.
- **Pros:** Einheitlicher Aufrufpfad, mehrere Stimmen und Anbieteroptionen.
- **Cons:** Mehr Provider-Konfiguration, Secrets, Kosten- und Audioqualitätstests.
- **Context:** Entscheidung D7; der L0- und Demo-Schnitt verwendet Google TTS.
- **Depends on:** `speak()`-Schnittstelle und bestehender Google-TTS-Pfad.
