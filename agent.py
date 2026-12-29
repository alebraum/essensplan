#!/usr/bin/env python3
"""Regelbasierter Essenskoordinator. Keine externen Python-Pakete erforderlich."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import smtplib
import ssl
import sys
import urllib.error
import urllib.parse
import urllib.request
from datetime import date
from email.message import EmailMessage
from typing import Any


class AgentError(Exception):
    """Eine Fehlermeldung, die keine Zugangsdaten oder privaten Inhalte enthält."""


def required(name: str) -> str:
    value = os.environ.get(name, "")
    if not value:
        raise AgentError(f"Umgebungsvariable fehlt: {name}")
    return value


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise AgentError("Unerwartete API-Weiterleitung.")


class Supabase:
    def __init__(self) -> None:
        self.url = required("SUPABASE_URL").rstrip("/")
        parsed = urllib.parse.urlsplit(self.url)
        if (parsed.scheme != "https" or not parsed.hostname
                or not re.fullmatch(r"[a-z0-9-]+\.supabase\.co", parsed.hostname)
                or parsed.path or parsed.query or parsed.fragment or parsed.username):
            raise AgentError("SUPABASE_URL muss die HTTPS-Projekt-URL sein.")
        self.key = required("SUPABASE_PUBLISHABLE_KEY").strip()
        self.token = required("MEAL_AGENT_TOKEN").strip()
        if len(self.token) < 32:
            raise AgentError("MEAL_AGENT_TOKEN ist zu kurz.")
        self.opener = urllib.request.build_opener(NoRedirect())

    def rpc(self, function: str, values: dict[str, Any] | None = None) -> Any:
        data = {"p_token": self.token, **(values or {})}
        headers = {"apikey": self.key, "Content-Type": "application/json",
                   "Accept": "application/json"}
        # Für den modernen Publishable Key genügt der apikey-Header.
        if self.key.count(".") == 2:
            headers["Authorization"] = "Bearer " + self.key
        request = urllib.request.Request(
            f"{self.url}/rest/v1/rpc/{function}",
            data=json.dumps(data).encode("utf-8"), headers=headers, method="POST",
        )
        try:
            with self.opener.open(request, timeout=25) as response:
                return json.load(response)
        except urllib.error.HTTPError as error:
            # Nie HTTP-Antwortkörper, Zugangsdaten oder persönliche Daten ausgeben.
            raise AgentError(f"Supabase-API: HTTP {error.code} ({function}).") from None
        except (urllib.error.URLError, OSError, ValueError):
            raise AgentError(f"Supabase-API nicht erreichbar oder ungültige Antwort ({function}).") from None

    def jobs(self) -> dict[str, Any]:
        result = self.rpc("meal_agent_get_jobs")
        if not isinstance(result, dict) or not isinstance(result.get("reminders"), list):
            raise AgentError("Ungültige Auftragsliste der Datenbank.")
        return result

    def mark_sent(self, job: dict[str, Any], kind: str) -> None:
        result = self.rpc("meal_agent_mark_sent", {
            "p_job_key": job["job_key"], "p_kind": kind,
            "p_reference_date": job["reference_date"],
        })
        if result is not True:
            raise AgentError("Die Versandquittung wurde nicht bestätigt.")


# Nur ein einzelner, normaler Mailbox-Empfänger je Nachricht.
# Keine Display-Namen, Kommentare, Verteilerlisten oder Steuerzeichen.
def mailbox(value: str) -> str:
    if len(value) > 254 or not re.fullmatch(r"[^\s@<>,;:\"()]+@[^\s@<>,;:\"()]+\.[^\s@<>,;:\"()]+", value):
        raise AgentError("Ungültige E-Mail-Adresse.")
    return value


class Mailer:
    def __init__(self) -> None:
        self.host = required("SMTP_HOST").strip()
        self.user = required("SMTP_USER").strip()
        self.password = required("SMTP_PASSWORD")
        self.sender = mailbox(os.environ.get("SMTP_FROM", "").strip() or self.user)
        self.owner = mailbox(required("OWNER_EMAIL").strip())
        self.security = (os.environ.get("SMTP_SECURITY") or "ssl").lower()
        if self.security not in ("ssl", "starttls"):
            raise AgentError("SMTP_SECURITY muss ssl oder starttls sein.")
        try:
            self.port = int(os.environ.get("SMTP_PORT") or ("465" if self.security == "ssl" else "587"))
        except ValueError:
            raise AgentError("SMTP_PORT ist ungültig.") from None
        if not 1 <= self.port <= 65535:
            raise AgentError("SMTP_PORT ist ungültig.")

    def send(self, recipient: str, subject: str, body: str, job_key: str) -> None:
        recipient = mailbox(recipient)
        message = EmailMessage()
        message["From"] = self.sender
        message["To"] = recipient
        message["Subject"] = subject
        # Derselbe Auftrag behält dieselbe Message-ID. Dies ist keine Garantie
        # für genau einmalige Zustellung, hilft aber bei der Zuordnung.
        ident = hashlib.sha256((self.sender + ":" + job_key).encode()).hexdigest()[:32]
        message["Message-ID"] = f"<essensplan-{ident}@{self.sender.rsplit('@', 1)[1]}>"
        message.set_content(body)
        context = ssl.create_default_context()
        smtp = None
        try:
            if self.security == "ssl":
                smtp = smtplib.SMTP_SSL(self.host, self.port, context=context, timeout=25)
            else:
                smtp = smtplib.SMTP(self.host, self.port, timeout=25)
                smtp.ehlo()
                smtp.starttls(context=context)
                smtp.ehlo()
            smtp.login(self.user, self.password)
            refused = smtp.send_message(message, from_addr=self.sender, to_addrs=[recipient])
            if refused:
                raise AgentError("SMTP-Server hat den Empfänger abgelehnt.")
        except (smtplib.SMTPException, OSError, UnicodeError):
            # Keine SMTP-Debugausgabe, Adressen oder Rückmeldungen mit privaten Daten.
            raise AgentError("SMTP-Versand fehlgeschlagen. Zugangsdaten und Mailserver prüfen.") from None
        finally:
            if smtp:
                # Ein Fehler beim Schließen nach erfolgreicher SMTP-Annahme
                # soll nicht fälschlich zu einem erneuten Versand führen.
                try:
                    smtp.quit()
                except (smtplib.SMTPException, OSError):
                    smtp.close()


def german_date(value: str | None) -> str:
    if not value:
        return "Datum noch offen"
    d = date.fromisoformat(value)
    weekday = ["Mo.", "Di.", "Mi.", "Do.", "Fr.", "Sa.", "So."][d.weekday()]
    return f"{weekday}, {d:%d.%m.%Y}"


def meal_line(item: dict[str, Any]) -> str:
    portions = f" ({item['portions']} Portionen)" if item.get("portions") else ""
    return f"• {german_date(item.get('meal_date'))}: {item['given_name']} – {item['dish']}{portions}"


def reminder_content(item: dict[str, Any], today: str) -> tuple[str, str]:
    due = date.fromisoformat(item["reference_date"])
    delta = (due - date.fromisoformat(today)).days
    when = {0: "heute", 1: "morgen", 2: "übermorgen"}.get(delta, "demnächst")
    portions = f"\nPortionen: {item['portions']}" if item.get("portions") else ""
    return (
        "Erinnerung an deinen Essensbeitrag",
        f"Hallo {item['given_name']},\n\n"
        f"eine freundliche Erinnerung: Du hast dich für {when} zum Kochen eingetragen.\n\n"
        f"Termin: {german_date(item['reference_date'])}\n"
        f"Gericht: {item['dish']}{portions}\n\n"
        "Falls sich etwas ändert oder du keine weiteren Erinnerungen möchtest, "
        "melde dich bitte bei der Familie.\n\nDanke für deine Unterstützung!\n"
        "Ein Topf voll Liebe\n"
    )


def digest_content(job: dict[str, Any]) -> tuple[str, str]:
    lines = ["Hallo!", "", "Hier ist die Übersicht eures Essensplans.", "",
             "Neue Beiträge (seit dem letzten Bericht bis gestern):"]
    lines += [meal_line(x) for x in job["new_contributions"]] or ["Keine neuen Beiträge."]
    lines += ["", "Geplante Beiträge in den nächsten sieben Tagen:"]
    lines += [meal_line(x) for x in job["upcoming"]] or ["Noch keine terminierten Beiträge."]
    lines += ["", "Tage ohne eingetragenen Beitrag:"]
    if not job["planning_window_configured"]:
        lines += ["Der Planungszeitraum ist noch nicht festgelegt. Daher werden keine Versorgungslücken bewertet."]
    else:
        lines += [f"• {german_date(x)}" for x in job["open_days"]] or ["Keine offenen Tage im betrachteten Planungszeitraum."]
    lines += ["", f"Beiträge ohne festen Termin: {job['undated_count']}",
              "", "Ein Topf voll Liebe – automatische Übersicht"]
    return f"Essensplan – Übersicht {german_date(job['reference_date'])}", "\n".join(lines) + "\n"


def process_jobs(api: Any, mailer: Any | None, dry_run: bool) -> int:
    result = api.jobs()
    reminders = result["reminders"]
    digest = result.get("owner_digest")
    print(f"Fällige Koch-Erinnerungen: {len(reminders)}; Familienübersicht: {int(digest is not None)}.")
    if dry_run:
        print("Testlauf: keine E-Mail versendet und keine Aufträge quittiert.")
        return 0
    if mailer is None:
        raise AgentError("SMTP ist nicht konfiguriert.")
    failures = 0
    sent = 0

    # Nach SMTP-Annahme wird die Quittung direkt in der Datenbank gespeichert.
    # Bei einem Fehler läuft der übrige Stapel weiter; die fehlenden Quittungen
    # lassen den nächsten Lauf erneut versuchen (solange der Termin nicht vorbei ist).
    def send_job(job, kind, recipient, content):
        nonlocal sent, failures
        try:
            subject, body = content
            mailer.send(recipient, subject, body, job["job_key"])
        except (AgentError, ValueError, KeyError, TypeError):
            print(f"Versand eines Auftrags fehlgeschlagen ({kind}); keine Quittung.")
            failures += 1
            return
        try:
            api.mark_sent(job, kind)
            sent += 1
        except (AgentError, ValueError, KeyError, TypeError):
            print(f"SMTP-Annahme erfolgt, aber Quittung fehlgeschlagen ({kind}); doppelte E-Mail bei Wiederholung möglich.")
            failures += 1

    for job in reminders:
        send_job(job, "reminder", job["email"], reminder_content(job, result["today"]))
    if digest is not None:
        send_job(digest, "owner_digest", mailer.owner, digest_content(digest))
    print(f"Erfolgreich quittiert: {sent}; Fehler: {failures}.")
    return 1 if failures else 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Essensplan-Erinnerungen und Familienübersicht")
    parser.add_argument("--mode", choices=["dry-run", "test-owner", "send"], default="dry-run")
    args = parser.parse_args()
    try:
        if args.mode == "test-owner":
            mailer = Mailer()
            mailer.send(mailer.owner, "Essensplan – Testnachricht",
                        "Der SMTP-Versand für euren Essensplan funktioniert.\n",
                        "owner-test-" + date.today().isoformat())
            print("SMTP-Testnachricht wurde an das konfigurierte Familienpostfach übergeben.")
            return 0
        api = Supabase()
        if args.mode == "dry-run":
            return process_jobs(api, None, dry_run=True)
        if os.environ.get("MEAL_AUTOMATION_ENABLED", "").lower() != "true":
            raise AgentError("Echter Versand ist noch nicht freigeschaltet (MEAL_AUTOMATION_ENABLED).")
        return process_jobs(api, Mailer(), dry_run=False)
    except AgentError as error:
        print(str(error), file=sys.stderr)
        return 1
    except (ValueError, KeyError, TypeError, OSError):
        print("Unerwartete Daten oder Konfiguration. Verarbeitung abgebrochen, keine privaten Inhalte protokolliert.", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
