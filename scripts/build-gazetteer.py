#!/usr/bin/env python3
"""Builds src-tauri/resources/gazetteer.tsv.gz from a GeoNames dump.

Download and unzip these from https://download.geonames.org/export/dump/ into
an empty directory, then pass that directory:

    cities5000.zip, admin1CodesASCII.txt, countryInfo.txt

    python3 -I scripts/build-gazetteer.py <dump directory>

Each output line is: name, alternate names joined by commas, region, country,
latitude and longitude. Lines are ordered by population, largest first, which
is how suggestions are ranked.
"""

import gzip
import sys
import unicodedata
from pathlib import Path

OUTPUT = Path(__file__).resolve().parent.parent / "src-tauri/resources/gazetteer.tsv.gz"


def fold(name):
    decomposed = unicodedata.normalize("NFD", name)
    return "".join(c for c in decomposed if not unicodedata.combining(c)).casefold()


# Other scripts would only match a location typed in that script, lowercase
# entries are mostly machine transliterations, and short capitals are airport
# codes, so none of them earns its size.
def is_latin_name(name):
    letters = [c for c in name if c.isalpha()]
    return (
        bool(letters)
        and letters[0].isupper()
        and not (len(name) <= 4 and name.isupper())
        and all(unicodedata.name(c, "").startswith("LATIN") for c in letters)
    )


def main(dump):
    countries = {}
    for line in (dump / "countryInfo.txt").read_text(encoding="utf-8").splitlines():
        if line and not line.startswith("#"):
            fields = line.split("\t")
            countries[fields[0]] = fields[4]
    regions = {}
    for line in (dump / "admin1CodesASCII.txt").read_text(encoding="utf-8").splitlines():
        code, name, *_ = line.split("\t")
        regions[code] = name

    places = []
    for line in (dump / "cities5000.txt").read_text(encoding="utf-8").splitlines():
        fields = line.split("\t")
        name, alternates = fields[1], fields[3]
        country, admin1 = fields[8], fields[10]
        seen = {fold(name)}
        kept = []
        for alternate in alternates.split(","):
            alternate = alternate.strip()
            if is_latin_name(alternate) and fold(alternate) not in seen:
                seen.add(fold(alternate))
                kept.append(alternate)
        places.append(
            (
                int(fields[14] or 0),
                [
                    name,
                    ",".join(kept),
                    regions.get(f"{country}.{admin1}", ""),
                    countries.get(country, country),
                    # Four decimals is about 10 m, finer than a suggestion needs.
                    f"{float(fields[4]):.4f}",
                    f"{float(fields[5]):.4f}",
                ],
            )
        )
    places.sort(key=lambda place: (-place[0], place[1][0]))
    text = "".join("\t".join(row) + "\n" for _, row in places)
    OUTPUT.parent.mkdir(exist_ok=True)
    # A fixed mtime keeps the output identical across runs.
    with gzip.GzipFile(OUTPUT, "wb", compresslevel=9, mtime=0) as output:
        output.write(text.encode("utf-8"))
    print(f"{len(places)} places, {len(text.encode()):,} bytes, {OUTPUT.stat().st_size:,} compressed")


if __name__ == "__main__":
    main(Path(sys.argv[1]))
