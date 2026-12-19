# Choosy → Buy Me a Pie

Überträgt die Einkaufsliste aus [Choosy](https://choosy.de) in eine Liste von
[Buy Me a Pie](https://buymeapie.com) – z. B. in die normale Haushalts-Einkaufsliste.

Inoffizielles Hobby-Projekt. Es nutzt die nicht dokumentierten Schnittstellen
beider Apps und kann kaputtgehen, wenn Choosy oder Buy Me a Pie etwas ändern.

## Benutzung (Web-App)

1. **https://choosy2bmap.nischwan.de** öffnen, auf dem Handy am besten „Zum Startbildschirm hinzufügen“.
2. Mit Choosy-E-Mail/Passwort und Buy-Me-a-Pie-Login/PIN anmelden.
   Optional „Angemeldet bleiben“ – dann verbindet sich die Seite beim Öffnen automatisch.
   Zusätzlich lässt sich die gespeicherte Anmeldung mit der **Gerätesperre** schützen
   (Fingerabdruck, Gesicht oder Geräte-PIN), siehe unten.
3. Ziel-Liste wählen. Vorausgewählt sind alle offenen Choosy-Einkäufe der nächsten
   7 Tage (auch überfällige, noch offene). Die Auswahl lässt sich per Häkchen ändern.
4. Vorschau prüfen → **Übertragen**.

Die Seite spricht direkt aus dem Browser mit Choosy und Buy Me a Pie. Es gibt keinen
eigenen Server; Zugangsdaten verlassen das Gerät nur in Richtung dieser beiden Dienste.

## Was beim Übertragen passiert

- Gleiche Artikel aus mehreren Einkäufen werden zusammengefasst, Mengen addiert und
  **auf ganze Zahlen aufgerundet** (10,71 ml → 11 ml). Keine Umrechnung in Packungen.
  Angaben wie „nach Geschmack“ werden ohne Menge übernommen.
- Die App merkt sich, welche Einträge **sie selbst** angelegt hat (pro Gerät und Liste).
  Nur diese fasst sie später wieder an:

| Situation in Buy Me a Pie | Verhalten |
|---|---|
| Artikel fehlt | wird angelegt |
| gleicher Artikel schon da, von euch eingetragen | bleibt unangetastet (kein Duplikat) |
| gleicher Artikel da, aber abgehakt | wird wieder aktiviert statt doppelt angelegt |
| eigener Eintrag, Menge in Choosy geändert | Menge wird angepasst |
| eigener Eintrag, von euch geändert | wird nie mehr angefasst |
| eigener Eintrag, abgehakt oder gelöscht | bleibt so – außer Choosy meldet neuen Bedarf |
| eigener Eintrag, in Choosy nicht mehr nötig | wird entfernt, sofern unverändert und nicht abgehakt |

**Einschränkung:** Das Gedächtnis liegt im Browser. Wer von zwei Geräten aus überträgt,
bekommt keine Duplikate (gleichnamige Einträge werden erkannt), aber ein Gerät räumt
nicht auf, was das andere angelegt hat.

## Fehlerberichte

Bei Fehlern zeigt die Seite einen Text, einen **Fehlercode** und den Button
„Fehlerbericht kopieren“. Der Bericht enthält keine Passwörter oder Tokens.

| Code | Bedeutung |
|---|---|
| `CHOOSY_LOGIN_INVALID` | Choosy-E-Mail/Passwort falsch (oder Konto nur mit Google/Apple-Login) |
| `CHOOSY_LOGIN_RATE_LIMIT` | zu viele Anmeldeversuche bei Choosy |
| `CHOOSY_LOGIN_UNSUPPORTED` | Choosy hat Passwort-Login deaktiviert |
| `CHOOSY_SESSION_EXPIRED` | gespeicherte Choosy-Sitzung ungültig (z. B. Passwort geändert) → neu anmelden |
| `BMAP_LOGIN_INVALID` | Buy-Me-a-Pie-Login oder PIN falsch |
| `*_LOGIN_MISSING` | Feld nicht ausgefüllt |
| `LOCK_CANCELLED` | Gerätesperre abgebrochen oder nicht bestätigt |
| `LOCK_UNSUPPORTED` | Gerät/Browser kann Passkeys nicht mit PRF nutzen |
| `LOCK_DECRYPT_FAILED` | gesperrte Anmeldung nicht entschlüsselbar (anderer Passkey) → neu anmelden |
| `LOCK_WRONG_DOMAIN` | Passkey passt nicht zur Adresse (App umgezogen) → neu anmelden |
| `LOCK_EXISTS` / `LOCK_FAILED` | sonstige Probleme beim Einrichten der Gerätesperre |
| `*_NETWORK` / `*_TIMEOUT` | keine Verbindung / keine Antwort |
| `*_UNAUTHORIZED` | Anmeldung abgelaufen oder abgelehnt (HTTP 401/403) |
| `*_NOT_FOUND` | Endpunkt existiert nicht mehr → API vermutlich geändert |
| `*_SCHEMA` | Antwort hat unerwartetes Format → API vermutlich geändert |
| `*_RATE_LIMIT` | zu viele Anfragen (HTTP 429) |
| `*_HTTP_<status>` | sonstiger HTTP-Fehler, z. B. `BMAP_HTTP_500` |
| `*_INVALID_RESPONSE` | Antwort war kein JSON |
| `APP_UNEXPECTED` | Programmfehler in dieser App (Stacktrace im Bericht) |

`*` ist `CHOOSY`, `FIREBASE` (Choosy-Anmeldung) oder `BMAP`. Bricht das Übertragen
mittendrin ab, ist nichts verloren: erneut übertragen macht an der Stelle weiter.

## Sicherheit

- **„Angemeldet bleiben“** speichert im `localStorage` des Browsers:
  - für Choosy **nicht das Passwort**, sondern nur ein Sitzungs-Token (Firebase-Refresh-Token).
    Es gibt nur Zugriff auf Choosy und wird ungültig, sobald man das Choosy-Passwort ändert.
  - für Buy Me a Pie die PIN – deren API kennt keine Tokens. (Die offizielle Web-App
    von Buy Me a Pie speichert Login und PIN ebenfalls im Browser.)
- **Gerätesperre (optional):** Nach dem Anmelden bietet die Seite unter „Dieses Gerät“ an,
  die gespeicherte Anmeldung zu schützen. Dabei wird ein Passkey angelegt; über dessen
  PRF-Erweiterung liefert das Gerät – nur nach Fingerabdruck, Gesicht oder Geräte-PIN –
  einen Geheimwert, aus dem ein AES-256-GCM-Schlüssel abgeleitet wird (HKDF). Gespeichert
  ist danach nur noch der verschlüsselte Inhalt; der Schlüssel existiert nirgends dauerhaft.
  Unterstützt u. a. von Chrome auf Android und Desktop sowie Safari ab iOS/macOS 18.
  Wo das fehlt, wird die Option nicht angezeigt. Wer die Sperre nicht bestätigen kann,
  meldet sich mit Passwort und PIN neu an (die Sperre ist dann aufgehoben).
- **Abmelden** löscht die gespeicherte Anmeldung. Ungültig gewordene gespeicherte
  Anmeldungen werden automatisch gelöscht.
- **Content-Security-Policy:** Die Seite lädt nur eigene Dateien und darf nur mit
  `api.choosy-app.com`, der Choosy-Anmeldung (Google Firebase) und `api.buymeapie.com`
  sprechen. Selbst eingeschleuster Code könnte die Daten nicht anderswohin schicken.
  Artikelnamen werden nur als Text eingefügt, nie als HTML.
- **Eigene Domain:** Die App läuft unter `choosy2bmap.nischwan.de` und hat damit ihren
  eigenen, von anderen GitHub-Pages-Projekten (`<name>.github.io`) getrennten Browser-Speicher.
- Wer das entsperrte Gerät in der Hand hat, kann die gespeicherten Daten über die
  Entwicklertools auslesen – wie bei jeder Web-App, die angemeldet bleibt.
- Der Firebase-Schlüssel im Code ist der öffentliche Web-Key der Choosy-App, kein Geheimnis.

## Entwicklung

```bash
npm install
npm run dev        # lokale Entwicklung
npm test           # Unit-Tests der Abgleich-Logik
npm run build      # statische Seite nach dist/
```

### Deployment

Push auf `main` → GitHub Action (`.github/workflows/deploy.yml`) testet, baut und
veröffentlicht auf GitHub Pages unter **https://choosy2bmap.nischwan.de**.
Pull Requests werden nur getestet und gebaut, nicht veröffentlicht.

Einrichtung (einmalig, bereits erledigt):
- Repository → Settings → Pages → Source: „GitHub Actions“, Custom domain: `choosy2bmap.nischwan.de`,
  „Enforce HTTPS“ an
- DNS: `choosy2bmap.nischwan.de` CNAME → `protux.github.io`
- Die Umgebung `github-pages` erlaubt Deployments nur vom Branch `main`.

Das Repository verwendet SHA-256 als Objektformat (`actions/checkout` ≥ v6.0.3 nötig).

### Kommandozeile

Derselbe Kern läuft auch in Node (≥ 23.6) – Grundlage für eine spätere Automatisierung:

```bash
# .env mit CHOOSY_USERNAME, CHOOSY_PASSWORD, BMAP_USERNAME, BMAP_PIN
npm run sync -- --lists                          # Listen anzeigen
npm run sync -- --list "Choosy Test"             # Vorschau
npm run sync -- --list "Choosy Test" --apply     # übertragen
```

Das CLI hat ein eigenes Gedächtnis (`.work/state-<listId>.json`), getrennt vom Browser.

### Aufbau

```
src/core/   Kern ohne UI: API-Clients, Abgleich-Logik (plan.ts), Ablauf (sync.ts), Fehler
src/ui/     Web-Oberfläche (Vanilla TypeScript)
scripts/    CLI
tools/      Python-Prototypen aus der API-Analyse
```

## API-Notizen

Ermittelt aus der Android-App `de.choosy.app` 3.10.9 (Flutter) und der Web-App app.buymeapie.com.

**Choosy** – `https://api.choosy-app.com`, `Authorization: Bearer <Firebase-ID-Token>`
- Login: `POST https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=<Web-Key>`
- `GET /v5/groceries` → `{ shopping_trips: [...], grocery_items: [...] }`;
  Artikel haben `shopping_trip_id`, `product_id`, `custom_name`, `shopping_amount {value, unit.code}`,
  `shopped_at`, `deleted_at` – aber keinen Namen.
- `PUT /v3.1/products/sync` mit `{"product_ids": [...]}` → Produkte mit `name_de`, `category` …
  Achtung: Mit anderem Key antwortet der Server ebenfalls mit 200, dann aber mit dem Gesamtkatalog.

**Buy Me a Pie** – `https://api.buymeapie.com`, `Authorization: Basic base64(login:pin)`
- `GET /bauth` (Login prüfen), `GET /lists`, `POST /lists` `{name}`
- `GET /lists/{id}/items` (inkl. gelöschter mit `deleted: true`)
- `POST /lists/{id}/items` `{title, amount, is_purchased}`, `PUT …/items/{itemId}`, `DELETE …/items/{itemId}`
- `amount` ist Freitext; gleichnamige Artikel werden nicht zusammengeführt.

Beide APIs erlauben CORS (`Access-Control-Allow-Origin: *`).

## Ausblick: vollautomatisch

Der Kern (`src/core`) ist unabhängig von Browser und UI. Für einen automatischen Abgleich
(z. B. alle 30 Minuten) kann er als Cloudflare Worker mit Cron-Trigger, als GitHub-Actions-
Zeitplan oder als Container auf einem Raspberry Pi laufen – mit zentralem Gedächtnis.
