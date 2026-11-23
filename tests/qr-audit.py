"""Contrôle hors ligne des cartes imprimables. Dépendances : Pillow et zxing-cpp."""
import base64
from collections import Counter
import html
import io
import json
from pathlib import Path
import re
from urllib.parse import parse_qs, urlsplit

from PIL import Image
import zxingcpp

root = Path(__file__).resolve().parents[1]
if any("data:image/png;base64" in p.read_text(errors="ignore") and "QR_PERS_001" in p.read_text(errors="ignore")
       for p in (root / "public").rglob("*") if p.is_file() and p.suffix in (".html", ".js")):
    raise AssertionError("Une planche QR reste dans Firebase Hosting.")
sheet = (root / "functions/private/qr-print.html").read_text()
seed = json.loads((root / "scripts/data.json").read_text())
project = json.loads((root / ".firebaserc").read_text())["projects"]["default"]
expected = {f"QR_PERS_{n:03}": ("p", name) for n, name in enumerate(seed["nicknames"], start=1)}
for record in seed["items"] + seed["places"]:
    expected[record["qrToken"]] = ("scan", record["name"])

cards = re.findall(r'<img src="data:image/png;base64,([^"]+)"><strong>(.*?)</strong><small>(.*?)</small>', sheet)
matches = Counter()
seen = set()
errors = []
for binary, name, token in cards:
    pixels = Image.open(io.BytesIO(base64.b64decode(binary))).convert("RGB")
    decoded = zxingcpp.read_barcode(pixels)
    if not decoded or token in seen or token not in expected:
        errors.append(token)
        continue
    seen.add(token)
    field, original_name = expected[token]
    url = urlsplit(decoded.text)
    if (url.scheme != "https" or url.hostname != f"{project}.web.app" or url.path not in ("", "/")
            or parse_qs(url.query) != {field: [token]} or html.unescape(name) != original_name):
        errors.append(token)
    else:
        matches[token.split("_")[1]] += 1
errors.extend(sorted(set(expected) - seen))
print(json.dumps({"cartes": len(cards), "conformes": matches, "erreurs": errors}, ensure_ascii=False, indent=2))
if errors:
    raise SystemExit(1)
