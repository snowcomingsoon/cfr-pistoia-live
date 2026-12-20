#!/usr/bin/env python3
"""Fetch and normalize live CFR Toscana data for IdroPistoia Live (stdlib only)."""

from __future__ import annotations

import argparse
import concurrent.futures
import datetime as dt
import html as html_lib
import json
import os
import re
import sys
import urllib.error
import urllib.request
from zoneinfo import ZoneInfo

BASE = "https://www.cfr.toscana.it"
USER_AGENT = "IdroPistoiaLive/1.0 (+https://snowcomingsoon.github.io/cfr-pistoia-live/)"
try:
    ROME_TZ: dt.tzinfo = ZoneInfo("Europe/Rome")
except Exception:
    # Pure-stdlib Europe/Rome fallback (EU DST: last Sunday of March to last Sunday of October)
    def _last_sunday(year: int, month: int) -> dt.date:
        if month == 12:
            last = dt.date(year, 12, 31)
        else:
            last = dt.date(year, month + 1, 1) - dt.timedelta(days=1)
        return last - dt.timedelta(days=(last.weekday() + 1) % 7)

    class _RomeFallbackTZ(dt.tzinfo):
        def _is_dst(self, d: dt.datetime) -> bool:
            naive = d.replace(tzinfo=None)
            start = dt.datetime.combine(_last_sunday(naive.year, 3), dt.time(1, 0))
            end = dt.datetime.combine(_last_sunday(naive.year, 10), dt.time(1, 0))
            return start <= naive < end

        def utcoffset(self, d: dt.datetime | None) -> dt.timedelta:
            if d is None:
                return dt.timedelta(hours=1)
            return dt.timedelta(hours=2 if self._is_dst(d) else 1)

        def dst(self, d: dt.datetime | None) -> dt.timedelta:
            if d is None:
                return dt.timedelta(0)
            return dt.timedelta(hours=1 if self._is_dst(d) else 0)

        def tzname(self, d: dt.datetime | None) -> str:
            return "CEST" if (d is not None and self._is_dst(d)) else "CET"

    ROME_TZ = _RomeFallbackTZ()


def fetch_bytes(url: str, timeout: int = 20) -> bytes:
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": USER_AGENT,
            "Accept": "text/html,application/json;q=0.9,*/*;q=0.8",
            "Accept-Language": "it-IT,it;q=0.9,en;q=0.5",
        },
    )
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read()


def fetch_text(url: str, timeout: int = 20) -> str:
    raw = fetch_bytes(url, timeout=timeout)
    try:
        return raw.decode("utf-8")
    except UnicodeDecodeError:
        return raw.decode("latin-1", errors="replace")


def strip_tags(val: str) -> str:
    if not val:
        return ""
    text = re.sub(r"<br\s*/?>", " ", val, flags=re.I)
    text = re.sub(r"<[^>]+>", "", text)
    return re.sub(r"\s+", " ", html_lib.unescape(text)).strip()


def to_float(val: object) -> float | None:
    if val is None:
        return None
    s = strip_tags(str(val)).replace(",", ".").strip()
    if not s or s in ("-", "--", "---", "N/D", "n/d"):
        return None
    try:
        return float(s)
    except ValueError:
        return None


def parse_stazioni_active_array(page_html: str) -> list[list[str]]:
    """Strip /* ... */ decoy comments, locate the active show(var) call, parse JS arrays."""
    no_comments = re.sub(r"/\*.*?\*/", "", page_html, flags=re.S)
    calls = re.findall(r"(?<!function )\bshow\s*\(\s*([A-Za-z0-9_]+)\s*\)\s*;", no_comments)
    var_name = calls[-1] if calls else "VALUES"
    pattern = re.compile(rf"{re.escape(var_name)}\[\d+\]\s*=\s*new Array\((.*?)\);")
    rows: list[list[str]] = []
    for m in pattern.finditer(no_comments):
        raw_items = m.group(1)
        try:
            arr = json.loads("[" + raw_items + "]")
            if isinstance(arr, list):
                rows.append([str(x) if x is not None else "" for x in arr])
        except json.JSONDecodeError:
            continue
    if not rows and var_name != "VALUES":
        pattern_fallback = re.compile(r"VALUES\[\d+\]\s*=\s*new Array\((.*?)\);")
        for m in pattern_fallback.finditer(no_comments):
            try:
                arr = json.loads("[" + m.group(1) + "]")
                if isinstance(arr, list):
                    rows.append([str(x) if x is not None else "" for x in arr])
            except json.JSONDecodeError:
                continue
    return rows


def rain_intensity_label(rate_mm_h: float | None) -> str:
    if rate_mm_h is None or rate_mm_h <= 0:
        return "Asciutto"
    if rate_mm_h < 2.0:
        return "Pioviggine"
    if rate_mm_h < 5.0:
        return "Debole"
    if rate_mm_h < 15.0:
        return "Moderata"
    if rate_mm_h < 30.0:
        return "Forte"
    return "Nubifragio"


def parse_detail_series(page_html: str) -> list[tuple[str, float]]:
    matches = re.findall(
        r'new Array\("[^"]*","(\d{2}/\d{2}/\d{4}\s+\d{2}\.\d{2})","([^"]*)","[^"]*"\)',
        page_html,
    )
    points: list[tuple[str, float]] = []
    for ts_str, raw_val in matches:
        v = to_float(raw_val)
        if v is None:
            continue
        # Compact label "DD/MM HH:MM"
        short_ts = f"{ts_str[:5]} {ts_str[11:13]}:{ts_str[14:16]}"
        points.append((short_ts, v))
    return points


def downsample_hydro(points: list[tuple[str, float]], step: int = 3) -> list[dict[str, object]]:
    if not points:
        return []
    n = len(points)
    max_idx = max(range(n), key=lambda i: points[i][1])
    keep = set(range(0, n, step))
    keep.add(0)
    keep.add(n - 1)
    keep.add(max_idx)
    return [{"t": points[i][0], "v": round(points[i][1], 2)} for i in sorted(keep)]


def downsample_pluvio(points: list[tuple[str, float]], step: int = 3) -> list[dict[str, object]]:
    if not points:
        return []
    n = len(points)
    keep = set(range(0, n, step))
    keep.add(0)
    keep.add(n - 1)
    # Also keep points where there was a steep jump so peaks stay sharp
    prev_val = points[0][1]
    for i in range(1, n):
        if points[i][1] - prev_val >= 2.0:
            keep.add(i)
        prev_val = points[i][1]
    indices = sorted(keep)
    out: list[dict[str, object]] = []
    prev_cum = points[indices[0]][1]
    for idx_pos, i in enumerate(indices):
        cum = round(points[i][1], 2)
        if idx_pos == 0:
            inc = 0.0
        else:
            delta = round(cum - prev_cum, 2)
            inc = delta if delta > 0 else 0.0
        out.append({"t": points[i][0], "cum": cum, "inc": inc})
        prev_cum = cum
    return out


def fetch_detail_idro(station_id: str) -> tuple[str, list[dict[str, object]]]:
    url = f"{BASE}/monitoraggio/dettaglio.php?id={station_id}&type=idro"
    try:
        raw = fetch_text(url, timeout=18)
        pts = parse_detail_series(raw)
        return station_id, downsample_hydro(pts, step=3)
    except Exception:
        return station_id, []


def fetch_detail_pluvio(station_id: str) -> tuple[str, list[dict[str, object]]]:
    url = f"{BASE}/monitoraggio/dettaglio.php?id={station_id}&type=pluvio"
    try:
        raw = fetch_text(url, timeout=18)
        pts = parse_detail_series(raw)
        return station_id, downsample_pluvio(pts, step=3)
    except Exception:
        return station_id, []


def color_to_level(bg_color: str, text_level: str) -> tuple[str, int]:
    bg = bg_color.lower().strip()
    txt = text_level.upper().strip()
    if "ff0000" in bg or "red" in bg or "ROSSO" in txt or "ELEVAT" in txt:
        return "ROSSO", 3
    if "ffa500" in bg or "orange" in bg or "ARANCIO" in txt or "MODERAT" in txt:
        return "ARANCIONE", 2
    if "ffff00" in bg or "yellow" in bg or "GIALL" in txt or "ORDINARI" in txt:
        return "GIALLO", 1
    return "VERDE", 0


def format_risk_name(raw_risk: str) -> str:
    clean = re.sub(r"<br\s*/?>", " — ", raw_risk, flags=re.I)
    clean = strip_tags(clean)
    # Convert shouting all-caps into readable Italian sentence/title case
    replacements = {
        "IDRAULICO — RETICOLO PRINCIPALE": "Idraulico — Reticolo principale",
        "IDRAULICO RETICOLO PRINCIPALE": "Idraulico — Reticolo principale",
        "IDROGEOLOGICO — IDRAULICO RETICOLO MINORE": "Idrogeologico — Reticolo minore",
        "IDROGEOLOGICO IDRAULICO RETICOLO MINORE": "Idrogeologico — Reticolo minore",
        "TEMPORALI FORTI": "Temporali forti",
        "VENTO": "Vento",
        "MAREGGIATE": "Mareggiate",
        "NEVE": "Neve",
        "GHIACCIO": "Ghiaccio",
    }
    upper = re.sub(r"\s+", " ", clean).upper().strip()
    if upper in replacements:
        return replacements[upper]
    return clean.capitalize()


def parse_alerts(note_html: str, pistoia_zones: list[str], zones_map: dict[str, str]) -> list[dict[str, object]]:
    alerts: list[dict[str, object]] = []
    pt_set = set(pistoia_zones)
    for tr_m in re.finditer(r"<tr([^>]*)>(.*?)</tr>", note_html, flags=re.I | re.S):
        attrs, inner = tr_m.group(1), tr_m.group(2)
        if "<th" in inner.lower():
            continue
        tds = re.findall(r"<td[^>]*>(.*?)</td>", inner, flags=re.I | re.S)
        if len(tds) < 4:
            continue
        bg_m = re.search(r"background-color\s*:\s*([^;\"']+)", attrs, flags=re.I)
        bg = bg_m.group(1) if bg_m else ""

        raw_zones = re.sub(r"<br\s*/?>", ",", tds[0], flags=re.I)
        zone_tokens = [
            z.strip().upper()
            for z in re.split(r"[,\s;]+", strip_tags(raw_zones))
            if z.strip()
        ]
        risk_label = format_risk_name(tds[1])
        validity = strip_tags(tds[2])
        crit_text = strip_tags(tds[3])
        level, severity = color_to_level(bg, crit_text)
        affected_pt_zones = [z for z in zone_tokens if z in pt_set]
        alerts.append(
            {
                "zones": zone_tokens,
                "zoneNames": [zones_map.get(z, z) for z in zone_tokens],
                "pistoiaZonesAffected": affected_pt_zones,
                "affectsPistoia": len(affected_pt_zones) > 0,
                "risk": risk_label,
                "validity": validity,
                "level": level,
                "severity": severity,
            }
        )
    alerts.sort(key=lambda a: (-int(a["severity"]), 0 if a["affectsPistoia"] else 1, str(a["risk"])))
    return alerts


def parse_bulletins(home_html: str) -> dict[str, str]:
    out = {"vigilanza": "", "criticita": "", "previsioni": "", "bollettinoUrl": ""}
    for key, idss in (("previsioni", "69"), ("vigilanza", "71"), ("criticita", "76")):
        m = re.search(
            rf"index\.php\?IDS=(?:2|20)&(?:amp;)?IDSS={idss}[^>]*>(.*?)</a>",
            home_html,
            flags=re.I | re.S,
        )
        if m:
            txt = strip_tags(m.group(1))
            if txt:
                out[key] = txt
    # Find latest daily banner title if present
    b_m = re.search(r"Bollettino di</b>\s*([^<]+)", home_html, flags=re.I)
    if b_m:
        out["dataBollettino"] = strip_tags(b_m.group(1))
    pdf_m = re.search(r"admin/archivio/2/bollettino26\.php\?[^\"']+", home_html, flags=re.I)
    if pdf_m:
        out["bollettinoUrl"] = f"{BASE}/{pdf_m.group(0)}"
    return out


def fetch_cfr_data(include_series: bool = True) -> dict[str, object]:
    now_utc = dt.datetime.now(dt.timezone.utc)
    now_rome = now_utc.astimezone(ROME_TZ)

    # 1. Fetch core metadata, tables, zones, alerts, and homepage in parallel
    urls = {
        "meta": f"{BASE}/monitoraggio/actions.php?action=list&rt=idro",
        "idro": f"{BASE}/monitoraggio/stazioni.php?type=idro",
        "pluvio": f"{BASE}/monitoraggio/stazioni.php?type=pluvio",
        "pluvio_step": f"{BASE}/monitoraggio/stazioni.php?type=pluvio_step",
        "zones": f"{BASE}/legenda_aree/ajax.php?type=zone",
        "provinces": f"{BASE}/legenda_aree/ajax.php?type=province",
        "alerts": f"{BASE}/legenda_aree/ajax.php?type=note",
        "home": f"{BASE}/",
    }

    fetched: dict[str, str] = {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=6) as ex:
        fut_map = {ex.submit(fetch_text, u, 25): k for k, u in urls.items()}
        for fut in concurrent.futures.as_completed(fut_map):
            key = fut_map[fut]
            try:
                fetched[key] = fut.result()
            except Exception as exc:
                print(f"[warn] Failed to fetch {key}: {exc}", file=sys.stderr)
                fetched[key] = ""

    # 2. Parse station metadata coordinates
    station_meta: dict[str, dict[str, object]] = {}
    if fetched.get("meta"):
        meta_json = json.loads(fetched["meta"])
        for feat in meta_json.get("features", []):
            sid = str(feat.get("IDStazione", "")).strip()
            if not sid:
                continue
            lat = to_float(feat.get("Lat"))
            lon = to_float(feat.get("Lon"))
            station_meta[sid] = {
                "lat": round(lat, 6) if lat is not None else None,
                "lon": round(lon, 6) if lon is not None else None,
                "comune": strip_tags(str(feat.get("Comune", ""))),
                "nome": strip_tags(str(feat.get("Nome", ""))),
                "provincia": strip_tags(str(feat.get("Provincia", ""))),
                "zona": strip_tags(str(feat.get("SiglaZona", ""))),
                "fiume": strip_tags(str(feat.get("Fiume", ""))),
            }

    # 3. Parse zones & provinces
    zones_map: dict[str, str] = {}
    if fetched.get("zones"):
        try:
            raw_zones = json.loads(fetched["zones"])
            for info in raw_zones.values():
                code = str(info.get("zona", "")).strip().upper()
                name = strip_tags(str(info.get("nome", "")))
                if code:
                    zones_map[code] = name
        except Exception:
            pass

    pistoia_zones = ["A4", "B", "N1", "N2", "R1", "S1"]
    if fetched.get("provinces"):
        try:
            raw_provs = json.loads(fetched["provinces"])
            pt_entry = raw_provs.get("PISTOIA", {})
            z_str = str(pt_entry.get("zone", ""))
            parsed_pt = [z.strip().upper() for z in z_str.split(",") if z.strip()]
            if parsed_pt:
                pistoia_zones = parsed_pt
        except Exception:
            pass

    # 4. Parse weather alerts & bulletins
    alerts = parse_alerts(fetched.get("alerts", ""), pistoia_zones, zones_map)
    bulletins = parse_bulletins(fetched.get("home", ""))

    # 5. Parse hydrometry
    hydro_rows = parse_stazioni_active_array(fetched.get("idro", ""))
    hydro: list[dict[str, object]] = []
    for r in hydro_rows:
        if len(r) < 16:
            continue
        sid = strip_tags(r[0])
        river = strip_tags(r[1])
        name = strip_tags(r[2])
        prov = strip_tags(r[3]).upper()
        basin = strip_tags(r[4])
        zone = strip_tags(r[5]).upper()
        s2 = to_float(r[6])
        s1 = to_float(r[7])
        level = to_float(r[8])
        discharge = to_float(r[9])
        dh1 = to_float(r[10])
        dh3 = to_float(r[11])
        dh6 = to_float(r[12])
        updated_at = strip_tags(r[13])
        status_color = strip_tags(r[14]).lower()
        has_graph = strip_tags(r[15]) == "1"
        trend = strip_tags(r[21]) if len(r) > 21 else ""

        if status_color == "red":
            status, severity = "ROSSO", 3
        elif status_color == "yellow":
            status, severity = "GIALLO", 2
        elif status_color == "blue":
            status, severity = "BLU", 1
        else:
            if s2 is not None and level is not None and level >= s2:
                status, severity = "ROSSO", 3
            elif s1 is not None and level is not None and level >= s1:
                status, severity = "GIALLO", 2
            else:
                status, severity = "VERDE", 0

        pct_s2 = round((level / s2) * 100, 1) if (level is not None and s2 and s2 > 0) else None
        pct_s1 = round((level / s1) * 100, 1) if (level is not None and s1 and s1 > 0) else None
        meta = station_meta.get(sid, {})
        is_pt_area = prov == "PT" or zone == "B"

        hydro.append(
            {
                "id": sid,
                "river": river,
                "name": name,
                "cleanName": re.sub(r"\s*\((?:GPRS|RADIO|GSM|SAT|UMTS)\)\s*", "", name, flags=re.I).strip(),
                "province": prov,
                "comune": meta.get("comune") or "",
                "basin": "" if basin == "-" else basin,
                "zone": zone,
                "zoneName": zones_map.get(zone, zone),
                "lat": meta.get("lat"),
                "lon": meta.get("lon"),
                "level": level,
                "s1": s1,
                "s2": s2,
                "pctS1": pct_s1,
                "pctS2": pct_s2,
                "discharge": discharge,
                "dh1": dh1,
                "dh3": dh3,
                "dh6": dh6,
                "updatedAt": updated_at,
                "status": status,
                "statusColor": status_color or "green",
                "severity": severity,
                "trend": trend,
                "hasGraph": has_graph,
                "isPistoiaArea": is_pt_area,
            }
        )

    hydro.sort(
        key=lambda x: (
            -int(x["severity"]),
            0 if x["isPistoiaArea"] else 1,
            -(float(x["pctS2"]) if x["pctS2"] is not None else -1.0),
            str(x["river"]),
        )
    )

    # 6. Parse 3-hour rainfall step buckets
    step_map: dict[str, dict[str, list[float | None]]] = {}
    if fetched.get("pluvio_step"):
        step_rows = parse_stazioni_active_array(fetched["pluvio_step"])
        for r in step_rows:
            if len(r) < 20:
                continue
            sid = strip_tags(r[0])
            step_map[sid] = {
                "ieri": [to_float(x) for x in r[4:12]],
                "oggi": [to_float(x) for x in r[12:20]],
            }

    # 7. Parse pluviometry
    pluvio_rows = parse_stazioni_active_array(fetched.get("pluvio", ""))
    pluvio: list[dict[str, object]] = []
    for r in pluvio_rows:
        if len(r) < 19:
            continue
        sid = strip_tags(r[0])
        name = strip_tags(r[1])
        prov = strip_tags(r[2]).upper()
        zone = strip_tags(r[3]).upper()
        mm15 = to_float(r[4])
        mm1 = to_float(r[5])
        mm3 = to_float(r[6])
        mm6 = to_float(r[7])
        mm12 = to_float(r[8])
        mm24 = to_float(r[9])
        mm36 = to_float(r[10])
        updated_at = strip_tags(r[11])
        tr = {
            "1h": strip_tags(r[12]),
            "3h": strip_tags(r[13]),
            "6h": strip_tags(r[14]),
            "12h": strip_tags(r[15]),
            "24h": strip_tags(r[16]),
        }
        altitude = to_float(r[17])
        has_graph = strip_tags(r[18]) == "1"
        rain_rate = round(mm15 * 4.0, 1) if mm15 is not None else None
        meta = station_meta.get(sid, {})
        is_pt_area = prov == "PT" or zone == "B"

        entry: dict[str, object] = {
            "id": sid,
            "name": name,
            "cleanName": re.sub(r"\s*\((?:GPRS|RADIO|GSM|SAT|UMTS)\)\s*", "", name, flags=re.I).strip(),
            "province": prov,
            "comune": meta.get("comune") or "",
            "zone": zone,
            "zoneName": zones_map.get(zone, zone),
            "lat": meta.get("lat"),
            "lon": meta.get("lon"),
            "altitude": int(altitude) if altitude is not None else None,
            "mm15m": mm15,
            "mm1h": mm1,
            "mm3h": mm3,
            "mm6h": mm6,
            "mm12h": mm12,
            "mm24h": mm24,
            "mm36h": mm36,
            "rainRateMmH": rain_rate,
            "rainRate1h": mm1,
            "intensity": rain_intensity_label(rain_rate),
            "tr": tr,
            "updatedAt": updated_at,
            "hasGraph": has_graph,
            "isPistoiaArea": is_pt_area,
        }
        if is_pt_area and sid in step_map:
            entry["steps3h"] = step_map[sid]
        pluvio.append(entry)

    pluvio.sort(key=lambda x: (-(float(x["mm24h"]) if x["mm24h"] is not None else -1.0), str(x["cleanName"])))

    # 8. Fetch 48h 5-min time series for Pistoia / Zona B stations
    series_idro: dict[str, list[dict[str, object]]] = {}
    series_pluvio: dict[str, list[dict[str, object]]] = {}
    if include_series:
        idro_targets = [str(s["id"]) for s in hydro if s["isPistoiaArea"] and s["hasGraph"]]
        pluvio_targets = [str(s["id"]) for s in pluvio if s["province"] == "PT" and s["hasGraph"]]
        with concurrent.futures.ThreadPoolExecutor(max_workers=10) as ex:
            idro_futs = [ex.submit(fetch_detail_idro, sid) for sid in idro_targets]
            pluvio_futs = [ex.submit(fetch_detail_pluvio, sid) for sid in pluvio_targets]
            for f in concurrent.futures.as_completed(idro_futs):
                sid, pts = f.result()
                if pts:
                    series_idro[sid] = pts
            for f in concurrent.futures.as_completed(pluvio_futs):
                sid, pts = f.result()
                if pts:
                    series_pluvio[sid] = pts

    # 9. Compute summary KPIs
    pt_hydro = [s for s in hydro if s["isPistoiaArea"]]
    pt_pluvio = [s for s in pluvio if s["province"] == "PT"]
    pt_alerts = [a for a in alerts if a["affectsPistoia"]]
    max_alert_sev = max((int(a["severity"]) for a in pt_alerts), default=0)
    sev_label_map = {0: "VERDE", 1: "GIALLO", 2: "ARANCIONE", 3: "ROSSO"}

    max_rain_24 = max(pt_pluvio, key=lambda x: float(x["mm24h"]) if x["mm24h"] is not None else -1.0, default=None)
    max_rain_rate = max(pt_pluvio, key=lambda x: float(x["rainRateMmH"]) if x["rainRateMmH"] is not None else -1.0, default=None)

    summary = {
        "pistoiaMaxAlert": sev_label_map[max_alert_sev],
        "pistoiaMaxAlertSeverity": max_alert_sev,
        "pistoiaAlertCount": len(pt_alerts),
        "totalAlertCount": len(alerts),
        "hydroPtRed": sum(1 for s in pt_hydro if s["severity"] == 3),
        "hydroPtYellow": sum(1 for s in pt_hydro if s["severity"] == 2),
        "hydroPtTotal": len(pt_hydro),
        "hydroAllRed": sum(1 for s in hydro if s["severity"] == 3),
        "hydroAllYellow": sum(1 for s in hydro if s["severity"] == 2),
        "hydroAllTotal": len(hydro),
        "pluvioPtTotal": len(pt_pluvio),
        "pluvioAllTotal": len(pluvio),
        "maxRain24hPt": (
            {"name": max_rain_24["cleanName"], "mm": max_rain_24["mm24h"], "id": max_rain_24["id"]}
            if max_rain_24
            else None
        ),
        "maxRainRatePt": (
            {"name": max_rain_rate["cleanName"], "rate": max_rain_rate["rainRateMmH"], "mm15m": max_rain_rate["mm15m"], "id": max_rain_rate["id"]}
            if max_rain_rate
            else None
        ),
    }

    return {
        "generatedAt": now_utc.isoformat(),
        "generatedAtRome": now_rome.strftime("%d/%m/%Y %H:%M"),
        "sourceUrl": BASE,
        "bulletins": bulletins,
        "zones": zones_map,
        "pistoiaZones": pistoia_zones,
        "alerts": alerts,
        "summary": summary,
        "hydro": hydro,
        "pluvio": pluvio,
        "series": {
            "idro": series_idro,
            "pluvio": series_pluvio,
        },
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Fetch live CFR Toscana telemetry JSON.")
    parser.add_argument("--out", default="data/live-cfr.json", help="Output JSON path")
    parser.add_argument("--no-series", action="store_true", help="Skip 48h dettaglio.php series")
    args = parser.parse_args()

    payload = fetch_cfr_data(include_series=not args.no_series)
    hydro_count = len(payload["hydro"])  # type: ignore[arg-type]
    pluvio_count = len(payload["pluvio"])  # type: ignore[arg-type]
    if hydro_count == 0 or pluvio_count == 0:
        print(f"ERROR: Parsed 0 stations (hydro={hydro_count}, pluvio={pluvio_count})", file=sys.stderr)
        return 1

    out_dir = os.path.dirname(os.path.abspath(args.out))
    if out_dir:
        os.makedirs(out_dir, exist_ok=True)
    with open(args.out, "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, separators=(",", ":"))

    size_kb = os.path.getsize(args.out) / 1024.0
    s = payload["summary"]  # type: ignore[assignment]
    series = payload["series"]  # type: ignore[assignment]
    print(
        f"OK {args.out} ({size_kb:.1f} KB) | "
        f"hydro={hydro_count} (PT+B={s['hydroPtTotal']}, red={s['hydroPtRed']}, yellow={s['hydroPtYellow']}) | "
        f"pluvio={pluvio_count} (PT={s['pluvioPtTotal']}) | "
        f"alerts={s['totalAlertCount']} (PT={s['pistoiaAlertCount']}, max={s['pistoiaMaxAlert']}) | "
        f"series idro={len(series['idro'])}, pluvio={len(series['pluvio'])}"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
