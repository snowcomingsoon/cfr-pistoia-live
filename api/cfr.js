const BASE = "https://www.cfr.toscana.it";
const UA = "IdroPistoiaLive/1.0 (+https://snowcomingsoon.github.io/cfr-pistoia-live/)";

async function fetchText(url, timeoutMs = 15000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": UA, "Accept-Language": "it-IT,it;q=0.9" },
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
    const buf = await res.arrayBuffer();
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(buf);
    } catch {
      return new TextDecoder("iso-8859-1").decode(buf);
    }
  } finally {
    clearTimeout(timer);
  }
}

function stripTags(val) {
  if (!val) return "";
  return String(val)
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<[^>]+>/g, "")
    .replace(/&agrave;/gi, "à")
    .replace(/&egrave;/gi, "è")
    .replace(/&igrave;/gi, "ì")
    .replace(/&ograve;/gi, "ò")
    .replace(/&ugrave;/gi, "ù")
    .replace(/&amp;/gi, "&")
    .replace(/&nbsp;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function toFloat(val) {
  if (val === null || val === undefined) return null;
  const s = stripTags(val).replace(",", ".").trim();
  if (!s || s === "-" || s === "--" || s === "---") return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function parseStazioniArray(html) {
  const clean = html.replace(/\/\*[\s\S]*?\*\//g, "");
  const calls = [...clean.matchAll(/(?<!function )\bshow\s*\(\s*([A-Za-z0-9_]+)\s*\)\s*;/g)];
  let varName = calls.length ? calls[calls.length - 1][1] : "VALUES";
  const extract = (name) => {
    const re = new RegExp(`${name}\\[\\d+\\]\\s*=\\s*new Array\\((.*?)\\);`, "g");
    const rows = [];
    for (const m of clean.matchAll(re)) {
      try {
        const arr = JSON.parse("[" + m[1] + "]");
        if (Array.isArray(arr)) rows.push(arr.map((x) => (x == null ? "" : String(x))));
      } catch {
        // skip malformed row
      }
    }
    return rows;
  };
  let rows = extract(varName);
  if (!rows.length && varName !== "VALUES") rows = extract("VALUES");
  return rows;
}

function rainIntensity(rate) {
  if (rate === null || rate <= 0) return "Asciutto";
  if (rate < 2) return "Pioviggine";
  if (rate < 5) return "Debole";
  if (rate < 15) return "Moderata";
  if (rate < 30) return "Forte";
  return "Nubifragio";
}

function formatRisk(raw) {
  const clean = stripTags(raw.replace(/<br\s*\/?>/gi, " — "));
  const upper = clean.toUpperCase().replace(/\s+/g, " ").trim();
  const map = {
    "IDRAULICO — RETICOLO PRINCIPALE": "Idraulico — Reticolo principale",
    "IDROGEOLOGICO — IDRAULICO RETICOLO MINORE": "Idrogeologico — Reticolo minore",
    "TEMPORALI FORTI": "Temporali forti",
    "VENTO": "Vento",
    "MAREGGIATE": "Mareggiate",
    "NEVE": "Neve",
    "GHIACCIO": "Ghiaccio",
  };
  return map[upper] || clean.charAt(0).toUpperCase() + clean.slice(1).toLowerCase();
}

function parseDetailSeries(html, isPluvio) {
  const re = /new Array\("[^"]*","(\d{2}\/\d{2}\/\d{4}\s+\d{2}\.\d{2})","([^"]*)","[^"]*"\)/g;
  const pts = [];
  for (const m of html.matchAll(re)) {
    const v = toFloat(m[2]);
    if (v === null) continue;
    const raw = m[1];
    pts.push([`${raw.slice(0, 5)} ${raw.slice(11, 13)}:${raw.slice(14, 16)}`, v]);
  }
  if (!pts.length) return [];
  const keep = new Set();
  for (let i = 0; i < pts.length; i += 3) keep.add(i);
  keep.add(0);
  keep.add(pts.length - 1);
  if (!isPluvio) {
    let maxI = 0;
    for (let i = 1; i < pts.length; i++) if (pts[i][1] > pts[maxI][1]) maxI = i;
    keep.add(maxI);
    return [...keep].sort((a, b) => a - b).map((i) => ({ t: pts[i][0], v: Number(pts[i][1].toFixed(2)) }));
  }
  const indices = [...keep].sort((a, b) => a - b);
  let prev = pts[indices[0]][1];
  return indices.map((i, pos) => {
    const cum = Number(pts[i][1].toFixed(2));
    const inc = pos === 0 ? 0 : Math.max(0, Number((cum - prev).toFixed(2)));
    prev = cum;
    return { t: pts[i][0], cum, inc };
  });
}

function formatRomeNow() {
  return new Intl.DateTimeFormat("it-IT", {
    timeZone: "Europe/Rome",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  })
    .format(new Date())
    .replace(",", "");
}

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Cache-Control", "s-maxage=60, stale-while-revalidate=120");
  try {
    const [metaRaw, idroRaw, pluvioRaw, stepRaw, zonesRaw, provRaw, alertsRaw, homeRaw] =
      await Promise.all([
        fetchText(`${BASE}/monitoraggio/actions.php?action=list&rt=idro`),
        fetchText(`${BASE}/monitoraggio/stazioni.php?type=idro`),
        fetchText(`${BASE}/monitoraggio/stazioni.php?type=pluvio`),
        fetchText(`${BASE}/monitoraggio/stazioni.php?type=pluvio_step`),
        fetchText(`${BASE}/legenda_aree/ajax.php?type=zone`),
        fetchText(`${BASE}/legenda_aree/ajax.php?type=province`),
        fetchText(`${BASE}/legenda_aree/ajax.php?type=note`),
        fetchText(`${BASE}/`),
      ]);

    const stationMeta = {};
    for (const f of JSON.parse(metaRaw).features || []) {
      const sid = String(f.IDStazione || "").trim();
      if (!sid) continue;
      stationMeta[sid] = {
        lat: toFloat(f.Lat),
        lon: toFloat(f.Lon),
        comune: stripTags(f.Comune),
      };
    }

    const zonesMap = {};
    for (const info of Object.values(JSON.parse(zonesRaw))) {
      if (info.zona) zonesMap[String(info.zona).toUpperCase()] = stripTags(info.nome);
    }

    const provObj = JSON.parse(provRaw);
    const pistoiaZones = (provObj.PISTOIA?.zone || "A4,B,N1,N2,R1,S1")
      .split(",")
      .map((z) => z.trim().toUpperCase())
      .filter(Boolean);
    const ptSet = new Set(pistoiaZones);

    const alerts = [];
    for (const tr of alertsRaw.matchAll(/<tr([^>]*)>([\s\S]*?)<\/tr>/gi)) {
      if (/<th/i.test(tr[2])) continue;
      const tds = [...tr[2].matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map((m) => m[1]);
      if (tds.length < 4) continue;
      const bg = (tr[1].match(/background-color\s*:\s*([^;"']+)/i)?.[1] || "").toLowerCase();
      const zoneTokens = stripTags(tds[0].replace(/<br\s*\/?>/gi, ","))
        .split(/[,\s;]+/)
        .map((z) => z.trim().toUpperCase())
        .filter(Boolean);
      const crit = stripTags(tds[3]).toUpperCase();
      let level = "VERDE";
      let severity = 0;
      if (bg.includes("ff0000") || crit.includes("ROSSO")) [level, severity] = ["ROSSO", 3];
      else if (bg.includes("ffa500") || crit.includes("ARANCIO")) [level, severity] = ["ARANCIONE", 2];
      else if (bg.includes("ffff00") || crit.includes("GIALL")) [level, severity] = ["GIALLO", 1];
      const ptAff = zoneTokens.filter((z) => ptSet.has(z));
      alerts.push({
        zones: zoneTokens,
        zoneNames: zoneTokens.map((z) => zonesMap[z] || z),
        pistoiaZonesAffected: ptAff,
        affectsPistoia: ptAff.length > 0,
        risk: formatRisk(tds[1]),
        validity: stripTags(tds[2]),
        level,
        severity,
      });
    }
    alerts.sort((a, b) => b.severity - a.severity || (b.affectsPistoia ? 1 : 0) - (a.affectsPistoia ? 1 : 0));

    const bulletins = {};
    for (const [k, idss] of [["previsioni", "69"], ["vigilanza", "71"], ["criticita", "76"]]) {
      const m = homeRaw.match(new RegExp(`index\\.php\\?IDS=(?:2|20)&(?:amp;)?IDSS=${idss}[^>]*>([\\s\\S]*?)<\\/a>`, "i"));
      if (m) bulletins[k] = stripTags(m[1]);
    }

    const hydro = parseStazioniArray(idroRaw)
      .filter((r) => r.length >= 16)
      .map((r) => {
        const id = stripTags(r[0]);
        const prov = stripTags(r[3]).toUpperCase();
        const zone = stripTags(r[5]).toUpperCase();
        const s2 = toFloat(r[6]);
        const s1 = toFloat(r[7]);
        const level = toFloat(r[8]);
        const sc = stripTags(r[14]).toLowerCase();
        let status = "VERDE";
        let severity = 0;
        if (sc === "red" || (s2 !== null && level !== null && level >= s2)) [status, severity] = ["ROSSO", 3];
        else if (sc === "yellow" || (s1 !== null && level !== null && level >= s1)) [status, severity] = ["GIALLO", 2];
        else if (sc === "blue") [status, severity] = ["BLU", 1];
        const meta = stationMeta[id] || {};
        const name = stripTags(r[2]);
        return {
          id,
          river: stripTags(r[1]),
          name,
          cleanName: name.replace(/\s*\((?:GPRS|RADIO|GSM|SAT|UMTS)\)\s*/i, "").trim(),
          province: prov,
          comune: meta.comune || "",
          basin: stripTags(r[4]) === "-" ? "" : stripTags(r[4]),
          zone,
          zoneName: zonesMap[zone] || zone,
          lat: meta.lat ?? null,
          lon: meta.lon ?? null,
          level,
          s1,
          s2,
          pctS1: s1 && level !== null ? Number(((level / s1) * 100).toFixed(1)) : null,
          pctS2: s2 && level !== null ? Number(((level / s2) * 100).toFixed(1)) : null,
          discharge: toFloat(r[9]),
          dh1: toFloat(r[10]),
          dh3: toFloat(r[11]),
          dh6: toFloat(r[12]),
          updatedAt: stripTags(r[13]),
          status,
          statusColor: sc || "green",
          severity,
          trend: stripTags(r[21] || ""),
          hasGraph: stripTags(r[15]) === "1",
          isPistoiaArea: prov === "PT" || zone === "B",
        };
      })
      .sort((a, b) => b.severity - a.severity || (b.isPistoiaArea ? 1 : 0) - (a.isPistoiaArea ? 1 : 0) || (b.pctS2 ?? -1) - (a.pctS2 ?? -1));

    const stepMap = {};
    for (const r of parseStazioniArray(stepRaw)) {
      if (r.length >= 20) {
        stepMap[stripTags(r[0])] = {
          ieri: r.slice(4, 12).map(toFloat),
          oggi: r.slice(12, 20).map(toFloat),
        };
      }
    }

    const pluvio = parseStazioniArray(pluvioRaw)
      .filter((r) => r.length >= 19)
      .map((r) => {
        const id = stripTags(r[0]);
        const name = stripTags(r[1]);
        const prov = stripTags(r[2]).toUpperCase();
        const zone = stripTags(r[3]).toUpperCase();
        const mm15 = toFloat(r[4]);
        const rate = mm15 !== null ? Number((mm15 * 4).toFixed(1)) : null;
        const meta = stationMeta[id] || {};
        const isPt = prov === "PT" || zone === "B";
        const item = {
          id,
          name,
          cleanName: name.replace(/\s*\((?:GPRS|RADIO|GSM|SAT|UMTS)\)\s*/i, "").trim(),
          province: prov,
          comune: meta.comune || "",
          zone,
          zoneName: zonesMap[zone] || zone,
          lat: meta.lat ?? null,
          lon: meta.lon ?? null,
          altitude: toFloat(r[17]) !== null ? Math.round(toFloat(r[17])) : null,
          mm15m: mm15,
          mm1h: toFloat(r[5]),
          mm3h: toFloat(r[6]),
          mm6h: toFloat(r[7]),
          mm12h: toFloat(r[8]),
          mm24h: toFloat(r[9]),
          mm36h: toFloat(r[10]),
          rainRateMmH: rate,
          rainRate1h: toFloat(r[5]),
          intensity: rainIntensity(rate),
          tr: { "1h": stripTags(r[12]), "3h": stripTags(r[13]), "6h": stripTags(r[14]), "12h": stripTags(r[15]), "24h": stripTags(r[16]) },
          updatedAt: stripTags(r[11]),
          hasGraph: stripTags(r[18]) === "1",
          isPistoiaArea: isPt,
        };
        if (isPt && stepMap[id]) item.steps3h = stepMap[id];
        return item;
      })
      .sort((a, b) => (b.mm24h ?? -1) - (a.mm24h ?? -1));

    // Fetch 48h series in parallel for Pistoia hydro + top 12 PT rain gauges to keep serverless fast
    const idroTargets = hydro.filter((s) => s.isPistoiaArea && s.hasGraph).map((s) => s.id);
    const pluvioTargets = pluvio.filter((s) => s.province === "PT" && s.hasGraph).slice(0, 12).map((s) => s.id);
    const series = { idro: {}, pluvio: {} };
    await Promise.all([
      ...idroTargets.map(async (id) => {
        try {
          const pts = parseDetailSeries(await fetchText(`${BASE}/monitoraggio/dettaglio.php?id=${id}&type=idro`, 9000), false);
          if (pts.length) series.idro[id] = pts;
        } catch { /* ignore */ }
      }),
      ...pluvioTargets.map(async (id) => {
        try {
          const pts = parseDetailSeries(await fetchText(`${BASE}/monitoraggio/dettaglio.php?id=${id}&type=pluvio`, 9000), true);
          if (pts.length) series.pluvio[id] = pts;
        } catch { /* ignore */ }
      }),
    ]);

    const ptHydro = hydro.filter((s) => s.isPistoiaArea);
    const ptPluvio = pluvio.filter((s) => s.province === "PT");
    const ptAlerts = alerts.filter((a) => a.affectsPistoia);
    const maxSev = ptAlerts.reduce((m, a) => Math.max(m, a.severity), 0);
    const sevMap = ["VERDE", "GIALLO", "ARANCIONE", "ROSSO"];
    const maxRain24 = ptPluvio[0] || null;
    const maxRate = [...ptPluvio].sort((a, b) => (b.rainRateMmH ?? -1) - (a.rainRateMmH ?? -1))[0] || null;

    res.status(200).json({
      generatedAt: new Date().toISOString(),
      generatedAtRome: formatRomeNow(),
      sourceUrl: BASE,
      bulletins,
      zones: zonesMap,
      pistoiaZones,
      alerts,
      summary: {
        pistoiaMaxAlert: sevMap[maxSev],
        pistoiaMaxAlertSeverity: maxSev,
        pistoiaAlertCount: ptAlerts.length,
        totalAlertCount: alerts.length,
        hydroPtRed: ptHydro.filter((s) => s.severity === 3).length,
        hydroPtYellow: ptHydro.filter((s) => s.severity === 2).length,
        hydroPtTotal: ptHydro.length,
        hydroAllRed: hydro.filter((s) => s.severity === 3).length,
        hydroAllYellow: hydro.filter((s) => s.severity === 2).length,
        hydroAllTotal: hydro.length,
        pluvioPtTotal: ptPluvio.length,
        pluvioAllTotal: pluvio.length,
        maxRain24hPt: maxRain24 ? { name: maxRain24.cleanName, mm: maxRain24.mm24h, id: maxRain24.id } : null,
        maxRainRatePt: maxRate ? { name: maxRate.cleanName, rate: maxRate.rainRateMmH, mm15m: maxRate.mm15m, id: maxRate.id } : null,
      },
      hydro,
      pluvio,
      series,
    });
  } catch (err) {
    res.status(502).json({ error: String(err) });
  }
}
