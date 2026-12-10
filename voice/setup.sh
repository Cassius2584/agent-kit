#!/bin/sh
# Creates voice/.venv (Python 3.12) with the gRPC client the helper needs.
set -e
cd "$(dirname "$0")"
uv venv --python 3.12 .venv
uv pip install --python .venv/bin/python -r requirements.txt
echo "ready: $(pwd)/.venv"
