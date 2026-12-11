"""Nhạc nền và hiệu ứng âm thanh cho video giới thiệu, tạo bằng ElevenLabs (music + sound effects).

Khoá lấy từ ELEVENLABS_API_KEY (nạp từ .env nếu có). Chạy:
    .venv/Scripts/python scripts/video/make_audio.py [--music] [--sfx] [--only tên...]
Kết quả: video/intro/assets/music/bed.mp3, video/intro/assets/sfx/<tên>.mp3
"""
from __future__ import annotations

import argparse
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
ASSETS = ROOT / "video" / "intro" / "assets"

MUSIC_PROMPT = (
    "Instrumental background music for an 82-second Vietnamese small-business explainer about a neighborhood "
    "billiard hall. 100 BPM, warm and hopeful. First 20 seconds: sparse, slightly tense muted piano and soft "
    "ticking percussion (the owner struggling with paper notes). At 20 seconds a clear lift: acoustic guitar "
    "strums, light claps, warm bass and bright keys, optimistic and friendly, steady groove. Gentle build around "
    "52 seconds as it turns to customers. Last 8 seconds resolve on a confident final chord with a short tail. "
    "No vocals, no drops, not cinematic, keep mids clear for a voiceover."
)
MUSIC_MS = 84000

SFX = {
    "break": ("Close-up of a billiard break shot: cue strikes the cue ball, crisp clack and balls scattering on felt", 1.6),
    "clack": ("Single crisp billiard ball clack, two pool balls colliding, clean, no reverb", 0.6),
    "roll": ("A billiard ball rolling fast across felt table cloth then dropping into a pocket with a soft thud", 1.6),
    "pocket": ("A pool ball dropping into a leather pocket, soft wooden thunk, satisfying", 0.8),
    "pencil": ("Pencil scribbling quickly on a paper notebook, short", 1.2),
    "paper": ("Crumpling a sheet of paper into a ball, short", 0.9),
    "tap": ("Crisp finger tap on a smartphone glass screen, clear short click, close mic", 0.5),
    "receipt": ("Small thermal receipt printer printing a short bill, quick", 1.4),
    "pop": ("Soft friendly UI pop for a badge appearing, light and short", 0.5),
    "whoosh1": ("Soft quick airy whoosh transition, short, subtle", 0.6),
    "whoosh2": ("Gentle swoosh of a card sliding across a table, short", 0.6),
    "wheel": ("Prize wheel spinning with plastic ticker clicks slowing down, short", 2.0),
    "chime": ("Warm positive notification ding for points earned, single note, soft", 0.7),
}


def main() -> None:
    for stream in (sys.stdout, sys.stderr):
        stream.reconfigure(encoding="utf-8")
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--music", action="store_true")
    ap.add_argument("--sfx", action="store_true")
    ap.add_argument("--only", nargs="*")
    args = ap.parse_args()
    try:
        from dotenv import load_dotenv
        load_dotenv(ROOT / ".env", override=False)
    except ImportError:
        pass
    from elevenlabs import ElevenLabs

    client = ElevenLabs()
    if args.music:
        out = ASSETS / "music" / "bed.mp3"
        out.parent.mkdir(parents=True, exist_ok=True)
        audio = client.music.compose(prompt=MUSIC_PROMPT, music_length_ms=MUSIC_MS, model_id="music_v2_5", force_instrumental=True)
        with out.open("wb") as f:
            for chunk in audio:
                f.write(chunk)
        print("nhạc:", out)
    if args.sfx:
        (ASSETS / "sfx").mkdir(parents=True, exist_ok=True)
        for name, (text, seconds) in SFX.items():
            if args.only and name not in args.only:
                continue
            audio = client.text_to_sound_effects.convert(text=text, duration_seconds=seconds, prompt_influence=0.6,
                                                         model_id="eleven_text_to_sound_v3")
            path = ASSETS / "sfx" / f"{name}.mp3"
            with path.open("wb") as f:
                for chunk in audio:
                    f.write(chunk)
            print("sfx:", path.name)


if __name__ == "__main__":
    main()
