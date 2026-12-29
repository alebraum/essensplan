# Ein Topf voll Liebe – Essensplan

Eine kleine deutschsprachige Website für die Koordination privater Essensbeiträge. Frontend: HTML/CSS/JavaScript (GitHub Pages), Daten: Supabase/PostgreSQL. Gäste brauchen kein GitHub- oder Supabase-Konto. Ein gemeinsamer Einladungscode schützt die Daten vor den meisten zufälligen Besuchern; er ist für eine kleine vertraute Gruppe gedacht, nicht als Ersatz für Einzelkonten und starke Zugangskontrollen.

## 1. Vorschau

Lokal aus diesem Ordner starten:

```bash
python3 -m http.server 8000
```

[http://localhost:8000/?demo=1](http://localhost:8000/?demo=1) zeigt die Vorschau mit **Beispielwünschen**. Beiträge in dieser Vorschau bleiben nur im Speicher des aktuellen Tabs; sie werden nicht an jemanden übertragen und gehen beim Neuladen verloren.

## 2. Gemeinsame Datenbank einrichten

1. In Supabase ein eigenes Projekt anlegen, möglichst mit Datenbankregion in der EU.
2. Im SQL Editor den gesamten Inhalt von `supabase.sql` ausführen.
3. Im SQL Editor separat die folgenden Daten setzen. Die Tabelle `meal_private.wishes` ist zunächst leer. **Den echten Code nur dort einsetzen, niemals in GitHub hochladen.** Verwende einen eigenen zufälligen, langen Einladungscode (mindestens 16 Zeichen). Du kannst z. B. lokal mit `python3 -c "import secrets; print(secrets.token_urlsafe(24))"` einen erzeugen.

```sql
update meal_private.settings
set access_hash = sha256(convert_to('HIER_DEIN_ZUFAELLIGER_CODE', 'UTF8')),
    intro = 'Danke, dass ihr uns in der ersten Zeit unterstützt!',
    notes = 'Hier könnt ihr Unverträglichkeiten oder Hinweise ergänzen.'
where singleton;
```

4. Die gewünschten Gerichte in der Tabelle `meal_private.wishes` anlegen. Zum Beispiel (frei anpassbare Beispieldaten):

```sql
insert into meal_private.wishes (title, detail, sort_order)
values
  ('Gemüselasagne', 'Gerne zum Einfrieren.', 10),
  ('Linsencurry', 'Bitte mild, gerne mit Reis.', 20),
  ('Suppen und Eintöpfe', 'Gut zum Aufwärmen.', 30);
```

5. In den Projekteinstellungen von Supabase die Project URL (z. B. `https://<projekt>.supabase.co`) und den **Publishable Key** (alternativ den alten öffentlichen anon-Key) kopieren.
6. Die beiden Werte in `config.js` einsetzen. Der Publishable Key ist für das Frontend vorgesehen. **Keinesfalls Secret-Key, service_role-Key, Datenbankpasswort oder Einladungscode ins Repository schreiben.**
7. Die Supabase Data API muss aktiv sein und die beiden öffentlichen RPC-Funktionen erreichbar machen. Die privaten Tabellen sollen nicht in den exponierten API-Schemas liegen.

## 3. GitHub Pages veröffentlichen

Im GitHub-Konto ein neues Repository z. B. `essensplan` anlegen. Nur die folgenden Dateien in dessen Wurzel laden:

- `index.html`
- `styles.css`
- `app.js`
- `config.js`
- `.nojekyll`

Unter **Settings → Pages → Build and deployment → Deploy from a branch** die Branch `main` und den Ordner `/ (root)` wählen, dann speichern. GitHub zeigt die fertige URL an.

GitHub Pages kann öffentlich erreichbar sein. Die HTML-Seite soll daher keine Namen, Adressen, privaten Termine oder vertraulichen Hinweise enthalten. Die Datenbank schützt sowohl die Essenswünsche als auch die Beitragsdaten hinter dem Einladungscode. Die Anmeldemaske selbst ist öffentlich; `noindex` ist keine Zugriffskontrolle.

## 4. End-to-End prüfen

- Den veröffentlichten Link ohne Code öffnen: Es muss nur die Zugriffsschranke erscheinen.
- Einen falschen Code eingeben: Zugriff muss abgelehnt werden.
- Richtigen Code eingeben: Wünsche werden geladen.
- Testbeitrag eintragen und in einem zweiten Browser mit Code aktualisieren: Der Beitrag muss sichtbar sein.
- Testbeitrag vor Teilen des Links im Supabase SQL Editor gezielt löschen.
- Link und Einladungscode nur mit den Helfenden teilen, vorzugsweise getrennt.

Die tatsächliche Live-Verbindung setzt ein Supabase-Projekt und eine Bereitstellung bei GitHub voraus. Es gibt absichtlich keinen localStorage-Ersatz für die gemeinsamen Daten. Die Demo wird ausschließlich über `?demo=1` geöffnet.

## 5. Verwaltung

### Wünsche

Wünsche im Supabase SQL Editor oder Table Editor (Schema `meal_private`, Tabelle `wishes`) verwalten. Die Spalte `sort_order` bestimmt die Reihenfolge.

```sql
select * from meal_private.wishes order by sort_order, title;
```

Neuen Wunsch hinzufügen:

```sql
insert into meal_private.wishes (title, detail, sort_order)
values ('Kürbisrisotto', 'Gerne mit Parmesan.', 40);
```

Einen bestimmten Wunsch anhand seiner ID bearbeiten:

```sql
update meal_private.wishes
set detail = 'Gerne mit Parmesan und Salbei.'
where id = '<ID DES WUNSCHES>';
```

Nach der Änderung im Browser aktualisieren. Der Wunsch erscheint aus derselben Datenbank wie die Essensbeiträge. Es gibt keine öffentliche Textdatei mehr; ein eigener Admin-Bereich wäre eine spätere Erweiterung.

### Private Hinweise

Private Hinweise später im Supabase SQL Editor aktualisieren:

```sql
update meal_private.settings
set notes = 'Weitere Hinweise'
where singleton;
```

Beiträge ansehen:

```sql
select * from meal_private.contributions order by meal_date nulls last, created_at;
```

Einen bestimmten falsch eingetragenen Beitrag anhand seiner ID bearbeiten oder löschen, etwa über einen gezielten `UPDATE` oder `DELETE` im SQL Editor. Nach Abschluss der Essensorganisation persönliche Daten löschen und den Einladungscode deaktivieren:

```sql
update meal_private.settings set access_hash = null where singleton;
-- Nur nach eigener Prüfung und wenn ihr alle Beiträge wirklich löschen wollt:
-- delete from meal_private.contributions;
```

**Grenzen der ersten Version:** Alle Eingeladenen sehen die Beiträge der Gruppe. Es gibt noch keine Einzelkonten, E-Mail-Adressen, selbstständige Bearbeitung oder Absage, Erinnerungen, Bot-Schutz mit Rate-Limiting oder automatische Kalenderzuweisung. Bei kompromittiertem Code diesen durch einen neuen ersetzen. Keine medizinischen Details, Adressen oder vertraulichen Informationen in Freitext eingeben. Die geplante spätere Automatisierung kann über GitHub Actions mit einem separaten, serverseitigen Zugang ergänzt werden.
