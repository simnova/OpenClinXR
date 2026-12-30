"""The realtime voice server, driven through its own HTTP and WebSocket routes (no socket is opened).

Run from the repo root: python3 apps/arena/api-python-backend/tests/test_main.py
Needs requirements-test.txt beside pyproject.toml.
"""

from __future__ import annotations

import pathlib
import sys
import unittest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1] / "src"))

from fastapi.testclient import TestClient  # noqa: E402

from api_python_backend.main import app  # noqa: E402

ROUTE = "/voice/realtime/ws"


class HttpRoutes(unittest.TestCase):
    def setUp(self) -> None:
        self.client = TestClient(app)

    def test_health_names_the_service(self) -> None:
        response = self.client.get("/health")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {"status": "ok", "service": "api-python-backend"})

    def test_only_the_echo_mode_is_ready_and_every_other_mode_says_why_not(self) -> None:
        body = self.client.get("/capabilities").json()
        ready = [mode["id"] for mode in body["modes"] if mode["status"] == "ready"]
        self.assertEqual(ready, [body["defaultMode"]])
        self.assertEqual(body["routes"]["realtimeWebSocket"], ROUTE)
        for mode in body["modes"]:
            self.assertEqual(bool(mode["blockers"]), mode["id"] not in ready, mode["id"])
            self.assertFalse(mode["cloudApisUsed"] or mode["paidApisUsed"] or mode["modelDownloadsUsed"], mode["id"])


class RealtimeSocket(unittest.TestCase):
    def setUp(self) -> None:
        context = TestClient(app).websocket_connect(ROUTE)
        self.socket = context.__enter__()
        self.addCleanup(context.__exit__, None, None, None)
        self.assertEqual(self.socket.receive_json()["type"], "backend.ready")

    def send_audio(self, chunk: bytes) -> dict[str, object]:
        """Sends one chunk, checks its transcripts and the echo, and returns the audio.chunk frame."""
        self.socket.send_bytes(chunk)
        audio, partial, final = (self.socket.receive_json() for _ in range(3))
        self.assertEqual([audio["type"], partial["type"], final["type"]], ["audio.chunk", "transcript.partial", "transcript.final"])
        for transcript in (partial, final):
            self.assertEqual((transcript["text"], transcript["sourceChunkIndex"]), ("", audio["chunkIndex"]))
        self.assertEqual(self.socket.receive_bytes(), chunk)
        return audio

    def test_audio_comes_back_unchanged_and_is_counted(self) -> None:
        first, second = self.send_audio(b"abc"), self.send_audio(b"\x00\xff")
        self.assertEqual((first["chunkIndex"], first["byteLength"], first["totalBytes"]), (0, 3, 3))
        self.assertEqual((second["chunkIndex"], second["byteLength"], second["totalBytes"]), (1, 2, 5))
        self.assertGreaterEqual(second["backendObservedAtMs"], first["backendObservedAtMs"])

    def test_send_times_belong_to_the_chunk_they_name(self) -> None:
        self.socket.send_json({"type": "voice.audio_metadata", "chunkIndex": 1, "clientSentAtMs": 12.5})
        self.assertIsNone(self.send_audio(b"a")["clientSentAtMs"])
        self.assertEqual(self.send_audio(b"b")["clientSentAtMs"], 12.5)

    def test_malformed_send_times_are_ignored(self) -> None:
        self.socket.send_json({"type": "voice.audio_metadata", "chunkIndex": False, "clientSentAtMs": 7})
        self.socket.send_json({"type": "voice.audio_metadata", "chunkIndex": 1, "clientSentAtMs": "soon"})
        self.assertIsNone(self.send_audio(b"a")["clientSentAtMs"])
        self.assertIsNone(self.send_audio(b"b")["clientSentAtMs"])

    def test_start_and_stop_are_acknowledged(self) -> None:
        self.socket.send_json({"type": "voice.start"})
        self.assertEqual(self.socket.receive_json(), {"type": "voice.started", "codec": "opus"})
        self.socket.send_json({"type": "voice.stop"})
        self.assertEqual(self.socket.receive_json(), {"type": "voice.stopped"})

    def test_a_bad_frame_gets_a_reason_and_the_connection_stays_usable(self) -> None:
        for frame, reason in (
            ("{not json", "invalid JSON control frame"),
            ("[1]", "control frame must be a JSON object"),
            ('{"type": "voice.sing"}', "unsupported control frame: voice.sing"),
        ):
            self.socket.send_text(frame)
            answer = self.socket.receive_json()
            self.assertEqual((answer["type"], answer["reason"]), ("backend.error", reason))
        self.socket.send({"type": "websocket.receive"})
        self.assertEqual(self.socket.receive_json()["reason"], "empty websocket frame")
        self.send_audio(b"still here")


if __name__ == "__main__":
    unittest.main()
