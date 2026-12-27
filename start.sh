#!/bin/sh
# Étude: first run sets up what this computer can use, later runs just open it.
cd "$(dirname "$0")" || exit 1
PY=$(command -v python3 || command -v python) || { echo "Python 3.10 or newer is needed: https://www.python.org/downloads/"; exit 1; }
if [ "$1" = "--lite" ]; then exec "$PY" companion/server.py; fi
if [ ! -f .venv/ready ]; then
  echo "First run: installing the local models (a few GB, once). Skip it with ./start.sh --lite"
  "$PY" -m venv .venv && .venv/bin/python -m pip install -q --upgrade pip && .venv/bin/python -m pip install torch torchaudio && .venv/bin/python -m pip install -r companion/requirements.txt && touch .venv/ready || echo "Some models could not be installed. Étude opens without them."
fi
[ -x .venv/bin/python ] && PY=.venv/bin/python
exec "$PY" companion/server.py
