import sys
from .main import helper_main, say_main, status_main

if __name__ == "__main__":
    cmd, rest = (sys.argv[1], sys.argv[2:]) if len(sys.argv) > 1 else ("helper", [])
    sys.exit({"helper": helper_main, "say": say_main, "status": status_main}[cmd](rest))
