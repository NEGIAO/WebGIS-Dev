"""SMTP transport tests: credentials and messages must only follow TLS setup."""

import smtplib
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from api.auth import email_service


class _FakeSmtp:
    def __init__(self, events, *, starttls_error=None):
        self.events = events
        self.starttls_error = starttls_error

    def ehlo(self):
        self.events.append("ehlo")

    def starttls(self, **kwargs):
        self.events.append("starttls")
        if self.starttls_error:
            raise self.starttls_error

    def login(self, *_args):
        self.events.append("login")

    def sendmail(self, *_args):
        self.events.append("sendmail")

    def quit(self):
        self.events.append("quit")


def _configure(monkeypatch, port):
    monkeypatch.setattr(
        email_service,
        "_smtp_config",
        lambda: ("smtp.example.test", port, "sender@example.test", "", "password"),
    )
    monkeypatch.setattr(email_service.time, "sleep", lambda _seconds: None)


def test_port_80_upgrades_to_tls_before_authentication(monkeypatch):
    _configure(monkeypatch, 80)
    events = []
    fake = _FakeSmtp(events)
    monkeypatch.setattr(email_service.smtplib, "SMTP", lambda *_a, **_kw: fake)

    assert email_service._send_email_sync("to@example.test", "subject", "body")
    assert events.index("starttls") < events.index("login") < events.index("sendmail")
    assert events.count("ehlo") == 2


def test_port_465_uses_implicit_tls_transport(monkeypatch):
    _configure(monkeypatch, 465)
    events = []
    fake = _FakeSmtp(events)

    def make_ssl(*args, **kwargs):
        events.append(("smtp_ssl", args[1], kwargs.get("context")))
        return fake

    def reject_plain(*_args, **_kwargs):
        raise AssertionError("465 must not open a plaintext SMTP transport")

    monkeypatch.setattr(email_service.smtplib, "SMTP_SSL", make_ssl)
    monkeypatch.setattr(email_service.smtplib, "SMTP", reject_plain)

    assert email_service._send_email_sync("to@example.test", "subject", "body")
    assert events[0][0:2] == ("smtp_ssl", 465)
    assert events.index("login") < events.index("sendmail")
    assert "starttls" not in events


def test_starttls_unavailable_fails_closed_without_auth_or_send(monkeypatch):
    _configure(monkeypatch, 80)
    events = []
    instances = []

    def make_plain(*_args, **_kwargs):
        fake = _FakeSmtp(
            events,
            starttls_error=smtplib.SMTPNotSupportedError("STARTTLS unavailable"),
        )
        instances.append(fake)
        return fake

    monkeypatch.setattr(email_service.smtplib, "SMTP", make_plain)

    assert not email_service._send_email_sync("to@example.test", "subject", "body")
    assert len(instances) == 3  # retries do not weaken the TLS requirement
    assert events.count("starttls") == 3
    assert "login" not in events
    assert "sendmail" not in events
