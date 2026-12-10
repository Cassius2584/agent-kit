class VoiceError(Exception):
    """An error with a stable machine code and a plain message safe to show the user."""
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code
        self.message = message
