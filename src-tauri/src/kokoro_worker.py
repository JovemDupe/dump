"""Kokoro TTS worker for Dump (kokoro-onnx, 100% local, no API key).

Protocol (stdin/stdout, UTF-8 JSON lines + raw PCM):
  startup  -> {"ok": true, "ready": true, "sample_rate": 24000, ...}
  request  <- {"id": 1, "text": "...", "voice": "pf_dora", "speed": 1.0}
  response -> {"id": 1, "ok": true, "sample_rate": 24000, "samples": N, "bytes": N*2}\n
              followed by N*2 bytes of mono s16le PCM
  error    -> {"id": 1, "ok": false, "error": "..."}
"""

import json
import logging
import os
import sys
import warnings

warnings.filterwarnings("ignore")
logging.disable(logging.CRITICAL)
os.environ.setdefault("ORT_LOGGING_LEVEL", "3")

OUT = sys.stdout.buffer
# Always read requests as UTF-8 bytes. On Windows with piped stdio Python
# defaults to the ANSI code page (cp1252 here), which turned "você" into
# "vocÃª" and made Kokoro spell the mojibake out loud.
IN = sys.stdin.buffer


def emit(obj):
    OUT.write(json.dumps(obj, ensure_ascii=False).encode("utf-8") + b"\n")
    OUT.flush()


def main():
    if len(sys.argv) < 3:
        emit({"ok": False, "ready": False, "error": "uso: kokoro_worker.py <modelo.onnx> <voices.bin>"})
        return 2
    model_path, voices_path = sys.argv[1], sys.argv[2]
    try:
        import numpy as np
        from kokoro_onnx import Kokoro

        kokoro = Kokoro(model_path, voices_path)
        voices = sorted(getattr(kokoro, "voices", {}).keys())
    except Exception as exc:  # pragma: no cover - startup failure path
        emit({"ok": False, "ready": False, "error": f"{type(exc).__name__}: {exc}"})
        return 1

    emit({"ok": True, "ready": True, "sample_rate": 24000, "voices": voices})

    for raw in IN:
        line = raw.decode("utf-8", errors="replace").strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except Exception as exc:
            emit({"id": None, "ok": False, "error": f"json inválido: {exc}"})
            continue
        rid = req.get("id")
        if req.get("cmd") == "quit":
            emit({"id": rid, "ok": True, "bye": True})
            break
        text = str(req.get("text") or "").strip()
        voice = str(req.get("voice") or "pf_dora").strip() or "pf_dora"
        try:
            speed = float(req.get("speed") if req.get("speed") is not None else 1.0)
        except Exception:
            speed = 1.0
        speed = max(0.5, min(2.0, speed))
        if not text:
            emit({"id": rid, "ok": False, "error": "texto vazio"})
            continue
        try:
            samples, sr = kokoro.create(text, voice=voice, speed=speed, lang="pt-br")
            arr = np.asarray(samples, dtype=np.float32)
            arr = np.nan_to_num(arr, nan=0.0, posinf=0.0, neginf=0.0)
            pcm = (np.clip(arr, -1.0, 1.0) * 32767.0).astype("<i2").tobytes()
            header = {
                "id": rid,
                "ok": True,
                "sample_rate": int(sr),
                "samples": len(pcm) // 2,
                "bytes": len(pcm),
            }
            OUT.write(json.dumps(header, ensure_ascii=False).encode("utf-8") + b"\n")
            OUT.write(pcm)
            OUT.flush()
        except Exception as exc:
            emit({"id": rid, "ok": False, "error": f"{type(exc).__name__}: {exc}"})

    return 0


if __name__ == "__main__":
    sys.exit(main())
