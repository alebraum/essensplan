import copy
import contextlib
import io
import os
import unittest
from unittest.mock import patch

import agent

TODAY = "2027-03-08"
JOB = {
    "job_key": "reminder:example:2027-03-10",
    "reference_date": "2027-03-10",
    "given_name": "Testperson",
    "dish": "Kartoffelsuppe",
    "email": "test@example.com",
    "portions": 4,
}
DIGEST = {
    "job_key": "digest:2027-03-08",
    "reference_date": TODAY,
    "new_contributions": [{"given_name": "T", "dish": "Suppe", "meal_date": None, "portions": 3}],
    "upcoming": [{"given_name": "T", "dish": "Suppe", "meal_date": "2027-03-10", "portions": 3}],
    "open_days": ["2027-03-09"],
    "undated_count": 1,
    "planning_window_configured": True,
    "since_date": "2027-03-07",
}


class MockAPI:
    def __init__(self, fail_mark=False):
        self.marked = []
        self.fail_mark = fail_mark

    def jobs(self):
        # Simuliert die datenbankseitige Filterung anhand der Quittungen.
        keys = {x[0] for x in self.marked}
        return {
            "today": TODAY,
            "reminders": [] if JOB["job_key"] in keys else [copy.deepcopy(JOB)],
            "owner_digest": None if DIGEST["job_key"] in keys else copy.deepcopy(DIGEST),
        }

    def mark_sent(self, job, kind):
        if self.fail_mark and kind == "reminder":
            raise agent.AgentError("Test failure")
        self.marked.append((job["job_key"], kind))


class MockMailer:
    owner = "owner@example.com"

    def __init__(self, fail_recipient=None):
        self.sent = []
        self.fail_recipient = fail_recipient

    def send(self, recipient, subject, body, job_key):
        if recipient == self.fail_recipient:
            raise agent.AgentError("Test failure")
        self.sent.append((recipient, subject, body, job_key))


class CoordinatorTests(unittest.TestCase):
    def run_quiet(self, api, mailer, dry_run):
        with contextlib.redirect_stdout(io.StringIO()) as out:
            result = agent.process_jobs(api, mailer, dry_run)
        # Die Ausgabe darf keine persönlichen Inhalte oder Mailadressen enthalten.
        self.assertNotIn("test@example.com", out.getvalue())
        self.assertNotIn("Kartoffelsuppe", out.getvalue())
        return result

    def test_reminder_content(self):
        _, body = agent.reminder_content(JOB, TODAY)
        self.assertIn("übermorgen", body)
        self.assertIn("10.03.2027", body)
        self.assertIn("Kartoffelsuppe", body)
        _, late = agent.reminder_content(JOB, "2027-03-09")
        self.assertIn("morgen", late)
        _, same_day = agent.reminder_content(JOB, "2027-03-10")
        self.assertIn("heute", same_day)

    def test_dry_run_does_not_send_or_mark(self):
        api, m = MockAPI(), MockMailer()
        self.assertEqual(self.run_quiet(api, m, True), 0)
        self.assertFalse(m.sent)
        self.assertFalse(api.marked)

    def test_actual_send_and_repeat(self):
        api, m = MockAPI(), MockMailer()
        self.assertEqual(self.run_quiet(api, m, False), 0)
        self.assertEqual(len(m.sent), 2)
        self.assertEqual(m.sent[0][0], JOB["email"])
        self.assertEqual(m.sent[1][0], m.owner)
        self.assertIn("09.03.2027", m.sent[1][2])
        self.assertNotIn(JOB["email"], m.sent[1][2])
        self.assertEqual(len(api.marked), 2)
        self.assertEqual(self.run_quiet(api, m, False), 0)
        self.assertEqual(len(m.sent), 2)

    def test_smtp_failure_does_not_mark_failed_job(self):
        api, m = MockAPI(), MockMailer(fail_recipient=JOB["email"])
        self.assertEqual(self.run_quiet(api, m, False), 1)
        self.assertEqual(len(api.marked), 1)
        self.assertEqual(api.marked[0][1], "owner_digest")

    def test_mark_failure_is_reported(self):
        api, m = MockAPI(fail_mark=True), MockMailer()
        self.assertEqual(self.run_quiet(api, m, False), 1)
        self.assertEqual(len(m.sent), 2)
        self.assertEqual(len(api.marked), 1)

    def test_validation(self):
        self.assertEqual(agent.mailbox("person@example.com"), "person@example.com")
        for value in ("x", "a@example.com,b@example.com", "x@example.com\nBcc: other@example.com"):
            with self.assertRaises(agent.AgentError):
                agent.mailbox(value)

    def test_no_plan_window(self):
        job = dict(DIGEST, planning_window_configured=False, open_days=[])
        _, body = agent.digest_content(job)
        self.assertIn("noch nicht festgelegt", body)

    def test_smtp_defaults_and_ssl_mode(self):
        env = {
            "SMTP_HOST": "smtp.example.com", "SMTP_PORT": "", "SMTP_SECURITY": "",
            "SMTP_USER": "test@example.com", "SMTP_PASSWORD": "fake-secret-for-test",
            "SMTP_FROM": "", "OWNER_EMAIL": "owner@example.com",
        }
        with patch.dict(os.environ, env, clear=True), patch("agent.smtplib.SMTP_SSL") as smtp:
            mailer = agent.Mailer()
            self.assertEqual(mailer.port, 465)
            smtp.return_value.send_message.return_value = {}
            mailer.send("owner@example.com", "Test", "Test body", "test-job")
            smtp.return_value.login.assert_called_once()
            smtp.return_value.send_message.assert_called_once()

    def test_smtp_starttls_mode(self):
        env = {
            "SMTP_HOST":"smtp.example.com", "SMTP_PORT":"587", "SMTP_SECURITY":"starttls",
            "SMTP_USER":"test@example.com", "SMTP_PASSWORD":"fake-secret-for-test",
            "OWNER_EMAIL":"owner@example.com",
        }
        with patch.dict(os.environ, env, clear=True), patch("agent.smtplib.SMTP") as smtp:
            mailer = agent.Mailer()
            smtp.return_value.send_message.return_value = {}
            mailer.send("owner@example.com", "Test", "Test body", "test-job")
            smtp.return_value.starttls.assert_called_once()
            smtp.return_value.login.assert_called_once()


if __name__ == "__main__":
    unittest.main()
