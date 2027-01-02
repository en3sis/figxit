import json
import sys
from pathlib import Path

from PIL import Image


def check(folder, case):
    report = json.loads((folder / f"{case}.json").read_text())
    image = Image.open(folder / f"{case}.png").convert("RGB")
    x, y = report["popupX"], report["popupY"]
    w, h = round(report["cellWidth"]), round(report["cellHeight"])
    if report["gap"] != 6 or report["scale"] != 1 or w < 3 or h < 3:
        return f"unexpected measurements {report}"
    if case in ("native-split", "tmux-right", "tmux-bottom") and x < image.width // 2:
        return "expected the focused right pane"
    if case == "tmux-bottom" and y < image.height // 2:
        return "expected the lower tmux pane"
    if case == "native-split" and report["source"] != "ax":
        return "missing focused pane bounds"
    if case == "balanced" and report["balance"] != "true":
        return "balanced padding was not applied"
    if case == "default" and (report["insetX"], report["insetY"]) != (2, 2):
        return "unexpected default padding"
    if case == "zero" and (report["insetX"] or report["insetY"]):
        return "explicit zero padding was lost"
    if case == "custom" and (report["insetX"], report["insetY"]) != (18, 40):
        return "expected 14 × 30 points at 96 dpi"
    if not (0 < x < image.width - 100 and h + 7 <= y < image.height - 4):
        return "popup outside the test display"

    def bright(px, py):
        return min(image.getpixel((px, py))) > 210

    top = y - 6 - h
    if not all(bright(x + i, top + j) for i in range(w) for j in range(h)):
        return "missing cursor at the expected cell"
    if bright(x - 1, top) or bright(x + w, top) or bright(x, top - 1):
        return "cursor edges do not match the reported cell"
    if any(bright(x + w // 2, j) for j in range(y - 6, y)):
        return "cursor overlaps the gap"
    for px in range(x + 24, x + 100):
        if max(image.getpixel((px, y - 1))) > 90 or min(image.getpixel((px, y))) < 95 or not bright(px, y + 2):
            return "popup border does not match the reported origin"


if __name__ == "__main__":
    failed = False
    for name in ("default", "zero", "custom", "balanced", "native-split", "tmux", "tmux-right", "tmux-bottom"):
        problem = check(Path(sys.argv[1]) / "results", name)
        print(f"{name:14} {problem or 'ok'}")
        failed |= bool(problem)
    sys.exit(int(failed))
