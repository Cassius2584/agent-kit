import tempfile
import time
import unittest
from agentkit_voice.errors import VoiceError
from .fakes import Rig, FakeSynth, FakeRecorder


class Engine(unittest.TestCase):
    def rig(self, **kw):
        d = tempfile.TemporaryDirectory()
        self.addCleanup(d.cleanup)
        r = Rig(d.name, **kw)
        self.addCleanup(r.stop)
        return r

    def test_event_sequence_and_latency(self):
        r = self.rig()
        r.say("a")
        r.wait("done", "a")
        self.assertEqual(r.names({"started", "first_audio", "done"}), [("started", "a"), ("first_audio", "a"), ("done", "a")])
        self.assertGreaterEqual(r.wait("first_audio", "a")["ms"], 0)
        self.assertTrue(r.players[0].closed and not r.players[0].killed)
        self.assertEqual(len(r.players[0].data), 600)

    def test_prebuffer_holds_audio_until_enough_arrives(self):
        r = self.rig()
        r.h.cfg["prebufferMs"] = 400 / 48  # 400 bytes at 24 kHz 16-bit: two of the fake's 200-byte chunks
        r.say("a", text="HOLD this")
        r.wait("first_audio", "a")
        time.sleep(0.05)
        self.assertEqual(r.players[0].data, b"")  # one chunk in, still buffering
        r.synth.hold.set()
        r.wait("done", "a")
        self.assertEqual(len(r.players[0].data), 600)

    def test_prebuffer_zero_plays_first_chunk_at_once(self):
        r = self.rig()
        r.h.cfg["prebufferMs"] = 0
        r.say("a", text="HOLD this")
        r.wait("first_audio", "a")
        time.sleep(0.05)
        self.assertEqual(len(r.players[0].data), 200)
        r.synth.hold.set()
        r.wait("done", "a")

    def test_short_reply_under_the_buffer_still_plays(self):
        r = self.rig()
        r.say("a")
        r.wait("done", "a")
        self.assertEqual(len(r.players[0].data), 600)  # 600 bytes is far under the 400 ms default: flushed at the end

    def test_voice_cast_rate_default(self):
        r = self.rig()
        r.h.cfg["cast"]["atlas"] = "en-IN-Chirp3-HD-Iapetus"
        r.say("a", voice="atlas", rate=1.3)
        r.wait("done", "a")
        self.assertEqual(r.synth.calls[0], ("hello", "en-IN-Chirp3-HD-Iapetus", 1.3))

    def test_fifo_and_priority(self):
        r = self.rig(synth=FakeSynth(chunks=3, delay=0.03))
        r.say("a")
        r.wait("started", "a")
        r.say("b")
        r.say("c")
        r.say("urgent", priority=1)
        r.wait("done", "c")
        order = [i for e, i in r.names({"started"})]
        self.assertEqual(order, ["a", "urgent", "b", "c"])

    def test_stop_current_then_next_plays(self):
        r = self.rig()
        r.say("a", text="HOLD this")
        r.wait("first_audio", "a")
        r.say("b")
        r.h.handle({"op": "stop"})
        r.wait("stopped", "a")
        self.assertTrue(r.players[0].killed)
        r.wait("done", "b")

    def test_clear_drops_queue_not_current(self):
        r = self.rig()
        r.say("a", text="HOLD this")
        r.wait("first_audio", "a")
        r.say("b")
        r.say("c")
        r.h.handle({"op": "clear"})
        self.assertEqual(r.wait("cleared")["count"], 2)
        self.assertIn(("stopped", "b"), r.names())
        r.synth.hold.set()
        r.wait("done", "a")
        time.sleep(0.1)
        self.assertNotIn(("started", "b"), r.names())

    def test_barge_in_stops_speech_and_holds_queue(self):
        rec = FakeRecorder("/nonexistent/rec.wav")
        r = self.rig(recorder=rec, transcriber=lambda p: {"text": "hello there", "model": "fake"})
        r.say("a", text="HOLD this")
        r.wait("first_audio", "a")
        r.say("b")
        r.h.handle({"op": "listen.start"})
        stopped = r.wait("stopped", "a")
        self.assertEqual(stopped["reason"], "barge_in")
        self.assertEqual(rec.started, 1)
        time.sleep(0.15)
        self.assertNotIn(("started", "b"), r.names())  # held while listening
        r.h.handle({"op": "listen.stop", "id": "L"})
        self.assertEqual(r.wait("heard", "L")["text"], "hello there")
        r.wait("done", "b")  # resumes after listening

    def test_listen_deletes_temp_audio(self):
        import os
        f = tempfile.NamedTemporaryFile(delete=False, suffix=".wav")
        f.close()
        r = self.rig(recorder=FakeRecorder(f.name), transcriber=lambda p: {"text": "x"})
        r.h.handle({"op": "listen.start"})
        r.h.handle({"op": "listen.stop", "id": "L"})
        r.wait("heard", "L")
        time.sleep(0.05)
        self.assertFalse(os.path.exists(f.name))

    def test_stt_error_reported_and_file_deleted(self):
        import os
        f = tempfile.NamedTemporaryFile(delete=False, suffix=".wav")
        f.close()

        def boom(p):
            raise VoiceError("stt_disabled", "enable it")
        r = self.rig(recorder=FakeRecorder(f.name), transcriber=boom)
        r.h.handle({"op": "listen.start"})
        r.h.handle({"op": "listen.stop", "id": "L"})
        self.assertEqual(r.wait("error", "L")["code"], "stt_disabled")
        time.sleep(0.05)
        self.assertFalse(os.path.exists(f.name))

    def test_transcribe_op_keeps_file(self):
        import os
        f = tempfile.NamedTemporaryFile(delete=False, suffix=".wav")
        f.close()
        self.addCleanup(os.remove, f.name)
        r = self.rig(transcriber=lambda p: {"text": "round trip"})
        r.h.handle({"op": "transcribe", "id": "T", "path": f.name})
        self.assertEqual(r.wait("heard", "T")["text"], "round trip")
        self.assertTrue(os.path.exists(f.name))

    def test_listen_without_recorder(self):
        r = self.rig()
        r.h.handle_line('{"op":"listen.start"}')
        self.assertEqual(r.wait("error")["code"], "no_sox")

    def test_provider_none_is_text_only(self):
        r = self.rig(provider="none")
        r.h.handle_line('{"op":"speak","id":"a","app":"crew","text":"hi"}')
        e = r.wait("error", "a")
        self.assertEqual(e["code"], "no_provider")
        r.h.handle_line('{"op":"status"}')
        st = r.wait("status")
        self.assertEqual((st["provider"], st["voices_ok"], st["stt_enabled"]), ("none", False, False))

    def test_synth_error_event_and_recovery(self):
        r = self.rig()
        r.say("a", text="FAIL")
        e = r.wait("error", "a")
        self.assertEqual(e["code"], "api_disabled")
        r.say("b")
        r.wait("done", "b")  # the queue survives an error

    def test_bad_lines_do_not_kill_helper(self):
        r = self.rig()
        r.h.handle_line("%%%")
        r.h.handle_line('{"op":"speak","app":"crew"}')
        r.say("a")
        r.wait("done", "a")
        self.assertEqual([e["code"] for e in r.events if e["event"] == "error"], ["bad_json", "bad_request"])

    def test_status_fields(self):
        r = self.rig()
        r.h.handle({"op": "status"})
        st = r.wait("status")
        for k in ("provider", "voices_ok", "stt_enabled", "sox", "gcloud"):
            self.assertIn(k, st)
        self.assertTrue(st["voices_ok"] and st["sox"] and st["gcloud"])


if __name__ == "__main__":
    unittest.main()
