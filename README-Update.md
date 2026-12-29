# Essensplan – E-Mail-Erinnerungen (Update für bestehende Installation)

Dieses Paket erweitert die bereits veröffentlichte Website und die bestehende Supabase-Datenbank. Es enthält absichtlich **keine config.js, keine .nojekyll und keine persönlichen Zugangsdaten**. Deine bisherigen Dateien und Daten bleiben erhalten.

## Verhalten

- Kochende können beim Eintragen freiwillig eine Erinnerung auswählen. Dafür müssen ein Datum und ihre eigene E-Mail-Adresse angegeben werden.
- Im Normalfall geht eine einzelne Erinnerung zwei **Kalendertage** vor dem Lieferdatum heraus. Wird das Datum kurzfristig eingetragen oder ein geplanter Workflow verpasst, wird die Erinnerung bis einschließlich Liefertag nachgeholt. Danach nicht mehr.
- Eine Familienübersicht wird einmal pro Tag versendet, wenn es neue Beiträge, anstehende Termine oder offene Tage im festgelegten Planungszeitraum gibt. Neue Einträge werden im nächsten Tagesbericht berücksichtigt (bis einschließlich des vorangegangenen Kalendertags); keine sofortige Einzelmail bei jeder Eintragung.
- Der Bericht umfasst die kommenden sieben Tage, unbesetzte Tage im definierten Planungszeitraum und die Zahl der noch undatierten Beiträge. Ein offener Tag bedeutet hier „kein terminierter Beitrag“, nicht eine Beurteilung, ob noch genug Essen verfügbar ist.
- Geprüft wird regulär um 08:17 und 16:17 Uhr Europe/Berlin. Die tatsächliche Startzeit bei GitHub kann sich verzögern. Der zweite Lauf holt z. B. einen verpassten ersten Lauf nach.
- Kein Sprachmodell nötig: Datenbank + Python + feste Regeln sind für die zuverlässige Erinnerungslogik gezielt gewählt.

## Schritt 1 – Migration in Supabase

1. Im bestehenden Supabase-Projekt den SQL Editor öffnen.
2. Eine neue Query anlegen.
3. Den gesamten Inhalt von `notifications.sql` einsetzen und ausführen.

Das Skript fügt zwei Spalten für die optionale Erinnerung, eine interne Versandhistorie sowie eingeschränkte RPC-Funktionen hinzu. Die bisherige Funktion `meal_add` bleibt für ältere Frontend-Versionen kompatibel. Es wird nichts aus den bestehenden Tabellen gelöscht.

Kontrolle:

```sql
select column_name
from information_schema.columns
where table_schema = 'meal_private'
  and table_name = 'contributions'
order by ordinal_position;
```

Die Liste muss nun u. a. `reminder_email` und `reminder_consent` enthalten.

**Privatsphäre:** Die bisherigen öffentlichen RPC-Antworten enthalten keine E-Mail-Adressen. Die Adressen befinden sich in der geschützten Tabelle; nur der separate Agenten-Endpunkt liefert fällige Erinnerungsadressen an die Automatisierung. Der Code für Freunde genügt dafür nicht.

## Schritt 2 – Separaten Agenten-Schlüssel erstellen

Auf deinem Mac:

```bash
python3 -c 'import secrets, hashlib; t=secrets.token_urlsafe(32); print("Agent-Token:",t); print("Hash:",hashlib.sha256(t.encode()).hexdigest())'
```

Bewahre den **Agent-Token** privat auf. Er ist nicht der Einladungscode. Nur den Hash in Supabase einsetzen:

```sql
update meal_private.settings
set agent_access_hash = decode('HIER_DEIN_NEUER_HASH', 'hex')
where singleton = true;
```

### Planungszeitraum (optional)

Erst wenn ihr verlässliche Daten habt, könnt ihr den gewünschten Zeitraum setzen. Die folgenden Werte sind Beispiele, keine Annahme über euren tatsächlichen Geburtstermin:

```sql
update meal_private.settings
set plan_start = date '2027-03-08',
    plan_end = date '2027-04-19'
where singleton = true;
```

Ohne gesetzten Zeitraum zeigt der Tagesbericht Beiträge an, bewertet aber keine unbesetzten Tage. Zurücksetzen könnt ihr beide Werte gemeinsam auf `null`.

## Schritt 3 – GitHub-Repository aktualisieren

Neue bzw. zu ersetzende Dateien (nicht das gesamte Repository überschreiben):

```text
essensplan/
├── docs/
│   ├── index.html             ersetzen
│   ├── styles.css             ersetzen
│   ├── app.js                 ersetzen
│   ├── config.js              UNVERÄNDERT behalten!
│   └── .nojekyll              UNVERÄNDERT behalten!
├── agent.py                   neu
├── notifications.sql          neu (optional als Dokumentation)
├── README-Update.md           neu (optional)
├── tests/                     optional
└── .github/
    └── workflows/
        └── coordinator.yml   neu
```

Kopiere die drei Frontend-Dateien in das bestehende `docs/`. Wenn du bereits eigene Designänderungen vorgenommen hast, prüfe die Differenzen und übernimm nur die Änderungen am Erinnerungsformular. Die aktuelle Version enthält weiterhin die Anmeldung per Einladungslink.

Die Datei `coordinator.yml` muss exakt unter `.github/workflows/` im Repository liegen, nicht unter `docs/`. Du kannst sie im GitHub-Webeditor über Add file → Create new file mit dem vollständigen Pfad anlegen. `agent.py` liegt im Stammverzeichnis. Für Python sind keine externen Pakete nötig.

Keine neuen Projekt-URL- oder Datenbank-Admin-Schlüssel in die drei Frontend-Dateien eintragen. Das vorhandene `config.js` bleibt wie bisher.

## Schritt 4 – GitHub Secrets einrichten

Im Repository **Settings → Secrets and variables → Actions → New repository secret**.

| Name | Wert |
|---|---|
| SUPABASE_URL | Deine bestehende HTTPS-Projekt-URL |
| SUPABASE_PUBLISHABLE_KEY | Dein bereits verwendeter öffentlicher API-Schlüssel |
| MEAL_AGENT_TOKEN | Der in Schritt 2 erzeugte **Agent-Token**, nicht der Hash |
| SMTP_HOST | SMTP-Server deines E-Mail-Anbieters |
| SMTP_PORT | Port entsprechend Anbieter, z. B. 465 bei implizitem TLS oder 587 bei STARTTLS |
| SMTP_SECURITY | `ssl` für implizites TLS oder `starttls` für STARTTLS |
| SMTP_USER | SMTP-Benutzername (meist die Absenderadresse) |
| SMTP_PASSWORD | SMTP-Passwort, möglichst separates App-Passwort, falls unterstützt |
| SMTP_FROM | Absenderadresse, optional wenn sie SMTP_USER entspricht |
| OWNER_EMAIL | Deine eigene Empfängeradresse für Berichte und Testmail |

Der Code akzeptiert nur TLS-gesicherten Mailversand. Prüfe die genauen Verbindungsdaten bei deinem E-Mail-Anbieter. Ein separates Versandpostfach bzw. ein App-Passwort ist vorzuziehen; ein Hauptpasswort eröffnet möglicherweise weitreichenden Zugriff aufs Postfach. Der Supabase-Secret-Key bzw. service_role-Key wird ausdrücklich nicht benötigt.

**Noch keine Produktivfreischaltung vornehmen!** Reguläre Zeitplan-Läufe überspringen den Versand, solange die Repository-Variable `MEAL_AUTOMATION_ENABLED` nicht exakt `true` ist. Speichere keine Passwörter, Agenten-Tokens oder Einladungscodes im Git-Repository, in öffentlich sichtbaren Issues oder in Screenshots.

## Schritt 5 – Testen, ohne an Kochende zu senden

1. Öffne im Repository den Bereich **Actions → Essenskoordinator → Run workflow**.
2. Wähle **dry-run**. Der Agent liest die fälligen Jobs aus Supabase, aber es wird weder eine E-Mail gesendet noch ein Versand protokolliert.
3. Wähle **test-owner**. Das verschickt genau eine SMTP-Testnachricht an deine eigene konfigurierte Adresse; es werden keine Koch-Erinnerungen verschickt.
4. Überprüfe, dass die Homepage weiterhin mit Einladungslink lädt. Lege einen Testbeitrag mit **deiner eigenen E-Mail-Adresse** und einem Lieferdatum in zwei Tagen an und wähle die freiwillige Erinnerung aus.
5. Wiederhole zunächst **dry-run**. Der neue Testbeitrag sollte als eine fällige Erinnerung gezählt werden. Im Testmodus werden keine Adressen oder Beitragsdetails in GitHub-Actions-Logs ausgegeben.

Die simulierten Tests können weder dein Live-Supabase noch den realen SMTP-Zugang ersetzen. Die Migration und der erste echte Versand müssen in deinem Projekt geprüft werden.

## Schritt 6 – Produktivbetrieb bewusst freischalten

Wenn die Tests erfolgreich waren:

- GitHub **Settings → Secrets and variables → Actions → Variables → New repository variable**.
- Name: `MEAL_AUTOMATION_ENABLED`
- Wert: `true`

Damit werden die geplanten Workflows aktiv. Alternativ lässt sich einmalig ein Workflow im Modus **send** starten, sofern die Variable gesetzt ist. Achtung: `send` verarbeitet alle zu diesem Zeitpunkt fälligen Erinnerungen, nicht nur den Testbeitrag. Vorher mit dry-run prüfen. Nicht aktivieren, solange ungewollte Test- oder echte Empfänger eingetragen sind.

Anschließend kontrollieren:

```sql
select kind, reference_date, sent_at
from meal_private.notification_log
order by sent_at desc;
```

Hier werden erfolgreich an den SMTP-Server übergebene und quittierte Aufträge sichtbar. Die Quittung bedeutet nicht zwingend, dass der konkrete Empfänger die Mail gelesen oder erhalten hat. Ein erneuter Lauf versendet einen bereits quittierten Auftrag nicht nochmals.

### Testbeitrag entfernen

Im Table Editor zuerst anhand der ID sicherstellen, dass es wirklich der eigene Testbeitrag ist. Den Testbeitrag dann gezielt löschen. Nicht alle Beiträge löschen.

### Pausieren

Setze die GitHub-Variable auf `false` oder deaktiviere den Workflow. Zum Entzug des Agentenzugriffs:

```sql
update meal_private.settings
set agent_access_hash = null
where singleton = true;
```

Bei einer Absage oder einem Widerruf in Supabase den betreffenden Beitrag gezielt bearbeiten oder löschen; zur Abmeldung von E-Mails muss für den Beitrag sowohl `reminder_consent = false` als auch `reminder_email = null` gesetzt werden. Der Versand ermittelt jeweils den aktuellen Stand. Eine bereits zur Zustellung an den SMTP-Server übergebene Nachricht kann nicht zurückgerufen werden.

## Technische Grenzen / Sicherheit

- Die E-Mail-Einwilligung ist freiwillig; eine E-Mail-Adressverifikation und automatische Abmeldelinks gibt es in dieser kleinen Einladungslösung noch nicht. Adressen anderer Personen sollen nicht eingetragen werden. Die Adressen sind nicht in den gemeinsamen JSON-Antworten oder auf GitHub enthalten.
- GitHub Actions führt zeitgesteuerte Jobs nicht garantiert minutengenau aus. In öffentlichen Repositories können geplante Workflows nach 60 Tagen ohne Repository-Aktivität deaktiviert werden. Kostenlose Supabase-Projekte können bei Inaktivität pausieren. Während der Organisation auf Fehler bzw. Deaktivierungen achten.
- Der Versand ist auf geringe Mengen für Freunde und Familie ausgelegt. Bei einem Abbruch nach SMTP-Annahme, aber vor Speicherung der Quittung, kann beim nächsten Lauf im Einzelfall eine doppelte Mail entstehen. Ein SMTP-Akzeptanzcode garantiert keine Zustellung.
- Das Einrichten eines eigenen Agenten-Tokens beschränkt die zugänglichen Daten im Vergleich zu einem Supabase-Admin-Key, bietet jedoch keine Rate-Limits gegen missbräuchliche Nutzung eines bekannt gewordenen Einladungscodes.
- Es gibt noch keine sofortigen Einzelbenachrichtigungen bei Änderungen und keine Selbstbedienungs-Absage im Browser. Der Tagesbericht meldet neue Beiträge; ihr könnt Änderungen mit den Helfenden besprechen und im Table Editor vornehmen.
- Wenn das Wochenbett vorbei ist, geplante Workflows abschalten, nicht mehr benötigte E-Mail-Adressen und alte Beiträge löschen und die Einladung bzw. den Agenten-Token deaktivieren.
- Beim ersten Live-Test wurden noch keine echten Nachrichten durch uns verschickt.

## Lokale Entwicklungstests

Aus dem Verzeichnis dieses Updates:

```bash
python3 -m unittest discover -s tests -p 'test_agent.py' -v
node tests/test_frontend.cjs
```

Beide Testreihen verwenden simulierte Schnittstellen und lösen keinen externen Versand aus.
