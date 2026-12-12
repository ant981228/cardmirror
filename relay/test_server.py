"""Room stream slot tests for relay/server.py.

Runs a real uvicorn in-process (SSE streams only behave like production
in a real server) against a throwaway SQLite file:

    cd relay
    python -m venv .venv && .venv/Scripts/pip install -r requirements.txt httpx
    .venv/Scripts/python -m unittest -v test_server.py

An open test stream stands in for one a proxy kept open after the app
dropped: either way the server still counts it.
"""

import importlib.util
import logging
import os
import pathlib
import socket
import tempfile
import threading
import time
import unittest
import uuid

import httpx
import uvicorn
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.compiler import compiles

HERE = pathlib.Path(__file__).resolve().parent
TOKEN = "test-token-" + uuid.uuid4().hex
AUTH = {"Authorization": f"Bearer {TOKEN}"}
logging.getLogger("httpx").setLevel(logging.WARNING)


@compiles(JSONB, "sqlite")
def _jsonb_on_sqlite(_type, _compiler, **_kw):
    return "JSON"


def load_server(db_path: str):
    """Import a fresh copy of server.py (it reads its env at import time)."""
    os.environ["RELAY_TOKEN"] = TOKEN
    os.environ["DATABASE_URL"] = "sqlite:///" + db_path
    name = f"relay_server_{uuid.uuid4().hex}"
    spec = importlib.util.spec_from_file_location(name, HERE / "server.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class RoomStreamSlots(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.srv = load_server(os.path.join(cls.tmp.name, "relay.db"))
        port = free_port()
        cls.base = f"http://127.0.0.1:{port}/relay"
        cls.server = uvicorn.Server(
            uvicorn.Config(cls.srv.app, host="127.0.0.1", port=port, log_level="warning")
        )
        cls.thread = threading.Thread(target=cls.server.run, daemon=True)
        cls.thread.start()
        deadline = time.monotonic() + 10
        while not cls.server.started:
            if time.monotonic() > deadline:
                raise RuntimeError("relay did not start")
            time.sleep(0.05)

    @classmethod
    def tearDownClass(cls):
        cls.server.should_exit = True
        cls.thread.join(timeout=10)
        cls.srv.engine.dispose()
        cls.tmp.cleanup()

    def setUp(self):
        self.http = httpx.Client(timeout=10)
        self.open = []  # (context manager, response) of streams held open
        r = self.http.post(f"{self.base}/rooms", headers=AUTH)
        self.assertEqual(r.status_code, 201, r.text)
        self.room = r.json()["roomId"]
        self.srv.MAX_STREAM_LIFETIME_SECONDS = 1800

    def tearDown(self):
        for cm, _ in self.open:
            try:
                cm.__exit__(None, None, None)
            except Exception:
                pass
        self.http.close()

    def stream(self, sid=None):
        """Open a room stream and read its hello. Returns the response; an
        accepted stream stays open until tearDown."""
        url = f"{self.base}/rooms/{self.room}/stream"
        cm = self.http.stream("GET", url, headers=AUTH, params={"sid": sid} if sid else None)
        res = cm.__enter__()
        self.open.append((cm, res))
        if res.status_code == 200:
            lines = res.iter_lines()
            self.assertTrue(next(lines).startswith("event: hello"))
            res._test_lines = lines
        return res

    def assert_ends(self, res, within: float):
        """The server closes `res` within `within` seconds."""
        result = {}

        def drain():
            try:
                for _ in res._test_lines:
                    pass
                result["ended"] = True
            except Exception as e:  # a closed socket counts as ended too
                result["ended"] = repr(e)

        t = threading.Thread(target=drain, daemon=True)
        t.start()
        t.join(within)
        self.assertIn("ended", result, "stream was not closed by the server")

    def test_a_full_room_refuses_a_new_session(self):
        for i in range(self.srv.MAX_STREAMS_PER_ROOM):
            self.assertEqual(self.stream(f"s{i}").status_code, 200)
        self.assertEqual(self.stream("newcomer").status_code, 409)
        self.assertEqual(self.stream().status_code, 409)

    def test_a_reconnect_reclaims_its_own_slot_in_a_full_room(self):
        first = self.stream("s0")
        for i in range(1, self.srv.MAX_STREAMS_PER_ROOM):
            self.assertEqual(self.stream(f"s{i}").status_code, 200)
        # s0 reconnects while the server still counts its old stream.
        again = self.stream("s0")
        self.assertEqual(again.status_code, 200)
        self.assert_ends(first, within=5)
        self.assertEqual(len(self.srv._room_streams[self.room]), self.srv.MAX_STREAMS_PER_ROOM)
        self.assertIs(self.srv._room_stream_owners[self.room]["s0"], next(
            q for q, s in self.srv._room_streams[self.room].items() if s == "s0"
        ))

    def test_the_replaced_stream_does_not_free_its_successors_slot(self):
        first = self.stream("s0")
        self.assertEqual(self.stream("s0").status_code, 200)
        self.assert_ends(first, within=5)
        time.sleep(0.2)  # let the old stream's cleanup run
        self.assertIn("s0", self.srv._room_stream_owners.get(self.room, {}))
        self.assertEqual(len(self.srv._room_streams[self.room]), 1)

    def test_a_refused_stream_leaves_no_owner_entry_behind(self):
        for _ in range(self.srv.MAX_STREAMS_PER_ROOM):
            self.assertEqual(self.stream().status_code, 200)  # no sid: never reclaimable
        self.assertEqual(self.stream("late").status_code, 409)
        self.assertNotIn(self.room, self.srv._room_stream_owners)

    def test_streams_close_after_the_lifetime_cap(self):
        self.srv.MAX_STREAM_LIFETIME_SECONDS = 1
        res = self.stream("s0")
        self.assert_ends(res, within=5)
        time.sleep(0.2)
        self.assertNotIn(self.room, self.srv._room_streams)
        self.assertNotIn(self.room, self.srv._room_stream_owners)


if __name__ == "__main__":
    unittest.main()
