"""Build blixtbo/data/kommuner.json and orter.tsv from GeoNames (CC BY 4.0, https://www.geonames.org).

Usage: python scripts/build_geo_data.py SE.txt scb_meta.json OUT_DIR
  SE.txt        = https://download.geonames.org/export/dump/SE.zip  (coordinates)
  scb_meta.json = GET https://api.scb.se/OV0104/v1/doris/sv/ssd/START/BE/BE0101/BE0101A/BefolkningNy
                  (SCB open data: the 290 official kommun codes and names)

kommuner.json: the 290 kommuner (SCB kommunkod), their län and a centre point.
  Centre = the kommun's seat (PPLA2) or national capital (PPLC) / county seat (PPLA), else the
  most populous place, else the ADM2 point. It is the "centrum" the distance is measured to.
orter.tsv: place name -> kommunkod (+ coordinates), used to place a listing whose "city" is a locality
  (Ösmo, Spånga, Tumba ...) in its kommun.
"""

import json
import sys
from collections import defaultdict
from pathlib import Path

LAN_NAMES = {
    "01": "Stockholms län", "03": "Uppsala län", "04": "Södermanlands län", "05": "Östergötlands län",
    "06": "Jönköpings län", "07": "Kronobergs län", "08": "Kalmar län", "09": "Gotlands län",
    "10": "Blekinge län", "12": "Skåne län", "13": "Hallands län", "14": "Västra Götalands län",
    "17": "Värmlands län", "18": "Örebro län", "19": "Västmanlands län", "20": "Dalarnas län",
    "21": "Gävleborgs län", "22": "Västernorrlands län", "23": "Jämtlands län", "24": "Västerbottens län",
    "25": "Norrbottens län",
}


def main(se_path: str, scb_path: str, out_dir: str) -> None:
    meta = json.load(open(scb_path, encoding="utf8"))
    region = next(v for v in meta["variables"] if v["code"] == "Region")
    official = {c: t for c, t in zip(region["values"], region["valueTexts"]) if len(c) == 4}
    rows = [line.rstrip("\n").split("\t") for line in open(se_path, encoding="utf8")]
    adm2 = {r[11]: r for r in rows if r[7] == "ADM2"}
    best: dict[str, tuple[int, int, list]] = {}
    rank = {"PPLC": 0, "PPLA2": 1, "PPLA": 2}
    for r in rows:
        if r[6] != "P" or r[11] not in adm2:
            continue
        code = r[11]
        pop = int(r[14] or 0)
        key = (rank.get(r[7], 3), -pop)
        if code not in best or key < best[code][:2]:
            best[code] = (key[0], key[1], r)
    kommuner = []
    for code, row in sorted(adm2.items()):
        name = official[code]
        pick = best.get(code)
        if pick and pick[0] <= 2:
            centre = pick[2]
        else:
            centre = row
        lan = code[:2]
        kommuner.append({
            "code": code,
            "name": name,
            "lan": lan,
            "lanName": LAN_NAMES[lan],
            "lat": round(float(centre[4]), 5),
            "lon": round(float(centre[5]), 5),
            "centre": {"Gothenburg": "Göteborg"}.get(centre[1], centre[1]) if centre is not row else name,
        })
    assert len(kommuner) == 290 and set(official) == set(adm2), (len(kommuner), set(official) ^ set(adm2))
    out = Path(out_dir)
    (out / "kommuner.json").write_text(json.dumps(kommuner, ensure_ascii=False, separators=(",", ":")), encoding="utf8")
    seen = set()
    lines = []
    for r in rows:
        if r[6] != "P" or r[11] not in adm2:
            continue
        key = (r[1].lower(), r[11])
        if key in seen:
            continue
        seen.add(key)
        lines.append(f"{r[1]}\t{r[11]}\t{float(r[4]):.4f}\t{float(r[5]):.4f}\t{int(r[14] or 0)}")
    (out / "orter.tsv").write_text("\n".join(lines) + "\n", encoding="utf8")
    print(len(kommuner), "kommuner,", len(lines), "orter")


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2], sys.argv[3])
