"""Push-to-talk recording with sox to a temp WAV (16 kHz mono 16-bit). Deleted by the caller after transcription."""
import os
import shutil
import signal
import subprocess
import tempfile
from .errors import VoiceError


class SoxRecorder:
    def __init__(self, max_seconds=55):
        self.max_seconds = max_seconds
        self.dir = None
        self.p = None
        self.path = None

    def start(self):
        if self.dir is None:
            self.dir = tempfile.mkdtemp(prefix="agent-kit-voice-")  # mode 0700
        self.path = os.path.join(self.dir, f"rec-{os.getpid()}-{os.urandom(3).hex()}.wav")
        try:
            self.p = subprocess.Popen(["sox", "-q", "-d", "-r", "16000", "-c", "1", "-b", "16", self.path,
                                       "trim", "0", str(self.max_seconds)], stdin=subprocess.DEVNULL,
                                      stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
        except FileNotFoundError:
            raise VoiceError("no_sox", "sox was not found (brew install sox).")

    def stop(self):
        p = self.p
        if p is None:
            raise VoiceError("not_listening", "Not listening.")
        self.p = None
        if p.poll() is None:
            p.send_signal(signal.SIGINT)  # lets sox finish the WAV header
        try:
            _, err = p.communicate(timeout=5)
        except subprocess.TimeoutExpired:
            p.kill()
            _, err = p.communicate()
        if not os.path.exists(self.path) or os.path.getsize(self.path) < 100:
            msg = (err or b"").decode(errors="replace")
            if "permission" in msg.lower() or "denied" in msg.lower():
                raise VoiceError("mic_denied", "macOS blocked microphone access for the app that started the helper (System Settings > Privacy > Microphone).")
            raise VoiceError("no_audio", "Nothing was recorded.")
        return self.path

    def cleanup(self):
        if self.p is not None and self.p.poll() is None:
            self.p.kill()
        if self.dir:
            shutil.rmtree(self.dir, ignore_errors=True)
            self.dir = None
