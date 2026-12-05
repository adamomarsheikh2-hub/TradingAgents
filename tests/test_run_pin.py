"""The 6-digit run PIN: required to start runs, locked after repeated wrong tries."""

import pytest

pytest.importorskip("fastapi")

from fastapi import HTTPException  # noqa: E402

from server import app as server_app  # noqa: E402


@pytest.fixture(autouse=True)
def clean(monkeypatch):
    monkeypatch.delenv("RUN_PIN", raising=False)
    monkeypatch.delenv("APP_PASSWORD", raising=False)
    server_app._PIN_FAILS.clear()
    yield
    server_app._PIN_FAILS.clear()


@pytest.mark.unit
def test_without_a_pin_set_runs_are_refused_but_reads_are_not():
    with pytest.raises(HTTPException) as e:
        server_app._check_password("123456", required=True)
    assert e.value.status_code == 403 and "RUN_PIN" in e.value.detail
    server_app._check_password(None)   # an optional check passes


@pytest.mark.unit
def test_the_right_pin_passes_and_a_wrong_one_counts_down(monkeypatch):
    monkeypatch.setenv("RUN_PIN", "482913")
    server_app._check_password("482913", required=True)
    with pytest.raises(HTTPException) as e:
        server_app._check_password("000000", required=True)
    assert e.value.status_code == 401 and "4 tries left" in e.value.detail


@pytest.mark.unit
def test_five_wrong_pins_lock_it_even_for_the_right_one(monkeypatch):
    monkeypatch.setenv("RUN_PIN", "482913")
    for _ in range(5):
        with pytest.raises(HTTPException):
            server_app._check_password("111111", required=True)
    with pytest.raises(HTTPException) as e:
        server_app._check_password("482913", required=True)
    assert e.value.status_code == 429


@pytest.mark.unit
def test_the_old_app_password_still_works(monkeypatch):
    monkeypatch.setenv("APP_PASSWORD", "654321")
    server_app._check_password("654321", required=True)
