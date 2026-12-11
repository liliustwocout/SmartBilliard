"""Lồng tiếng video giới thiệu bằng ElevenLabs: mỗi câu trong video/intro/voiceover.json thành một tệp mp3.

Khoá lấy từ biến môi trường ELEVENLABS_API_KEY (nạp từ .env ở gốc dự án nếu có); không in khoá ra.
Chạy:
    .venv/Scripts/python scripts/video/make_voiceover.py --list-voices      # xem giọng có sẵn
    .venv/Scripts/python scripts/video/make_voiceover.py --voice <voice_id> # tạo/ghi đè giọng đọc
Kết quả: video/intro/assets/voice/<id>.mp3 và video/intro/assets/voice/durations.json
"""
from __future__ import annotations

import argparse
import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
PROJECT = ROOT / "video" / "intro"


def load_key() -> None:
    try:
        from dotenv import load_dotenv
    except ImportError:
        return
    load_dotenv(ROOT / ".env", override=False)


def duration(path: Path) -> float:
    out = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(path)],
                         capture_output=True, text=True, check=True)
    return round(float(out.stdout.strip()), 3)


def main() -> None:
    for stream in (sys.stdout, sys.stderr):
        stream.reconfigure(encoding="utf-8")
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--voice", help="voice_id (mặc định lấy trong voiceover.json)")
    ap.add_argument("--list-voices", action="store_true")
    ap.add_argument("--only", nargs="*", help="chỉ tạo lại các câu có id này")
    args = ap.parse_args()

    load_key()
    from elevenlabs import ElevenLabs
    from elevenlabs import VoiceSettings

    client = ElevenLabs()
    if args.list_voices:
        for v in client.voices.get_all().voices:
            if v.category == "premade":
                labels = v.labels or {}
                print(f"{v.voice_id}  {v.name:<12} {labels.get('gender', '')} {labels.get('age', '')} {labels.get('use_case', '')} {labels.get('accent', '')}")
        return

    spec = json.loads((PROJECT / "voiceover.json").read_text(encoding="utf-8"))
    voice = args.voice or spec.get("voice_id")
    if not voice:
        sys.exit("Chưa chọn giọng: thêm --voice <voice_id> (xem --list-voices).")
    out_dir = PROJECT / "assets" / "voice"
    out_dir.mkdir(parents=True, exist_ok=True)
    lines = spec["lines"]
    durations_path = out_dir / "durations.json"
    durations = json.loads(durations_path.read_text(encoding="utf-8")) if durations_path.exists() else {}
    for i, line in enumerate(lines):
        if args.only and line["id"] not in args.only:
            continue
        audio = client.text_to_speech.convert(
            text=line["text"],
            voice_id=voice,
            model_id=spec.get("model_id", "eleven_v4"),
            language_code=spec.get("language_code"),
            output_format="mp3_44100_128",
            voice_settings=VoiceSettings(stability=0.55, similarity_boost=0.75),
            # Nối ngữ cảnh câu trước/sau để giọng liền mạch giữa các cảnh.
            previous_text=lines[i - 1]["text"] if i > 0 else None,
            next_text=lines[i + 1]["text"] if i + 1 < len(lines) else None,
        )
        path = out_dir / f"{line['id']}.mp3"
        with path.open("wb") as f:
            for chunk in audio:
                f.write(chunk)
        durations[line["id"]] = duration(path)
        print(f"{line['id']}: {durations[line['id']]}s")
    spec["voice_id"] = voice
    (PROJECT / "voiceover.json").write_text(json.dumps(spec, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    durations_path.write_text(json.dumps(durations, indent=2) + "\n", encoding="utf-8")
    print(f"Tổng lời thoại: {sum(durations.values()):.1f}s")


if __name__ == "__main__":
    main()
