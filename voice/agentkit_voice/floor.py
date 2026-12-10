"""The floor: one speaker at a time across helper processes, via a lock file and a small JSON file.

floor.json holds {owner, app, prio, pid, at}. The holder refreshes `at` every ~1.5 s; a claim older than
`stale_s` or whose process has died counts as free, so a crashed helper never blocks the other app. A claim
with higher `prio` pre-empts a lower one (Tutor in use beats the crew)."""
import fcntl
import json
import os
import time
import uuid


class Floor:
    def __init__(self, directory, owner=None, stale_s=6.0, clock=time.time):
        self.dir = directory
        os.makedirs(directory, exist_ok=True)
        self.path = os.path.join(directory, "floor.json")
        self.lock_path = os.path.join(directory, "floor.lock")
        self.owner = owner or uuid.uuid4().hex
        self.stale_s = stale_s
        self.clock = clock

    def _locked(self):
        f = open(self.lock_path, "a+")
        fcntl.flock(f, fcntl.LOCK_EX)
        return f

    def _read(self):
        try:
            with open(self.path, encoding="utf8") as f:
                return json.load(f)
        except (OSError, ValueError):
            return None

    def _write(self, d):
        tmp = f"{self.path}.{os.getpid()}.tmp"
        with open(tmp, "w", encoding="utf8") as f:
            json.dump(d, f)
        os.replace(tmp, self.path)

    def _live(self, d):
        if not isinstance(d, dict) or "owner" not in d:
            return False
        if self.clock() - d.get("at", 0) > self.stale_s:
            return False
        pid = d.get("pid")
        if isinstance(pid, int) and pid != os.getpid():
            try:
                os.kill(pid, 0)
            except ProcessLookupError:
                return False
            except PermissionError:
                pass
        return True

    def holder(self):
        d = self._read()
        return d if self._live(d) else None

    def acquire(self, app, prio=0):
        lk = self._locked()
        try:
            d = self._read()
            if self._live(d) and d["owner"] != self.owner and d.get("prio", 0) >= prio:
                return False
            self._write({"owner": self.owner, "app": app, "prio": prio, "pid": os.getpid(), "at": self.clock()})
            return True
        finally:
            lk.close()

    def refresh(self):
        """True while we still hold the floor; False if we were pre-empted."""
        lk = self._locked()
        try:
            d = self._read()
            if not d or d.get("owner") != self.owner:
                return False
            d["at"] = self.clock()
            self._write(d)
            return True
        finally:
            lk.close()

    def release(self):
        lk = self._locked()
        try:
            d = self._read()
            if d and d.get("owner") == self.owner:
                try:
                    os.remove(self.path)
                except OSError:
                    pass
        finally:
            lk.close()
