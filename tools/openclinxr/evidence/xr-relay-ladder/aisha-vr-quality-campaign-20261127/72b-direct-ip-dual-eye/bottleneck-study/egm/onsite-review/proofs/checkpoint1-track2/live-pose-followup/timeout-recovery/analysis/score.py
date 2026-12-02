"""Reuse the stereo-pacing scorer with archives stored under each fault arm."""
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "quest-pairing"))
from score import score


if __name__ == "__main__":
    for spec in sys.argv[1:]:
        path, treatment = spec.split("=", 1)
        batch = Path(path)
        for row in score(batch, treatment, archive_root=batch.parent/"evidence",
                         relative_base=batch.parent):
            print(json.dumps(row, separators=(",", ":")))
