"""Self-host the two webfonts so the site makes zero third-party requests.

Space Grotesk ships as a variable font (300-700), so one file per subset covers
every weight we use; DM Mono is static and needs 400 and 500. Both subsets are
kept because latin alone lacks the Turkish İ ı ş ğ.
Both families are SIL OFL 1.1 (see assets/fonts/LICENSE).

    python scripts/fetch_fonts.py

Re-run only when the type choices change; it rewrites assets/fonts/ from scratch.
"""
import hashlib
import io
import os
import re
import urllib.request

UA = ("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
      "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36")
FAMILIES = [
    ("Space Grotesk", "family=Space+Grotesk:wght@400..700"),
    ("DM Mono", "family=DM+Mono:wght@400;500"),
]
KEEP = {"latin", "latin-ext"}
OUT_DIR = os.path.join("assets", "fonts")


def get(url, binary=False):
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=60) as r:
        data = r.read()
    return data if binary else data.decode("utf-8")


def main():
    for name in os.listdir(OUT_DIR) if os.path.isdir(OUT_DIR) else []:
        if name.endswith(".woff2"):
            os.remove(os.path.join(OUT_DIR, name))
    os.makedirs(OUT_DIR, exist_ok=True)

    faces = []
    seen = {}
    for family, param in FAMILIES:
        css = get("https://fonts.googleapis.com/css2?" + param + "&display=swap")
        for subset, body in re.findall(
                r"/\*\s*([a-z-]+)\s*\*/\s*@font-face\s*\{(.*?)\}", css, re.S):
            if subset not in KEEP:
                continue
            url = re.search(r"url\((https://[^)]+\.woff2)\)", body).group(1)
            weight = re.search(r"font-weight:\s*([^;]+);", body).group(1).strip()
            urange = re.search(r"unicode-range:\s*([^;]+);", body).group(1).strip()
            blob = get(url, binary=True)
            key = hashlib.sha256(blob).hexdigest()
            if key in seen:
                slug = seen[key]
            else:
                slug = ("-".join([family.lower().replace(" ", ""),
                                  weight.replace(" ", "-"), subset]) + ".woff2")
                seen[key] = slug
                with open(os.path.join(OUT_DIR, slug), "wb") as fh:
                    fh.write(blob)
                print(f"  {slug:32s} {len(blob):>7,d} B")
            faces.append((family, weight, slug, urange))

    lines = [
        "/* Space Grotesk (variable 400-700) + DM Mono, self-hosted so the site",
        " * loads nothing from a third-party origin. latin-ext is kept because",
        " * Turkish needs I./i./s./g. beyond the plain latin subset.",
        " *",
        " * Upstream: google/fonts/ofl/spacegrotesk, google/fonts/ofl/dmmono",
        " * Licensed under the SIL Open Font License 1.1 - see LICENSE.",
        " * Regenerate with: python scripts/fetch_fonts.py",
        " */",
    ]
    for family, weight, slug, urange in faces:
        lines += [
            "@font-face{",
            f"  font-family:'{family}';",
            "  font-style:normal;",
            f"  font-weight:{weight};",
            "  font-display:swap;",
            f"  src:url('{slug}') format('woff2');",
            f"  unicode-range:{urange};",
            "}",
        ]
    with io.open(os.path.join(OUT_DIR, "fonts.css"), "w",
                 encoding="utf-8", newline="\n") as fh:
        fh.write("\n".join(lines) + "\n")
    print("faces declared:", len(faces), "| files:", len(seen))


if __name__ == "__main__":
    main()
