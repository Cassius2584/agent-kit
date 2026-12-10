import json
import os
import tempfile
import time
import unittest
from agentkit_voice.floor import Floor
from .fakes import Rig, FakeSynth


class FloorFile(unittest.TestCase):
    def setUp(self):
        d = tempfile.TemporaryDirectory()
        self.addCleanup(d.cleanup)
        self.d = d.name

    def test_exclusive_then_release(self):
        a, b = Floor(self.d), Floor(self.d)
        self.assertTrue(a.acquire("crew"))
        self.assertFalse(b.acquire("tutor"))
        self.assertTrue(a.acquire("crew"))  # re-entrant for the owner
        a.release()
        self.assertTrue(b.acquire("tutor"))

    def test_higher_priority_preempts(self):
        a, b = Floor(self.d), Floor(self.d)
        a.acquire("crew", 5)
        self.assertTrue(b.acquire("tutor", 10))
        self.assertFalse(a.refresh())
        self.assertTrue(b.refresh())

    def test_stale_claim_expires(self):
        t = [1000.0]
        a, b = Floor(self.d, stale_s=6, clock=lambda: t[0]), Floor(self.d, stale_s=6, clock=lambda: t[0])
        a.acquire("crew")
        t[0] += 5
        self.assertFalse(b.acquire("tutor"))
        t[0] += 2
        self.assertTrue(b.acquire("tutor"))

    def test_dead_process_claim_ignored(self):
        with open(os.path.join(self.d, "floor.json"), "w") as f:
            json.dump({"owner": "ghost", "app": "crew", "prio": 5, "pid": 2 ** 22 + 12345, "at": time.time()}, f)
        self.assertTrue(Floor(self.d).acquire("tutor"))

    def test_corrupt_file_is_free(self):
        with open(os.path.join(self.d, "floor.json"), "w") as f:
            f.write("{{{")
        self.assertTrue(Floor(self.d).acquire("crew"))


class TwoHelpers(unittest.TestCase):
    def setUp(self):
        d = tempfile.TemporaryDirectory()
        self.addCleanup(d.cleanup)
        self.d = d.name

    def test_one_speaker_at_a_time(self):
        crew = Rig(self.d + "/x", floor_dir=self.d)
        tutor = Rig(self.d + "/x", floor_dir=self.d)
        self.addCleanup(crew.stop)
        self.addCleanup(tutor.stop)
        crew.synth.hold.clear()
        crew.say("c1", text="HOLD crew line")
        crew.wait("first_audio", "c1")
        tutor.say("t1", app="tutor")
        crew_wait = tutor.wait("waiting", "t1")
        time.sleep(0.2)
        self.assertNotIn(("started", "t1"), tutor.names())  # tutor waits while the crew speaks (no focus)
        crew.synth.hold.set()
        crew.wait("done", "c1")
        tutor.wait("done", "t1")

    def test_tutor_focus_preempts_crew_and_crew_resumes(self):
        crew = Rig(self.d + "/x", floor_dir=self.d)
        tutor = Rig(self.d + "/x", floor_dir=self.d)
        self.addCleanup(crew.stop)
        self.addCleanup(tutor.stop)
        crew.say("c1", text="HOLD crew line")
        crew.wait("first_audio", "c1")
        tutor.h.handle({"op": "focus", "app": "tutor"})
        tutor.say("t1", app="tutor")
        crew.wait("preempted", "c1")
        tutor.wait("done", "t1")
        crew.synth.hold.set()
        crew.wait("done", "c1")  # re-queued at the front, then finishes
        starts = [e for e in crew.events if e["event"] == "started"]
        self.assertEqual(len(starts), 2)

    def test_crashed_holder_does_not_block(self):
        with open(os.path.join(self.d, "floor.json"), "w") as f:
            json.dump({"owner": "ghost", "app": "tutor", "prio": 10, "pid": 2 ** 22 + 999, "at": time.time()}, f)
        r = Rig(self.d + "/x", floor_dir=self.d)
        self.addCleanup(r.stop)
        r.say("a")
        r.wait("done", "a")


if __name__ == "__main__":
    unittest.main()
