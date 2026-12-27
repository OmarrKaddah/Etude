@echo off
rem Etude: first run sets up what this computer can use, later runs just open it.
setlocal
cd /d "%~dp0"
set "PY=py -3"
%PY% --version >nul 2>&1 || set "PY=python"
%PY% --version >nul 2>&1 || (echo Python 3.10 or newer is needed: https://www.python.org/downloads/ & pause & exit /b 1)
if "%~1"=="--lite" (%PY% companion\server.py & exit /b)
if exist .venv\ready goto run
echo First run: installing the local models (a few GB, once). To skip: start.bat --lite
%PY% -m venv .venv || goto lite
.venv\Scripts\python -m pip install -q --upgrade pip
where nvidia-smi >nul 2>&1
if %errorlevel%==0 (
  echo NVIDIA card found: installing PyTorch with CUDA.
  .venv\Scripts\python -m pip install torch torchaudio --index-url https://download.pytorch.org/whl/cu128 || .venv\Scripts\python -m pip install torch torchaudio
) else (
  .venv\Scripts\python -m pip install torch torchaudio
)
.venv\Scripts\python -m pip install -r companion\requirements.txt && (echo ok> .venv\ready) || echo Some models could not be installed. Etude opens without them.
:run
.venv\Scripts\python companion\server.py
pause
exit /b
:lite
%PY% companion\server.py
pause
