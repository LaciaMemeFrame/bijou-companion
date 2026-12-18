#!/usr/bin/env python3
"""Quick integration test for voice/server.py (run with .venv\\Scripts\\python.exe)."""
import json
import os
import subprocess
import sys
import tempfile
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SERVER = os.path.join(ROOT, "voice", "server.py")
PROTO = "@@JSON@@"


def main():
    python_exe = sys.executable
    stderr_path = os.path.join(tempfile.gettempdir(), "bijou-voice-test-stderr.log")
    stderr_file = open(stderr_path, "w", encoding="utf-8")
    env = dict(os.environ, PYTHONUTF8="1", PYTHONIOENCODING="utf-8", PYTHONUNBUFFERED="1")
    proc = subprocess.Popen(
        [python_exe, SERVER], cwd=ROOT, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
        stderr=stderr_file, text=True, encoding="utf-8", env=env, bufsize=1,
    )

    def request(req, timeout=180):
        proc.stdin.write(json.dumps(req, ensure_ascii=False) + "\n")
        proc.stdin.flush()
        deadline = time.time() + timeout
        while time.time() < deadline:
            line = proc.stdout.readline()
            if not line:
                raise RuntimeError("sidecar exited; see " + stderr_path)
            if line.startswith(PROTO):
                return json.loads(line[len(PROTO):])
        raise TimeoutError(f"timeout waiting for {req['cmd']}")

    ready = json.loads(proc.stdout.readline()[len(PROTO):])
    print("ready:", ready)
    ping = request({"id": 1, "cmd": "ping"})
    print("ping:", json.dumps(ping, ensure_ascii=False))

    out_dir = os.path.join(ROOT, "tmp")
    os.makedirs(out_dir, exist_ok=True)
    text = "Привет! Я Биджу, твоя сонная гемм-фейка. Ну что, покорим этот рабочий стол?"
    use_edge = "--edge" in sys.argv
    t0 = time.time()
    if use_edge:
        out_audio = os.path.join(out_dir, "voice-test-edge.mp3")
        tts = request({"id": 2, "cmd": "tts", "engine": "edge", "text": text, "out": out_audio, "voice": "ru-RU-SvetlanaNeural", "rate": "+0%", "pitch": "+0Hz", "volume": "+0%"}, timeout=90)
    else:
        out_audio = os.path.join(out_dir, "voice-test-piper.wav")
        model_dir = os.path.join(os.environ.get("APPDATA", ""), "bijou-companion", "models", "piper")
        if "--model-dir" in sys.argv:
            model_dir = sys.argv[sys.argv.index("--model-dir") + 1]
        tts = request({"id": 2, "cmd": "tts", "engine": "piper", "text": text, "out": out_audio, "voice": "irina", "rate": "+0%", "modelDir": model_dir}, timeout=300)
    print(f"tts ({time.time() - t0:.2f}s):", json.dumps(tts, ensure_ascii=False))

    if "--stt" in sys.argv and tts.get("ok"):
        stt_model = "tiny"
        if "--model" in sys.argv:
            idx = sys.argv.index("--model")
            if idx + 1 < len(sys.argv):
                stt_model = sys.argv[idx + 1]
        wav = os.path.join(out_dir, "voice-test-16k.wav")
        conv = subprocess.run(
            ["ffmpeg", "-y", "-loglevel", "error", "-i", tts["path"], "-ar", "16000", "-ac", "1", wav],
            capture_output=True, text=True,
        )
        if conv.returncode != 0:
            print("ffmpeg convert failed:", conv.stderr)
        else:
            t0 = time.time()
            stt = request({"id": 3, "cmd": "stt", "path": wav, "model": stt_model, "device": "auto", "computeType": "int8", "language": "ru"}, timeout=900)
            print(f"stt ({time.time() - t0:.2f}s):", json.dumps(stt, ensure_ascii=False))

    try:
        proc.stdin.close()
    except Exception:
        pass
    proc.wait(timeout=5)
    stderr_file.close()
    print("stderr log:", stderr_path)


if __name__ == "__main__":
    main()
