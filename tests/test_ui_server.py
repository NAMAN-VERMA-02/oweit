import http.client
import json
import threading
from datetime import date, datetime, timedelta

import pytest

from oweit import store, ui
from oweit.extract import Promise

CFG = {
    "day_start": "09:00",
    "day_end": "22:00",
    "digest_after": "10:00",
    "packed_ratio": 0.7,
    "min_slot_minutes": 20,
}


@pytest.fixture
def server(tmp_path):
    db = tmp_path / "o.db"
    conn = store.connect(db)
    p = Promise(
        "Riya",
        "send the notes",
        date.today() + timedelta(days=30),
        "by Friday",
        "I'll send the notes by Friday",
    )
    store.add_promise(conn, "k1", "whatsapp", datetime(2026, 11, 28, 20, 0), p, date.today())
    conn.commit()
    conn.close()
    httpd, token = ui.make_server(db, CFG)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    yield httpd.server_address[1], token, db
    httpd.shutdown()
    httpd.server_close()


def call(port, method, path, token=None, host=None, body=None):
    c = http.client.HTTPConnection("127.0.0.1", port)
    headers = {"Host": host or f"127.0.0.1:{port}"}
    if token is not None:
        headers["X-Token"] = token
    if body is not None:
        headers["Content-Type"] = "application/json"
    c.request(method, path, json.dumps(body) if body is not None else None, headers)
    r = c.getresponse()
    data = r.read()
    c.close()
    return r.status, data


def test_api_needs_the_token(server):
    port, token, _ = server
    assert call(port, "GET", "/api/state")[0] == 403
    assert call(port, "GET", "/api/state", token="wrong")[0] == 403
    assert call(port, "POST", "/api/done", token="wrong", body={"id": 1})[0] == 403


def test_bad_host_is_refused(server):
    port, token, _ = server
    assert call(port, "GET", "/api/state", token=token, host="evil.example")[0] == 403
    assert call(port, "GET", "/", host="evil.example")[0] == 403
    assert call(port, "GET", "/", host=f"localhost:{port}")[0] == 200


def test_state_lists_promises(server):
    port, token, _ = server
    status, data = call(port, "GET", "/api/state", token=token)
    state = json.loads(data)
    assert status == 200 and state["imported"]
    assert [(p["to"], p["group"]) for p in state["promises"]] == [("Riya", "later")]


def test_static_traversal_is_refused(server):
    port, _, _ = server
    for path in (
        "/../pyproject.toml",
        "/%2e%2e/store.py",
        "/..%5cstore.py",
        "/fonts/../../store.py",
    ):
        assert call(port, "GET", path)[0] == 404
    assert call(port, "GET", "/app.js")[0] == 200


def test_done_and_snooze_use_the_store(server):
    port, token, db = server
    assert call(port, "POST", "/api/snooze", token=token, body={"id": 1, "days": 3})[0] == 400
    assert call(port, "POST", "/api/snooze", token=token, body={"id": 1, "days": 7})[0] == 200
    assert call(port, "POST", "/api/done", token=token, body={"id": 99})[0] == 404
    assert call(port, "POST", "/api/done", token=token, body={"id": 1})[0] == 200
    conn = store.connect(db)
    row = conn.execute("SELECT status, remind_on FROM promises").fetchone()
    assert row["status"] == "done" and row["remind_on"] > date.today().isoformat()


def test_missing_db_is_the_empty_state(tmp_path):
    state = ui.snapshot(tmp_path / "nope.db", CFG)
    assert not state["imported"] and state["promises"] == []
    assert not (tmp_path / "nope.db").exists()


def test_database_path_that_is_a_folder_is_an_error(tmp_path):
    with pytest.raises(OSError, match="folder"):
        ui.snapshot(tmp_path, CFG)


def test_demo_needs_the_token_and_swaps_in_a_temp_copy(server):
    port, token, db = server
    assert call(port, "POST", "/api/demo", body={})[0] == 403
    assert call(port, "POST", "/api/demo", token="wrong", body={})[0] == 403
    assert call(port, "POST", "/api/demo", token=token, body={})[0] == 200
    state = json.loads(call(port, "GET", "/api/state", token=token)[1])
    assert state["demo"] and len(state["promises"]) > 10
    assert state["db"] != str(db)
    assert call(port, "POST", "/api/done", token=token, body={"id": 1})[0] == 200
    conn = store.connect(db)  # the real file never saw the write
    assert conn.execute("SELECT status FROM promises").fetchone()["status"] == "open"


def test_demo_never_opens_the_default_path(tmp_path):
    sentinel = tmp_path / "real" / "oweit.db"
    httpd, token = ui.make_server(sentinel, CFG, demo=True)
    try:
        threading.Thread(target=httpd.serve_forever, daemon=True).start()
        port = httpd.server_address[1]
        state = json.loads(call(port, "GET", "/api/state", token=token)[1])
        assert state["demo"] and state["db"] != str(sentinel)
        demo_dir = httpd.session.demo_dir
        assert demo_dir.name.startswith("oweit-demo-") and demo_dir.is_dir()
        assert call(port, "POST", "/api/snooze", token=token, body={"id": 1, "days": 1})[0] == 200
    finally:
        httpd.shutdown()
        httpd.server_close()
        httpd.session.cleanup()
    assert not sentinel.exists() and not sentinel.parent.exists()
    assert not demo_dir.exists()
