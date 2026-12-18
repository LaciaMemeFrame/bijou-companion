#!/usr/bin/env python3
"""Bijou Companion voice sidecar.

Long-lived JSON-lines worker on stdin/stdout. Every protocol line starts with
@@JSON@@ so noisy third-party logs on stdout can never corrupt responses.

Commands:
  {"id": 1, "cmd": "ping"}
  {"id": 2, "cmd": "tts", "engine": "piper"|"edge"|"silero", "text": "...", "out": "C:/.../x.wav", ...}
  {"id": 3, "cmd": "stt", "path": "C:/.../in.wav", "model": "small", "device": "auto", "computeType": "int8", "language": "ru"}
"""
from __future__ import annotations

import asyncio
import contextlib
import importlib.util
import json
import os
import sys
import time
import traceback
import urllib.request
import wave

PROTO = "@@JSON@@"

try:
    sys.stdin.reconfigure(encoding="utf-8", errors="replace")
    sys.stdout.reconfigure(encoding="utf-8", newline="\n")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

_whisper_cache = {}
_silero_model = None
_silero_class = None
_piper_cache = {}
PIPER_VOICES = ("irina", "denis", "dmitri", "ruslan")
PIPER_BASE_URL = "https://huggingface.co/rhasspy/piper-voices/resolve/main/ru/ru_RU/{voice}/medium/ru_RU-{voice}-medium"


def log(*args):
    try:
        print("[voice]", *args, file=sys.stderr, flush=True)
    except Exception:
        pass


def send(obj):
    sys.stdout.write(PROTO + json.dumps(obj, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def has_module(name: str) -> bool:
    try:
        return importlib.util.find_spec(name) is not None
    except Exception:
        return False


def cmd_ping(_req):
    return {
        "ok": True,
        "python": sys.version.split()[0],
        "pid": os.getpid(),
        "engines": {
            "piper": has_module("piper_tts") or has_module("piper"),
            "edge": has_module("edge_tts"),
            "silero": has_module("torch"),
            "fasterWhisper": has_module("faster_whisper"),
        },
    }


async def _edge_save(text, voice, rate, pitch, volume, out):
    import edge_tts

    communicate = edge_tts.Communicate(text, voice, rate=rate, volume=volume, pitch=pitch)
    await communicate.save(out)


async def _edge_save_with_retry(text, voice, rate, pitch, volume, out):
    """Edge-TTS can be slow (10-20 s) or drop the connection on some networks.

    Retry once with an alternate Russian voice and always remove empty partial files.
    """
    fallbacks = [v for v in ("ru-RU-DariyaNeural", "ru-RU-DmitryNeural", "ru-RU-SvetlanaNeural") if v != voice]
    attempts = [voice, fallbacks[0] if fallbacks else voice]
    last_error = None
    for attempt, use_voice in enumerate(attempts, 1):
        try:
            await asyncio.wait_for(_edge_save(text, use_voice, rate, pitch, volume, out), timeout=28)
            if os.path.exists(out) and os.path.getsize(out) > 0:
                return use_voice
            raise RuntimeError("edge-tts вернул пустой аудиофайл")
        except Exception as exc:
            last_error = exc
            log(f"edge-tts attempt {attempt}/{len(attempts)} failed (voice={use_voice}): {type(exc).__name__}: {exc}")
            try:
                if os.path.exists(out) and os.path.getsize(out) == 0:
                    os.remove(out)
            except OSError:
                pass
            if attempt < len(attempts):
                await asyncio.sleep(0.8)
    raise RuntimeError(f"Edge-TTS недоступен после {len(attempts)} попыток: {type(last_error).__name__}: {last_error}")


def synth_edge(req, text, out):
    if not has_module("edge_tts"):
        raise RuntimeError("edge-tts не установлен в Python-окружении. Выполните: pip install -r voice/requirements.txt")
    voice = req.get("voice") or "ru-RU-SvetlanaNeural"
    rate = req.get("rate") or "+0%"
    pitch = req.get("pitch") or "+0Hz"
    volume = req.get("volume") or "+0%"
    started = time.time()
    used_voice = asyncio.run(_edge_save_with_retry(text, voice, rate, pitch, volume, out))
    log(f"edge-tts ok: voice={used_voice} bytes={os.path.getsize(out)} in {time.time() - started:.2f}s")
    return "audio/mpeg"


def _ensure_piper_model(voice: str, model_dir: str | None):
    voice = voice.lower().strip()
    if voice not in PIPER_VOICES:
        voice = "irina"
    folder = model_dir or os.path.join(os.path.expanduser("~"), ".cache", "bijou-piper")
    os.makedirs(folder, exist_ok=True)
    base_name = f"ru_RU-{voice}-medium"
    model_path = os.path.join(folder, base_name + ".onnx")
    config_path = model_path + ".json"
    base_url = PIPER_BASE_URL.format(voice=voice)
    started = time.time()
    for url, dest in ((base_url + ".onnx", model_path), (base_url + ".onnx.json", config_path)):
        if os.path.exists(dest) and os.path.getsize(dest) > 100:
            continue
        log(f"downloading Piper voice {voice}: {url}")
        part = dest + ".part"
        req = urllib.request.Request(url, headers={"User-Agent": "bijou-companion/0.1"})
        with urllib.request.urlopen(req, timeout=180) as resp, open(part, "wb") as f:
            while True:
                chunk = resp.read(262144)
                if not chunk:
                    break
                f.write(chunk)
        os.replace(part, dest)
        log(f"downloaded {os.path.basename(dest)} ({os.path.getsize(dest) / 1048576:.1f} MB) in {time.time() - started:.1f}s")
    return voice, model_path, config_path


def get_piper(voice: str, model_dir: str | None):
    voice = voice.lower().strip()
    if voice not in PIPER_VOICES:
        voice = "irina"
    key = (voice, os.path.abspath(model_dir) if model_dir else None)
    if key not in _piper_cache:
        try:
            from piper_tts import PiperVoice, SynthesisConfig  # piper-tts >= 1.9
        except Exception:
            from piper import PiperVoice, SynthesisConfig  # older package layout
        resolved, model_path, config_path = _ensure_piper_model(voice, model_dir)
        started = time.time()
        model = PiperVoice.load(model_path, config_path=config_path)
        log(f"Piper voice '{resolved}' loaded in {time.time() - started:.2f}s")
        _piper_cache[key] = (model, SynthesisConfig)
    return _piper_cache[key]


def synth_piper(req, text, out):
    if not (has_module("piper_tts") or has_module("piper")):
        raise RuntimeError("piper-tts не установлен. Выполните: pip install -r voice/requirements.txt")
    model, synthesis_config = get_piper(req.get("voice") or "irina", req.get("modelDir") or None)
    rate_text = str(req.get("rate") or "+0%").replace("%", "").replace("+", "").strip()
    try:
        percent = max(-40.0, min(40.0, float(rate_text)))
    except ValueError:
        percent = 0.0
    length_scale = 1.0 / (1.0 + percent / 100.0)
    started = time.time()
    config = synthesis_config(length_scale=length_scale, noise_scale=0.667, noise_w_scale=0.8, normalize_audio=True)
    with wave.open(out, "wb") as wav_file:
        model.synthesize_wav(text, wav_file, syn_config=config)
    log(f"piper tts ok: voice={req.get('voice') or 'irina'} bytes={os.path.getsize(out)} in {time.time() - started:.2f}s")
    return "audio/wav"


def get_silero():
    global _silero_model, _silero_class
    if _silero_model is not None:
        return _silero_class, _silero_model
    import torch  # imported lazily: only needed for Silero

    log("loading Silero TTS (torch.hub)...")
    with contextlib.redirect_stdout(sys.stderr):
        model, _symbols = torch.hub.load(
            repo_or_dir="snakers4/silero-models",
            model="silero_tts",
            language="ru",
            speaker="v4_ru",
            trust_repo=True,
        )
    model.to(torch.device("cpu"))
    _silero_class = torch
    _silero_model = model
    return _silero_class, _silero_model


def synth_silero(req, text, out):
    if not has_module("torch"):
        raise RuntimeError("Silero TTS требует PyTorch. Установите: pip install -r voice/requirements-silero.txt")
    torch, model = get_silero()
    speaker = req.get("speaker") or "baya"
    sample_rate = int(req.get("sampleRate") or 48000)
    if sample_rate not in (8000, 24000, 48000):
        sample_rate = 48000
    started = time.time()
    with torch.no_grad():
        audio = model.apply_tts(text=text, speaker=speaker, sample_rate=sample_rate, put_accent=True, put_yo=True)
    arr = audio.detach().cpu().numpy()
    if arr.ndim > 1:
        arr = arr.reshape(-1)
    pcm = (arr.clip(-1.0, 1.0) * 32767.0).astype("<i2")
    with wave.open(out, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(sample_rate)
        w.writeframes(pcm.tobytes())
    log(f"silero tts ok: speaker={speaker} sr={sample_rate} bytes={os.path.getsize(out)} in {time.time() - started:.2f}s")
    return "audio/wav"


def cmd_tts(req):
    text = (req.get("text") or "").strip()
    out = req.get("out")
    if not text:
        raise ValueError("Пустой текст для озвучки")
    if not out:
        raise ValueError("Не указан путь для аудиофайла")
    os.makedirs(os.path.dirname(os.path.abspath(out)), exist_ok=True)
    engine = (req.get("engine") or "piper").lower()
    try:
        if engine == "piper":
            mime = synth_piper(req, text, out)
        elif engine == "silero":
            mime = synth_silero(req, text, out)
        else:
            engine = "edge"
            mime = synth_edge(req, text, out)
        if not os.path.exists(out) or os.path.getsize(out) == 0:
            raise RuntimeError(f"{engine} вернул пустой аудиофайл")
    except Exception:
        # Never leave 0-byte or half-written files behind on failure.
        try:
            if os.path.exists(out):
                os.remove(out)
        except OSError:
            pass
        raise
    return {"ok": True, "path": out, "mime": mime, "engine": engine, "bytes": os.path.getsize(out)}


def _load_whisper(model_name: str, device: str, compute_type: str, download_root: str | None):
    from faster_whisper import WhisperModel

    if device == "auto":
        # faster-whisper wheels do not bundle cuBLAS/cuDNN, so CPU int8 is the reliable default.
        # Set BIJOU_WHISPER_CUDA=1 (or choose "cuda" explicitly) to try GPU with automatic CPU fallback.
        chosen_device, chosen_compute = "cpu", compute_type
        if os.environ.get("BIJOU_WHISPER_CUDA", "").lower() in ("1", "true", "yes", "on"):
            try:
                import ctranslate2

                if ctranslate2.get_cuda_device_count() > 0:
                    chosen_device = "cuda"
                    chosen_compute = "float16" if compute_type in ("int8", "auto") else compute_type
            except Exception:
                chosen_device = "cpu"
    else:
        chosen_device, chosen_compute = device, compute_type

    attempts = [(chosen_device, chosen_compute)]
    if chosen_device == "cuda":
        attempts.append(("cpu", compute_type if compute_type not in ("float16", "auto") else "int8"))
        # An already-downloaded CUDA model that failed at runtime is remembered below.

    last_error = None
    for dev, comp in attempts:
        key = (model_name, dev, comp)
        if key in _whisper_cache:
            return _whisper_cache[key], dev, comp
        try:
            log(f"loading faster-whisper model={model_name} device={dev} compute={comp}...")
            started = time.time()
            model = WhisperModel(model_name, device=dev, compute_type=comp, download_root=download_root or None)
            log(f"whisper loaded in {time.time() - started:.2f}s")
            _whisper_cache[key] = model
            return model, dev, comp
        except Exception as exc:  # CUDA/cuDNN/cuBLAS missing etc.
            last_error = exc
            log(f"whisper load failed on {dev}/{comp}: {type(exc).__name__}: {exc}")
            continue
    raise RuntimeError(f"Не удалось загрузить faster-whisper: {last_error}")


def cmd_stt(req):
    if not has_module("faster_whisper"):
        raise RuntimeError("faster-whisper не установлен. Выполните: pip install -r voice/requirements.txt")
    path = req.get("path")
    if not path or not os.path.exists(path):
        raise FileNotFoundError(f"Аудиофайл не найден: {path}")
    model_name = req.get("model") or "small"
    device = req.get("device") or "auto"
    compute_type = req.get("computeType") or "int8"
    language = req.get("language") or None
    download_root = req.get("downloadRoot") or None
    started = time.time()
    model, used_device, used_compute = _load_whisper(model_name, device, compute_type, download_root)

    def _run(m):
        segments, info = m.transcribe(
            path,
            language=language,
            beam_size=5,
            vad_filter=True,
            condition_on_previous_text=False,
        )
        return "".join(seg.text for seg in segments).strip(), info

    try:
        text, info = _run(model)
    except Exception as exc:
        # CUDA libraries are often missing on Windows even when a GPU exists. Fall back transparently.
        if used_device == "cuda" and device in ("auto", "cuda"):
            log(f"CUDA transcription failed ({exc}); retrying on CPU")
            cpu_compute = compute_type if compute_type not in ("float16", "auto") else "int8"
            model, used_device, used_compute = _load_whisper(model_name, "cpu", cpu_compute, download_root)
            text, info = _run(model)
        else:
            raise
    duration = getattr(info, "duration", 0.0) or 0.0
    log(f"stt ok: {duration:.2f}s audio in {time.time() - started:.2f}s -> {text!r}")
    return {
        "ok": True,
        "text": text,
        "language": getattr(info, "language", language),
        "languageProbability": getattr(info, "language_probability", None),
        "duration": duration,
        "device": used_device,
        "computeType": used_compute,
        "elapsed": round(time.time() - started, 3),
    }


HANDLERS = {"ping": cmd_ping, "tts": cmd_tts, "stt": cmd_stt}


def main():
    log("sidecar started, python", sys.version.split()[0])
    send({"id": None, "event": "ready", "python": sys.version.split()[0]})
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        req = None
        try:
            req = json.loads(line)
            req_id = req.get("id")
            cmd = req.get("cmd")
            handler = HANDLERS.get(cmd)
            if handler is None:
                raise ValueError(f"Неизвестная команда: {cmd}")
            result = handler(req)
            result["id"] = req_id
            send(result)
        except Exception as exc:
            log("error:", type(exc).__name__, exc)
            log(traceback.format_exc())
            send({
                "id": req.get("id") if isinstance(req, dict) else None,
                "ok": False,
                "error": f"{type(exc).__name__}: {exc}",
            })


if __name__ == "__main__":
    main()
