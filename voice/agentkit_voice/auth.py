"""Access tokens from gcloud. Held in memory only; never written to disk or logs."""
import os
import subprocess
import time
from .errors import VoiceError

REFRESH_AFTER_S = 55 * 60


class GcloudAuth:
    def __init__(self, config_name="tts", runner=None, clock=time.monotonic):
        self.config_name = config_name
        self._runner = runner or self._run
        self._clock = clock
        self._token = None
        self._at = 0.0
        self.generation = 0

    def _run(self):
        env = {**os.environ, "CLOUDSDK_ACTIVE_CONFIG_NAME": self.config_name}
        try:
            out = subprocess.run(["gcloud", "auth", "print-access-token"], env=env, capture_output=True, timeout=30)
        except FileNotFoundError:
            raise VoiceError("no_gcloud", "gcloud is not installed or not on PATH. See voice/README.md.")
        except subprocess.TimeoutExpired:
            raise VoiceError("auth", "gcloud took too long to produce a token.")
        if out.returncode != 0:
            raise VoiceError("auth", f'gcloud could not give a token for config "{self.config_name}". '
                                     f"Run: gcloud auth login --configuration {self.config_name}")
        return out.stdout.decode().strip()

    def token(self, force=False):
        if force or self._token is None or self._clock() - self._at > REFRESH_AFTER_S:
            self._token = self._runner()
            self._at = self._clock()
            self.generation += 1
        return self._token
