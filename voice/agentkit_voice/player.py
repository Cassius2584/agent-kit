"""Players take raw 24 kHz mono 16-bit PCM and start sounding on the first chunk."""
import os
import shutil
import subprocess
import wave
from .errors import VoiceError


class SoxPlayer:
    def __init__(self, cmd):
        try:
            self.p = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        except FileNotFoundError:
            raise VoiceError("no_player", f"{cmd[0]} was not found. Install it (brew install sox) or set player in the config.")

    def write(self, data):
        try:
            self.p.stdin.write(data)
            self.p.stdin.flush()
        except (BrokenPipeError, ValueError, OSError):
            pass

    def close(self, wait=True):
        try:
            self.p.stdin.close()
        except Exception:
            pass
        if wait:
            self.p.wait()
        else:
            self.kill()

    def kill(self):
        try:
            self.p.kill()
        except Exception:
            pass
        try:
            self.p.stdin.close()
        except Exception:
            pass
        try:
            self.p.wait(timeout=2)
        except Exception:
            pass


class NullPlayer:
    def __init__(self):
        self.bytes = 0

    def write(self, data):
        self.bytes += len(data)

    def close(self, wait=True):
        pass

    def kill(self):
        pass


class FilePlayer(NullPlayer):
    def __init__(self, path, rate):
        super().__init__()
        self.path, self.rate = path, rate
        self.w = wave.open(path, "wb")
        self.w.setnchannels(1)
        self.w.setsampwidth(2)
        self.w.setframerate(rate)

    def write(self, data):
        super().write(data)
        self.w.writeframes(data)

    def close(self, wait=True):
        try:
            self.w.close()
        except Exception:
            pass

    kill = close


def sox_cmd(rate):
    return ["sox", "-q", "-t", "raw", "-r", str(rate), "-e", "signed", "-b", "16", "-c", "1", "-", "-d"]


def ffplay_cmd(rate):
    return ["ffplay", "-nodisp", "-autoexit", "-loglevel", "quiet", "-f", "s16le", "-ar", str(rate), "-ac", "1", "-i", "pipe:0"]


def make_factory(spec, rate=24000):
    """Returns factory(item_id) -> player."""
    if spec == "sox":
        return lambda _id: SoxPlayer(sox_cmd(rate))
    if spec == "ffplay":
        return lambda _id: SoxPlayer(ffplay_cmd(rate))
    if spec == "null":
        return lambda _id: NullPlayer()
    path = os.path.expanduser(spec[5:])
    def f(item_id):
        if path.endswith("/") or os.path.isdir(path):
            os.makedirs(path, exist_ok=True)
            return FilePlayer(os.path.join(path, f"{item_id}.wav"), rate)
        return FilePlayer(path, rate)
    return f


def have(binary):
    return shutil.which(binary) is not None
