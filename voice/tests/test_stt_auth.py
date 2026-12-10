import base64
import io
import json
import os
import tempfile
import unittest
import urllib.error
from agentkit_voice.auth import GcloudAuth
from agentkit_voice.errors import VoiceError
from agentkit_voice import stt


class FakeResp(io.BytesIO):
    def __enter__(self): return self
    def __exit__(self, *a): pass


class Auth(unittest.TestCase):
    def test_cached_until_55_minutes_then_refreshed(self):
        t = [0.0]
        n = []
        a = GcloudAuth("tts", runner=lambda: (n.append(1), f"tok{len(n)}")[1], clock=lambda: t[0])
        self.assertEqual(a.token(), "tok1")
        t[0] = 54 * 60
        self.assertEqual(a.token(), "tok1")
        t[0] = 55 * 60 + 1
        self.assertEqual(a.token(), "tok2")
        self.assertEqual(a.token(force=True), "tok3")

    def test_missing_gcloud(self):
        import subprocess
        from unittest import mock
        with mock.patch.object(subprocess, "run", side_effect=FileNotFoundError):
            with self.assertRaises(VoiceError) as c:
                GcloudAuth("tts").token()
        self.assertEqual(c.exception.code, "no_gcloud")


class Stt(unittest.TestCase):
    def setUp(self):
        f = tempfile.NamedTemporaryFile(delete=False, suffix=".wav")
        f.write(b"RIFF" + b"\0" * 4000)
        f.close()
        self.path = f.name
        self.addCleanup(os.remove, f.name)
        self.auth = GcloudAuth("tts", runner=lambda: "tok")
        self.cfg = {"model": "chirp_3", "location": "us", "languageCode": "en-GB", "fallbacks": ["chirp_2", "latest_short"]}

    def http_error(self, status, body):
        return urllib.error.HTTPError("u", status, "x", {}, io.BytesIO(json.dumps({"error": body}).encode()))

    def test_v2_request_shape(self):
        seen = {}

        def opener(req, timeout):
            seen["url"], seen["body"] = req.full_url, json.loads(req.data)
            seen["auth"] = req.get_header("Authorization")
            return FakeResp(json.dumps({"results": [{"alternatives": [{"transcript": "hello world", "confidence": 0.9}]}]}).encode())
        r = stt.transcribe_file(self.path, self.auth, "proj", self.cfg, opener)
        self.assertEqual(r["text"], "hello world")
        self.assertEqual(seen["url"], "https://us-speech.googleapis.com/v2/projects/proj/locations/us/recognizers/_:recognize")
        self.assertEqual(seen["body"]["config"]["model"], "chirp_3")
        self.assertEqual(seen["body"]["config"]["languageCodes"], ["en-GB"])
        self.assertEqual(base64.b64decode(seen["body"]["content"])[:4], b"RIFF")

    def test_disabled_api_gives_command(self):
        def opener(req, timeout):
            raise self.http_error(403, {"message": "API has not been used", "details": [{"reason": "SERVICE_DISABLED"}]})
        with self.assertRaises(VoiceError) as c:
            stt.transcribe_file(self.path, self.auth, "proj", self.cfg, opener)
        self.assertEqual(c.exception.code, "stt_disabled")
        self.assertIn("gcloud services enable speech.googleapis.com --project proj", c.exception.message)

    def test_falls_back_through_models(self):
        urls = []

        def opener(req, timeout):
            urls.append(req.full_url)
            if "v1/speech" not in req.full_url:
                raise self.http_error(400, {"message": "model not supported"})
            return FakeResp(json.dumps({"results": [{"alternatives": [{"transcript": "ok"}]}]}).encode())
        r = stt.transcribe_file(self.path, self.auth, "proj", self.cfg, opener)
        self.assertEqual((r["text"], r["model"]), ("ok", "latest_short"))
        self.assertEqual(len(urls), 3)
        self.assertIn("us-central1-speech", urls[1])

    def test_empty_file(self):
        with open(self.path, "wb") as f:
            f.write(b"x")
        with self.assertRaises(VoiceError) as c:
            stt.transcribe_file(self.path, self.auth, "proj", self.cfg)
        self.assertEqual(c.exception.code, "no_audio")


if __name__ == "__main__":
    unittest.main()
