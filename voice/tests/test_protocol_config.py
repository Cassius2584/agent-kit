import json
import os
import tempfile
import unittest
from agentkit_voice.errors import VoiceError
from agentkit_voice.protocol import parse_line
from agentkit_voice import config


def code(line):
    try:
        parse_line(line)
    except VoiceError as e:
        return e.code


class Protocol(unittest.TestCase):
    def test_blank_line_ignored(self):
        self.assertIsNone(parse_line("  \n"))

    def test_bad_json_and_shape(self):
        self.assertEqual(code("{nope"), "bad_json")
        self.assertEqual(code("[1]"), "bad_request")
        self.assertEqual(code('{"op":5}'), "bad_request")
        self.assertEqual(code('{"op":"dance"}'), "unknown_op")

    def test_speak_validation(self):
        ok = parse_line('{"op":"speak","id":"1","app":"crew","text":"hi","priority":"high","rate":1.2}')
        self.assertEqual(ok["priority"], 1)
        self.assertEqual(code('{"op":"speak","app":"crew"}'), "bad_request")
        self.assertEqual(code('{"op":"speak","text":"hi"}'), "bad_request")
        self.assertEqual(code('{"op":"speak","app":"mars","text":"hi"}'), "bad_request")
        self.assertEqual(code('{"op":"speak","app":"crew","text":"hi","rate":9}'), "bad_request")
        self.assertEqual(code(json.dumps({"op": "speak", "app": "crew", "text": "x" * 5001})), "too_long")

    def test_other_ops(self):
        self.assertEqual(parse_line('{"op":"listen.start"}')["op"], "listen.start")
        self.assertEqual(code('{"op":"focus"}'), "bad_request")
        self.assertEqual(code('{"op":"transcribe"}'), "bad_request")


class Config(unittest.TestCase):
    def write(self, data):
        f = tempfile.NamedTemporaryFile("w", suffix=".json", delete=False)
        f.write(data if isinstance(data, str) else json.dumps(data))
        f.close()
        self.addCleanup(os.remove, f.name)
        return f.name

    def err(self, **kw):
        with self.assertRaises(VoiceError) as c:
            config.load(self.write(kw.get("raw", kw)))
        return c.exception.code

    def test_defaults_to_none(self):
        self.assertEqual(config.load(None)["provider"], "none")

    def test_errors(self):
        with self.assertRaises(VoiceError) as c:
            config.load("/nonexistent/x.json")
        self.assertEqual(c.exception.code, "config_missing")
        self.assertEqual(self.err(raw="{oops"), "config_invalid")
        self.assertEqual(self.err(provider="say"), "config_invalid")
        self.assertEqual(self.err(provider="google-chirp"), "config_invalid")  # no projectId
        self.assertEqual(self.err(rate=5), "config_invalid")
        self.assertEqual(self.err(player="afplay"), "config_invalid")
        self.assertEqual(self.err(cast={"a": 3}), "config_invalid")

    def test_merge_and_cast(self):
        c = config.load(self.write({"provider": "google-chirp", "projectId": "p", "cast": {"atlas": "en-IN-Chirp3-HD-Iapetus"}, "stt": {"model": "chirp_2"}}))
        self.assertEqual(c["stt"]["model"], "chirp_2")
        self.assertTrue(c["stt"]["enabled"])
        self.assertEqual(config.resolve_voice(c, "atlas"), "en-IN-Chirp3-HD-Iapetus")
        self.assertEqual(config.resolve_voice(c, "en-GB-Chirp3-HD-Puck"), "en-GB-Chirp3-HD-Puck")
        with self.assertRaises(VoiceError):
            config.resolve_voice(c, "Samantha")


if __name__ == "__main__":
    unittest.main()
