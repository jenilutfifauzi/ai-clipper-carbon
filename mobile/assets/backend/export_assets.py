"""Write the backend's built-in data as the phone's local backend reads it (mobile/src/local), from the
backend's own code, so that the app answers exactly what the server does:

    cd backend && uv run python ../mobile/assets/backend/export_assets.py <fonts folder>

<fonts folder> is the backend's assets/fonts, filled by `make setup` (scripts/download_assets.py). The
bundled Faces' files are copied beside their descriptions; run it again when a built-in changes.
"""

import hashlib
import json
import shutil
import sys
from dataclasses import asdict
from pathlib import Path

from pydantic import TypeAdapter

OUT = Path(__file__).resolve().parent


def write(name: str, value: object) -> None:
    (OUT / name).write_text(json.dumps(value, indent=1, ensure_ascii=False) + "\n")


def main(fonts: Path) -> None:
    from app import audio_effects, fonts as faces, planner, video_effects
    from app.candidates import Plate, TextStyle
    from app.export_presets import ExportPreset, builtin_export_presets
    from app.looks import Look, builtin_looks
    from app.styles import BUILTIN_PRESETS, CaptionStyle, DropShadow, HookStyle, JoinTransition, StylePreset, WatermarkStyle
    from app.text_presets import TextPreset, builtin_text_presets

    faces.FONTS_DIR = fonts
    write("audio-effects.json", audio_effects.catalogue())
    write("video-effects.json", video_effects.catalogue())
    write("looks.json", TypeAdapter(list[Look]).dump_python(builtin_looks(), mode="json"))
    write("text-presets.json", TypeAdapter(list[TextPreset]).dump_python(builtin_text_presets(), mode="json"))
    write("export-presets.json", TypeAdapter(list[ExportPreset]).dump_python(builtin_export_presets(), mode="json"))
    write("style-presets.json", TypeAdapter(list[StylePreset]).dump_python(BUILTIN_PRESETS, mode="json"))
    # Each style's defaults, which the local backend's validation fills in (checked by its tests).
    write(
        "style-defaults.json",
        {
            name: asdict(style())
            for name, style in (
                ("text_style", TextStyle), ("caption", CaptionStyle), ("hook", HookStyle), ("watermark", WatermarkStyle),
                ("join_transition", JoinTransition), ("shadow", DropShadow), ("plate", Plate),
            )
        },
    )

    folder = OUT / "fonts"
    folder.mkdir(exist_ok=True)
    described = []
    registry = faces.Faces()
    for face_id, filename in faces._BUNDLED:
        source = fonts / filename
        if not source.is_file():
            raise SystemExit(f"No {source}: run make setup first")
        shutil.copyfile(source, folder / filename)
        face = registry.get(face_id)
        metrics = planner._font_metrics_for_file(face_id, source)
        described.append({
            "id": face.id, "label": face.label, "family": face.family, "typographic_family": face.typographic_family,
            "weight": face.weight, "italic": face.italic, "copyright": face.copyright, "licence": face.licence,
            "licence_url": face.licence_url, "restricted": face.restricted, "sha256": face.sha256, "file": filename,
            # Of the file as shipped (`sha256` is of it as fontTools writes it): importing it adds nothing.
            "file_sha256": hashlib.sha256(source.read_bytes()).hexdigest(),
            "units": metrics.units, "em": metrics.em, "ascent": metrics.ascent, "cap_height": metrics.cap_height,
            "descent": metrics.descent,
        })
    for licence in fonts.glob("*.txt"):
        shutil.copyfile(licence, folder / licence.name)
    write("fonts/faces.json", described)
    # The bundled files as Metro bundles them: a module per file, read by its asset (expo-asset).
    lines = [f'  "{face["file"]}": require("../../../assets/backend/fonts/{face["file"]}"),' for face in described]
    (OUT.parents[1] / "src" / "local" / "stores" / "fontsBundled.ts").write_text(
        "// Written by mobile/assets/backend/export_assets.py: the bundled Faces' files, as Metro bundles them.\n"
        "export const BUNDLED_FONT_FILES: Record<string, number> = {\n" + "\n".join(lines) + "\n};\n"
    )


if __name__ == "__main__":
    sys.path.insert(0, str(Path.cwd()))
    main(Path(sys.argv[1]).resolve())
