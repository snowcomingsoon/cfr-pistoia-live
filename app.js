(() => {
  "use strict";

  const SHARE_URL = "https://snowcomingsoon.github.io/cfr-pistoia-live/";
  const AUTO_REFRESH_SEC = 60;

  // Ordered fastest/freshest first: direct proxy -> GitHub API raw (limited to stay under 60 req/hr) -> raw -> local static
  const DATA_SOURCES = [
    { url: "./api/cfr", headers: {}, tag: "diretta live", skipOnGhPages: true, isGhApi: false },
    {
      url: "https://api.github.com/repos/snowcomingsoon/cfr-pistoia-live/contents/live-cfr.json?ref=data",
      headers: { Accept: "application/vnd.github.raw+json" },
      tag: "sync CFR live",
      skipOnGhPages: false,
      isGhApi: true,
    },
    {
      url: "https://raw.githubusercontent.com/snowcomingsoon/cfr-pistoia-live/data/live-cfr.json",
      headers: {},
      tag: "sync CFR",
      skipOnGhPages: false,
      isGhApi: false,
    },
    { url: "./data/live-cfr.json", headers: {}, tag: "snapshot", skipOnGhPages: false, isGhApi: false },
  ];

  const COMUNI_PRESETS = [
    { name: "Pistoia", lat: 43.9333, lon: 10.9167 },
    { name: "Quarrata", lat: 43.8481, lon: 10.9806 },
    { name: "Agliana", lat: 43.9022, lon: 11.0006 },
    { name: "Montale", lat: 43.9378, lon: 11.0169 },
    { name: "Serravalle Pistoiese", lat: 43.9061, lon: 10.8322 },
    { name: "Montecatini Terme", lat: 43.8832, lon: 10.7717 },
    { name: "Monsummano Terme", lat: 43.8675, lon: 10.8136 },
    { name: "Pescia", lat: 43.9014, lon: 10.6901 },
    { name: "Pieve a Nievole", lat: 43.8789, lon: 10.7931 },
    { name: "Ponte Buggianese", lat: 43.8414, lon: 10.7478 },
    { name: "Lamporecchio", lat: 43.8225, lon: 10.8939 },
    { name: "Larciano", lat: 43.8264, lon: 10.8122 },
    { name: "Buggiano", lat: 43.8758, lon: 10.7336 },
    { name: "Massa e Cozzile", lat: 43.9119, lon: 10.7478 },
    { name: "Uzzano", lat: 43.8936, lon: 10.7069 },
    { name: "Chiesina Uzzanese", lat: 43.8386, lon: 10.7156 },
    { name: "Marliana", lat: 43.9378, lon: 10.7711 },
    { name: "San Marcello Piteglio", lat: 44.0544, lon: 10.7889 },
    { name: "Abetone Cutigliano", lat: 44.1458, lon: 10.6653 },
    { name: "Sambuca Pistoiese", lat: 44.1047, lon: 11.0003 },
    { name: "Prato (Zona B)", lat: 43.8777, lon: 11.1022 },
    { name: "Poggio a Caiano (Zona B)", lat: 43.8167, lon: 11.0500 },
  ];

  const state = {
    data: null,
    prevLevels: {},
    changedIds: new Set(),
    activeSourceTag: "",
    pollCount: 0,
    countdownSec: AUTO_REFRESH_SEC,
    soundEnabled: false,
    alertScope: "pt",
    hydroScope: "pt",
    hydroFilter: "all",
    hydroQuery: "",
    pluvioScope: "pt",
    pluvioMetric: "mm24h",
    pluvioQuery: "",
    activeTab: "hydro",
    mapLayer: "both",
    expandedHydroId: null,
    expandedPluvioId: null,
    featuredHydroId: null,
    featuredPluvioId: null,
    userLocation: null,
    map: null,
    mapMarkersLayer: null,
    userMarker: null,
    // Live RainViewer Radar state
    radarEnabled: true,
    radarPlaying: false,
    radarTimer: null,
    radarHost: "",
    radarFrames: [],
    radarFrameIdx: 0,
    radarLayer: null,
  };

  const $ = (id) => document.getElementById(id);

  function esc(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function fmt(num, digits = 2) {
    if (num === null || num === undefined || Number.isNaN(Number(num))) return "—";
    return Number(num).toFixed(digits).replace(".", ",");
  }

  function fmtCm(meters) {
    if (meters === null || meters === undefined || Number.isNaN(Number(meters))) return null;
    const cm = Math.round(Number(meters) * 100);
    return `${cm >= 0 ? "+" : ""}${cm} cm`;
  }

  function haversineKm(lat1, lon1, lat2, lon2) {
    const R = 6371;
    const toRad = (d) => (d * Math.PI) / 180;
    const dLat = toRad(lat2 - lat1);
    const dLon = toRad(lon2 - lon1);
    const a =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(a));
  }

  function showToast(msg) {
    const t = $("toast");
    t.textContent = msg;
    t.classList.remove("hidden");
    clearTimeout(showToast._timer);
    showToast._timer = setTimeout(() => t.classList.add("hidden"), 2800);
  }

  function badgeClass(level) {
    const l = String(level || "").toUpperCase();
    if (l === "ROSSO") return "badge-rosso";
    if (l === "ARANCIONE") return "badge-arancione";
    if (l === "GIALLO") return "badge-giallo";
    if (l === "BLU") return "badge-blu";
    return "badge-verde";
  }

  function marginBadge(station) {
    if (station.level === null) return "";
    if (station.s2 !== null && station.level >= station.s2) {
      const diffCm = Math.round((station.level - station.s2) * 100);
      return `<span class="margin-tag margin-over-s2 mono">+${diffCm} cm oltre S2</span>`;
    }
    if (station.s1 !== null && station.level >= station.s1) {
      const toS2 = station.s2 !== null ? Math.round((station.s2 - station.level) * 100) : null;
      return `<span class="margin-tag margin-over-s1 mono">${toS2 !== null ? `-${toS2} cm da S2` : "Sopra S1"}</span>`;
    }
    if (station.s1 !== null) {
      const toS1 = Math.round((station.s1 - station.level) * 100);
      return `<span class="margin-tag margin-ok mono">-${toS1} cm da S1</span>`;
    }
    return "";
  }

  // Gentle Web Audio alert chime when a river rises or crosses threshold
  function playAlertChime(urgent = false) {
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      const ctx = new Ctx();
      const notes = urgent ? [660, 880, 660] : [523.25, 659.25];
      notes.forEach((freq, i) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sine";
        osc.frequency.value = freq;
        const t0 = ctx.currentTime + i * 0.16;
        gain.gain.setValueAtTime(0.001, t0);
        gain.gain.exponentialRampToValueAtTime(0.14, t0 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.14);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(t0);
        osc.stop(t0 + 0.15);
      });
    } catch {
      // audio blocked by browser policy
    }
  }

  function freshnessLabel(isoStr) {
    if (!isoStr) return "";
    const diffMin = Math.max(0, Math.round((Date.now() - new Date(isoStr).getTime()) / 60000));
    if (diffMin < 1) return "appena sincronizzato";
    if (diffMin === 1) return "1 min fa";
    if (diffMin < 60) return `${diffMin} min fa`;
    const h = Math.floor(diffMin / 60);
    return `${h}h ${diffMin % 60}m fa`;
  }

  async function fetchJsonWithTimeout(source, timeoutMs = 10000) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const sep = source.url.includes("?") ? "&" : "?";
      const finalUrl = source.url.includes("api.github.com") ? source.url : `${source.url}${sep}t=${Date.now()}`;
      const res = await fetch(finalUrl, {
        cache: "no-store",
        headers: source.headers,
        signal: ctrl.signal,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } finally {
      clearTimeout(timer);
    }
  }

  async function loadData(manual = false) {
    const icon = $("refreshIcon");
    if (manual) icon.classList.add("spin");
    const notice = $("statusNotice");
    let loaded = null;
    let sourceTag = "";
    const isGhPages = location.hostname.endsWith("github.io");
    const isInitial = !state.data;
    if (!isInitial && !manual) state.pollCount += 1;
    const allowGhApi = isInitial || manual || (state.pollCount % 3 === 0);

    for (const src of DATA_SOURCES) {
      if (src.skipOnGhPages && isGhPages) continue;
      if (src.isGhApi && !allowGhApi) continue;
      try {
        const candidate = await fetchJsonWithTimeout(src, 9000);
        if (candidate && Array.isArray(candidate.hydro) && candidate.hydro.length > 0) {
          loaded = candidate;
          sourceTag = src.tag;
          break;
        }
      } catch {
        // fallback to next source
      }
    }

    if (manual) setTimeout(() => icon.classList.remove("spin"), 350);
    state.countdownSec = AUTO_REFRESH_SEC;

    if (!loaded) {
      $("liveDot").classList.add("stale");
      notice.textContent = "Connessione CFR temporaneamente lenta. Nuovo tentativo automatico tra 60 secondi.";
      notice.classList.remove("hidden");
      return;
    }

    // Detect live level increases in Pistoia area between refreshes
    const changed = new Set();
    let anyCriticalRise = false;
    let anyCrossed = false;
    if (state.data) {
      for (const h of loaded.hydro || []) {
        if (!h.isPistoiaArea || h.level === null) continue;
        const prev = state.prevLevels[h.id];
        if (prev && prev.level !== null && h.level !== prev.level) {
          changed.add(h.id);
          if (h.level > prev.level && h.severity >= 2) anyCriticalRise = true;
          if (h.severity > prev.severity) anyCrossed = true;
        }
      }
    }
    const nextPrev = {};
    for (const h of loaded.hydro || []) {
      nextPrev[h.id] = { level: h.level, severity: h.severity };
    }
    state.prevLevels = nextPrev;
    state.changedIds = changed;

    state.data = loaded;
    state.activeSourceTag = sourceTag;

    if (state.soundEnabled && (anyCrossed || anyCriticalRise)) {
      playAlertChime(anyCrossed);
      showToast(anyCrossed ? "Attenzione: superata una soglia idrometrica!" : "Aggiornamento: fiume in salita a Pistoia");
    }

    updateLiveHeaderClock();
    if (state.userLocation) recalculateUserZone();
    renderAll();

    if (manual) showToast(`Aggiornato (${sourceTag})`);
  }

  function updateLiveHeaderClock() {
    if (!state.data) return;
    const stamp = state.data.generatedAtRome || "";
    const timePart = stamp.split(" ")[1] || stamp;
    const diffMin = state.data.generatedAt
      ? Math.max(0, (Date.now() - new Date(state.data.generatedAt).getTime()) / 60000)
      : 0;
    const age = freshnessLabel(state.data.generatedAt);
    const isStale = diffMin > 15;
    const notice = $("statusNotice");

    $("syncText").textContent = isStale ? `Dati fermi ${timePart} · ${age}` : `LIVE ${timePart} · ${age}`;
    $("heroFreshness").textContent = `Sync CFR: ${stamp} (${age})`;
    $("heroCountdown").textContent = `Check live tra ${String(state.countdownSec).padStart(2, "0")}s`;

    const maxSev = state.data.summary?.pistoiaMaxAlertSeverity ?? 0;
    const hasRed = (state.data.summary?.hydroPtRed ?? 0) > 0;
    const dot = $("liveDot");
    dot.classList.toggle("stale", isStale);
    dot.classList.toggle("alert-live", !isStale && (hasRed || maxSev >= 2));

    if (isStale) {
      notice.textContent = `Dati CFR non aggiornati da ${Math.round(diffMin)} minuti — verifica in corso.`;
      notice.classList.remove("hidden");
    } else {
      notice.classList.add("hidden");
    }
  }

  function renderAll() {
    if (!state.data) return;
    renderHero();
    renderGeoResult();
    renderFeaturedCharts();
    renderKpis();
    renderAlerts();
    renderHydro();
    renderPluvio();
    if (state.activeTab === "map") {
      renderMapMarkers();
    }
  }

  function renderHero() {
    const s = state.data.summary || {};
    const maxLevel = (s.pistoiaMaxAlert || "VERDE").toUpperCase();
    const hero = $("alertHero");
    hero.className = `alert-hero hero-${maxLevel.toLowerCase()}`;
    $("brandMark").className = `brand-mark level-${maxLevel.toLowerCase()}`;

    const ptAlerts = (state.data.alerts || []).filter((a) => a.affectsPistoia);
    const topAlert = ptAlerts[0];
    if (maxLevel === "VERDE") {
      $("heroHeadline").textContent = "CODICE VERDE — Nessuna allerta in corso a Pistoia";
      $("heroSub").textContent = "Situazione idrologica regolare monitorata in continuo dal CFR Toscana.";
    } else {
      $("heroHeadline").textContent = `ALLERTA ${maxLevel} IN CORSO — PISTOIA`;
      const desc = topAlert
        ? `${topAlert.risk} (${(topAlert.pistoiaZonesAffected || []).join(", ")}) · ${topAlert.validity}`
        : `${s.pistoiaAlertCount} allerte attive sulle zone della provincia di Pistoia`;
      $("heroSub").textContent = desc;
    }

    // Critical rivers pill strip
    const critRivers = (state.data.hydro || [])
      .filter((h) => h.isPistoiaArea && h.severity >= 2)
      .slice(0, 6);
    const strip = $("heroCriticalStrip");
    if (!critRivers.length) {
      strip.innerHTML = `<span class="badge badge-verde">Tutti i 16 idrometri di Pistoia e bacino Ombrone sotto soglia</span>`;
    } else {
      strip.innerHTML = critRivers.map((h) => {
        const isRed = h.severity === 3;
        const isRising = h.trend === "↑" || (h.dh1 !== null && h.dh1 > 0);
        const diff = isRed && h.s2 !== null
          ? `+${Math.round((h.level - h.s2) * 100)} cm S2`
          : (h.s1 !== null ? `+${Math.round((h.level - h.s1) * 100)} cm S1` : "");
        return `
          <button type="button" class="crit-pill${isRed ? "" : " yellow"}${isRising ? " rising" : ""}" data-hero-jump="${esc(h.id)}">
            <span>${esc(h.river)} ${esc(h.cleanName)}</span>
            <span class="mono">${fmt(h.level)} m ${esc(h.trend || "")}</span>
            ${diff ? `<span class="crit-pill-tag mono">${diff}</span>` : ""}
          </button>`;
      }).join("");
      strip.querySelectorAll("[data-hero-jump]").forEach((b) => {
        b.addEventListener("click", () => {
          state.featuredHydroId = b.dataset.heroJump;
          renderFeaturedCharts();
          $("liveChartsGrid").scrollIntoView({ behavior: "smooth", block: "center" });
        });
      });
    }
  }

  function renderFeaturedCharts() {
    const grid = $("liveChartsGrid");
    if (!grid || !state.data) return;

    const hydroSeries = state.data.series?.idro || {};
    const pluvioSeries = state.data.series?.pluvio || {};

    const hydroCandidates = (state.data.hydro || [])
      .filter((s) => s.isPistoiaArea && (hydroSeries[s.id]?.length || 0) > 2)
      .slice(0, 6);
    const pluvioCandidates = (state.data.pluvio || [])
      .filter((s) => s.province === "PT" && (pluvioSeries[s.id]?.length || 0) > 2)
      .slice(0, 5);

    if (!state.featuredHydroId || !hydroCandidates.some((s) => s.id === state.featuredHydroId)) {
      state.featuredHydroId = hydroCandidates[0]?.id || null;
    }
    if (!state.featuredPluvioId || !pluvioCandidates.some((s) => s.id === state.featuredPluvioId)) {
      state.featuredPluvioId = pluvioCandidates[0]?.id || null;
    }

    const activeHydro = hydroCandidates.find((s) => s.id === state.featuredHydroId);
    const activePluvio = pluvioCandidates.find((s) => s.id === state.featuredPluvioId);

    grid.innerHTML =
      (activeHydro ? buildFeaturedHydroCard(activeHydro, hydroCandidates, hydroSeries[activeHydro.id]) : "") +
      (activePluvio ? buildFeaturedPluvioCard(activePluvio, pluvioCandidates, pluvioSeries[activePluvio.id]) : "");

    grid.querySelectorAll("[data-feat-hydro]").forEach((b) => {
      b.addEventListener("click", () => {
        state.featuredHydroId = b.dataset.featHydro;
        renderFeaturedCharts();
      });
    });
    grid.querySelectorAll("[data-feat-pluvio]").forEach((b) => {
      b.addEventListener("click", () => {
        state.featuredPluvioId = b.dataset.featPluvio;
        renderFeaturedCharts();
      });
    });

    if (activeHydro) bindFeaturedHydroTooltip(activeHydro, hydroSeries[activeHydro.id]);
    if (activePluvio) bindFeaturedPluvioTooltip(activePluvio, pluvioSeries[activePluvio.id]);
  }

  function buildFeaturedHydroCard(station, candidates, pts) {
    const W = 540, H = 215, pad = { l: 42, r: 16, t: 18, b: 28 };
    const vals = pts.map((p) => p.v);
    let maxV = Math.max(...vals, station.s1 ?? 0, station.s2 ?? 0, 0.5) * 1.12;
    let minV = Math.min(...vals, 0);
    if (maxV - minV < 0.25) maxV = minV + 0.5;
    const xOf = (i) => pad.l + (i / Math.max(1, pts.length - 1)) * (W - pad.l - pad.r);
    const yOf = (v) => pad.t + (1 - (v - minV) / (maxV - minV)) * (H - pad.t - pad.b);

    // Shaded Official Danger Zones directly behind curve!
    let dangerBands = "";
    if (station.s1 !== null && station.s2 !== null) {
      const yS1 = yOf(station.s1);
      const yS2 = yOf(station.s2);
      dangerBands += `<rect x="${pad.l}" y="${pad.t}" width="${W - pad.l - pad.r}" height="${Math.max(0, yS2 - pad.t).toFixed(1)}" fill="rgba(200,30,30,0.11)"/>`;
      dangerBands += `<rect x="${pad.l}" y="${yS2.toFixed(1)}" width="${W - pad.l - pad.r}" height="${Math.max(0, yS1 - yS2).toFixed(1)}" fill="rgba(217,155,0,0.12)"/>`;
    }

    const lineD = pts.map((p, i) => `${i === 0 ? "M" : "L"}${xOf(i).toFixed(1)},${yOf(p.v).toFixed(1)}`).join(" ");
    const areaD = `${lineD} L${xOf(pts.length - 1).toFixed(1)},${(H - pad.b).toFixed(1)} L${xOf(0).toFixed(1)},${(H - pad.b).toFixed(1)} Z`;
    const peakIdx = pts.reduce((bi, p, i) => (p.v > pts[bi].v ? i : bi), 0);
    const lastIdx = pts.length - 1;

    const gridLines = [0, 0.25, 0.5, 0.75, 1].map((f) => {
      const val = minV + f * (maxV - minV);
      const y = yOf(val);
      return `<line x1="${pad.l}" y1="${y.toFixed(1)}" x2="${W - pad.r}" y2="${y.toFixed(1)}" stroke="#E3D9C5" stroke-width="1"/>
              <text x="${pad.l - 6}" y="${(y + 4).toFixed(1)}" text-anchor="end" fill="#655B4F" font-size="10.5" font-family="JetBrains Mono, monospace">${val.toFixed(1)}</text>`;
    }).join("");

    const s1Line = station.s1 !== null
      ? `<line x1="${pad.l}" y1="${yOf(station.s1).toFixed(1)}" x2="${W - pad.r}" y2="${yOf(station.s1).toFixed(1)}" stroke="#B87E00" stroke-width="1.6" stroke-dasharray="5 4"/>
         <text x="${pad.l + 5}" y="${Math.max(13, yOf(station.s1) - 4).toFixed(1)}" fill="#7A5200" font-size="10.5" font-weight="800">SOGLIA 1 · ${fmt(station.s1)} m</text>`
      : "";
    const s2Line = station.s2 !== null
      ? `<line x1="${pad.l}" y1="${yOf(station.s2).toFixed(1)}" x2="${W - pad.r}" y2="${yOf(station.s2).toFixed(1)}" stroke="#C81E1E" stroke-width="1.8" stroke-dasharray="5 4"/>
         <text x="${pad.l + 5}" y="${Math.max(13, yOf(station.s2) - 4).toFixed(1)}" fill="#991616" font-size="10.5" font-weight="800">SOGLIA 2 · ${fmt(station.s2)} m</text>`
      : "";

    const xLabels = [0, Math.floor(pts.length / 2), lastIdx].map((i) =>
      `<text x="${xOf(i).toFixed(1)}" y="${H - 7}" text-anchor="${i === 0 ? "start" : (i === lastIdx ? "end" : "middle")}" fill="#655B4F" font-size="10.5" font-family="JetBrains Mono, monospace">${esc(pts[i].t)}</text>`
    ).join("");

    const strokeCol = station.severity === 3 ? "#C81E1E" : (station.severity === 2 ? "#C28400" : "#2B6273");
    const fillCol = station.severity === 3 ? "rgba(200,30,30,0.16)" : (station.severity === 2 ? "rgba(217,155,0,0.16)" : "rgba(43,98,115,0.14)");
    const cardTone = station.severity === 3 ? " card-red" : (station.severity === 2 ? " card-yellow" : "");
    const rateCm = fmtCm(station.dh1);
    const rateTxt = rateCm ? `${rateCm}/ora` : "stabile";
    const pills = candidates.map((c) => `
      <button type="button" class="chart-pill sev-${c.severity}${c.id === station.id ? " active" : ""}" data-feat-hydro="${esc(c.id)}">
        ${esc(c.river)} · ${esc(c.cleanName)} ${c.trend ? esc(c.trend) : ""}
      </button>`).join("");

    return `
      <article class="paper-chart-card${cardTone}">
        <div class="featured-chart-head">
          <div>
            <div class="featured-chart-title">${esc(station.river)} — ${esc(station.cleanName)}</div>
            <div class="featured-chart-sub">
              ${marginBadge(station)}
              <span class="mono" style="margin-left:6px">Δ1h: <strong>${esc(rateTxt)}</strong></span>
              ${station.discharge !== null ? ` · <span class="mono">${fmt(station.discharge, 1)} m³/s</span>` : ""}
            </div>
          </div>
          <div class="featured-chart-value">
            <strong class="mono">${fmt(station.level)} m ${esc(station.trend || "")}</strong>
            <span class="badge ${badgeClass(station.status)}">${esc(station.status)}</span>
          </div>
        </div>
        <div class="chart-pills">${pills}</div>
        <div class="chart-svg-wrap">
          <svg viewBox="0 0 ${W} ${H}" class="featured-svg" id="feat-hydro-svg" role="img" aria-label="Grafico livello 48 ore ${esc(station.river)} ${esc(station.cleanName)}">
            ${dangerBands}
            ${gridLines}
            <path d="${areaD}" fill="${fillCol}"/>
            <path d="${lineD}" fill="none" stroke="${strokeCol}" stroke-width="2.6" stroke-linejoin="round"/>
            ${s1Line}
            ${s2Line}
            <circle cx="${xOf(peakIdx).toFixed(1)}" cy="${yOf(pts[peakIdx].v).toFixed(1)}" r="3.4" fill="${strokeCol}" stroke="#FCF9F2" stroke-width="1.5"/>
            <circle cx="${xOf(lastIdx).toFixed(1)}" cy="${yOf(pts[lastIdx].v).toFixed(1)}" r="5" fill="${strokeCol}" class="svg-live-ring"/>
            <circle cx="${xOf(lastIdx).toFixed(1)}" cy="${yOf(pts[lastIdx].v).toFixed(1)}" r="4.2" fill="${strokeCol}" stroke="#FCF9F2" stroke-width="1.8"/>
            <line id="feat-hydro-cursor" x1="-10" y1="${pad.t}" x2="-10" y2="${H - pad.b}" stroke="#241F1A" stroke-width="1" stroke-dasharray="2 2" opacity="0"/>
            <circle id="feat-hydro-dot" cx="-10" cy="-10" r="4.8" fill="${strokeCol}" stroke="#FCF9F2" stroke-width="2" opacity="0"/>
            ${xLabels}
          </svg>
        </div>
        <div class="chart-footer-metrics mono">
          <span>Picco 48h: <strong>${fmt(pts[peakIdx].v)} m</strong> (${esc(pts[peakIdx].t)})</span>
          <span id="feat-hydro-readout">Sensore: ${esc(station.updatedAt)}</span>
        </div>
      </article>`;
  }

  function bindFeaturedHydroTooltip(station, pts) {
    const svg = $("feat-hydro-svg");
    if (!svg || !pts.length) return;
    const W = 540, H = 215, pad = { l: 42, r: 16, t: 18, b: 28 };
    const vals = pts.map((p) => p.v);
    let maxV = Math.max(...vals, station.s1 ?? 0, station.s2 ?? 0, 0.5) * 1.12;
    let minV = Math.min(...vals, 0);
    if (maxV - minV < 0.25) maxV = minV + 0.5;
    const update = (clientX) => {
      const rect = svg.getBoundingClientRect();
      const relX = ((clientX - rect.left) / rect.width) * W;
      const frac = Math.max(0, Math.min(1, (relX - pad.l) / (W - pad.l - pad.r)));
      const idx = Math.round(frac * (pts.length - 1));
      const p = pts[idx];
      const cx = pad.l + (idx / Math.max(1, pts.length - 1)) * (W - pad.l - pad.r);
      const cy = pad.t + (1 - (p.v - minV) / (maxV - minV)) * (H - pad.t - pad.b);
      $("feat-hydro-cursor").setAttribute("x1", cx.toFixed(1));
      $("feat-hydro-cursor").setAttribute("x2", cx.toFixed(1));
      $("feat-hydro-cursor").setAttribute("opacity", "0.6");
      $("feat-hydro-dot").setAttribute("cx", cx.toFixed(1));
      $("feat-hydro-dot").setAttribute("cy", cy.toFixed(1));
      $("feat-hydro-dot").setAttribute("opacity", "1");
      $("feat-hydro-readout").textContent = `${p.t} → ${fmt(p.v)} m`;
    };
    svg.addEventListener("mousemove", (e) => update(e.clientX));
    svg.addEventListener("touchmove", (e) => { if (e.touches[0]) update(e.touches[0].clientX); }, { passive: true });
  }

  function buildFeaturedPluvioCard(station, candidates, pts) {
    const W = 540, H = 215, pad = { l: 42, r: 40, t: 18, b: 28 };
    const maxCum = Math.max(...pts.map((p) => p.cum), 10) * 1.1;
    const maxInc = Math.max(...pts.map((p) => p.inc), 1) * 1.25;
    const xOf = (i) => pad.l + (i / Math.max(1, pts.length - 1)) * (W - pad.l - pad.r);
    const yCum = (v) => pad.t + (1 - v / maxCum) * (H - pad.t - pad.b);
    const yInc = (v) => pad.t + (1 - v / maxInc) * (H - pad.t - pad.b);
    const barW = Math.max(1.8, (W - pad.l - pad.r) / pts.length - 0.5);
    const lastIdx = pts.length - 1;

    const bars = pts.map((p, i) => {
      if (p.inc <= 0) return "";
      const y = yInc(p.inc);
      return `<rect x="${(xOf(i) - barW / 2).toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(1, H - pad.b - y).toFixed(1)}" fill="rgba(43,98,115,0.4)"/>`;
    }).join("");
    const lineD = pts.map((p, i) => `${i === 0 ? "M" : "L"}${xOf(i).toFixed(1)},${yCum(p.cum).toFixed(1)}`).join(" ");
    const grid = [0, 0.25, 0.5, 0.75, 1].map((f) => {
      const val = f * maxCum;
      const y = yCum(val);
      return `<line x1="${pad.l}" y1="${y.toFixed(1)}" x2="${W - pad.r}" y2="${y.toFixed(1)}" stroke="#E3D9C5" stroke-width="1"/>
              <text x="${pad.l - 6}" y="${(y + 4).toFixed(1)}" text-anchor="end" fill="#655B4F" font-size="10.5" font-family="JetBrains Mono, monospace">${val.toFixed(0)}</text>`;
    }).join("");
    const xLabels = [0, Math.floor(pts.length / 2), lastIdx].map((i) =>
      `<text x="${xOf(i).toFixed(1)}" y="${H - 7}" text-anchor="${i === 0 ? "start" : (i === lastIdx ? "end" : "middle")}" fill="#655B4F" font-size="10.5" font-family="JetBrains Mono, monospace">${esc(pts[i].t)}</text>`
    ).join("");
    const pills = candidates.map((c) => `
      <button type="button" class="chart-pill${c.id === station.id ? " active" : ""}" data-feat-pluvio="${esc(c.id)}">
        ${esc(c.cleanName)} (${fmt(c.mm24h, 0)})
      </button>`).join("");

    return `
      <article class="paper-chart-card">
        <div class="featured-chart-head">
          <div>
            <div class="featured-chart-title">Pioggia 48h — ${esc(station.cleanName)}</div>
            <div class="featured-chart-sub">
              Zona ${esc(station.zone)} · Intensità: <strong>${esc(station.intensity)}</strong> (<span class="mono">${fmt(station.rainRateMmH, 1)} mm/h</span>)
            </div>
          </div>
          <div class="featured-chart-value">
            <strong class="mono">${fmt(station.mm24h, 1)} mm</strong>
            <span class="featured-chart-sub mono">24h · 36h: ${fmt(station.mm36h, 1)}</span>
          </div>
        </div>
        <div class="chart-pills">${pills}</div>
        <div class="chart-svg-wrap">
          <svg viewBox="0 0 ${W} ${H}" class="featured-svg" id="feat-pluvio-svg" role="img" aria-label="Ietogramma 48 ore ${esc(station.cleanName)}">
            ${grid}
            ${bars}
            <path d="${lineD}" fill="none" stroke="#2B6273" stroke-width="2.5" stroke-linejoin="round"/>
            <circle cx="${xOf(lastIdx).toFixed(1)}" cy="${yCum(pts[lastIdx].cum).toFixed(1)}" r="4.5" fill="#2B6273" class="svg-live-ring"/>
            <circle cx="${xOf(lastIdx).toFixed(1)}" cy="${yCum(pts[lastIdx].cum).toFixed(1)}" r="4" fill="#2B6273" stroke="#FCF9F2" stroke-width="1.8"/>
            <line id="feat-pluvio-cursor" x1="-10" y1="${pad.t}" x2="-10" y2="${H - pad.b}" stroke="#241F1A" stroke-width="1" stroke-dasharray="2 2" opacity="0"/>
            <circle id="feat-pluvio-dot" cx="-10" cy="-10" r="4.5" fill="#2B6273" stroke="#FCF9F2" stroke-width="2" opacity="0"/>
            ${xLabels}
            <text x="${W - pad.r + 5}" y="${pad.t + 8}" fill="#655B4F" font-size="10" font-family="JetBrains Mono, monospace">mm</text>
          </svg>
        </div>
        <div class="chart-footer-metrics mono">
          <span>Totale 48h: <strong>${fmt(pts[lastIdx].cum, 1)} mm</strong> · 1h: ${fmt(station.mm1h, 1)} mm</span>
          <span id="feat-pluvio-readout">Sensore: ${esc(station.updatedAt)}</span>
        </div>
      </article>`;
  }

  function bindFeaturedPluvioTooltip(station, pts) {
    const svg = $("feat-pluvio-svg");
    if (!svg || !pts.length) return;
    const W = 540, H = 215, pad = { l: 42, r: 40, t: 18, b: 28 };
    const maxCum = Math.max(...pts.map((p) => p.cum), 10) * 1.1;
    const update = (clientX) => {
      const rect = svg.getBoundingClientRect();
      const relX = ((clientX - rect.left) / rect.width) * W;
      const frac = Math.max(0, Math.min(1, (relX - pad.l) / (W - pad.l - pad.r)));
      const idx = Math.round(frac * (pts.length - 1));
      const p = pts[idx];
      const cx = pad.l + (idx / Math.max(1, pts.length - 1)) * (W - pad.l - pad.r);
      const cy = pad.t + (1 - p.cum / maxCum) * (H - pad.t - pad.b);
      $("feat-pluvio-cursor").setAttribute("x1", cx.toFixed(1));
      $("feat-pluvio-cursor").setAttribute("x2", cx.toFixed(1));
      $("feat-pluvio-cursor").setAttribute("opacity", "0.6");
      $("feat-pluvio-dot").setAttribute("cx", cx.toFixed(1));
      $("feat-pluvio-dot").setAttribute("cy", cy.toFixed(1));
      $("feat-pluvio-dot").setAttribute("opacity", "1");
      $("feat-pluvio-readout").textContent = `${p.t} → ${fmt(p.cum, 1)} mm (+${fmt(p.inc, 1)}/15')`;
    };
    svg.addEventListener("mousemove", (e) => update(e.clientX));
    svg.addEventListener("touchmove", (e) => { if (e.touches[0]) update(e.touches[0].clientX); }, { passive: true });
  }

  function buildSparklineSvg(station) {
    const pts = state.data.series?.idro?.[station.id];
    if (!pts || pts.length < 4) return "";
    const W = 90, H = 24;
    const vals = pts.map((p) => p.v);
    let maxV = Math.max(...vals, station.s1 ?? 0, station.s2 ?? 0, 0.3) * 1.05;
    let minV = Math.min(...vals, 0);
    if (maxV - minV < 0.15) maxV = minV + 0.3;
    const step = Math.max(1, Math.floor(pts.length / 26));
    const samp = pts.filter((_, i) => i % step === 0 || i === pts.length - 1);
    const xOf = (i) => (i / Math.max(1, samp.length - 1)) * W;
    const yOf = (v) => 2 + (1 - (v - minV) / (maxV - minV)) * (H - 4);
    const d = samp.map((p, i) => `${i === 0 ? "M" : "L"}${xOf(i).toFixed(1)},${yOf(p.v).toFixed(1)}`).join(" ");
    const col = station.severity === 3 ? "#C81E1E" : (station.severity === 2 ? "#C28400" : "#2B6273");
    const s2y = station.s2 !== null ? `<line x1="0" y1="${yOf(station.s2).toFixed(1)}" x2="${W}" y2="${yOf(station.s2).toFixed(1)}" stroke="#C81E1E" stroke-width="0.9" stroke-dasharray="2 2" opacity="0.7"/>` : "";
    return `<div class="spark-box" title="Andamento 48h"><svg viewBox="0 0 ${W} ${H}" width="90" height="24" aria-hidden="true">${s2y}<path d="${d}" fill="none" stroke="${col}" stroke-width="1.8" stroke-linejoin="round"/></svg></div>`;
  }

  function renderKpis() {
    const s = state.data.summary || {};
    const maxLevel = s.pistoiaMaxAlert || "VERDE";
    $("kpiAlertCell").className = `kpi-cell kpi-level-${maxLevel.toLowerCase()}`;
    $("kpiAlert").textContent = maxLevel;
    $("kpiAlertSub").textContent = s.pistoiaAlertCount
      ? `${s.pistoiaAlertCount} ${s.pistoiaAlertCount === 1 ? "allerta attiva" : "allerte attive"}`
      : "Nessuna criticità";

    $("kpiRedCell").className = `kpi-cell${(s.hydroPtRed ?? 0) > 0 ? " kpi-level-rosso" : ""}`;
    $("kpiRed").textContent = `${s.hydroPtRed ?? 0}`;
    $("kpiRedSub").textContent = `Su ${s.hydroPtTotal ?? 0} idrometri PT/B`;

    $("kpiYellowCell").className = `kpi-cell${(s.hydroPtYellow ?? 0) > 0 ? " kpi-level-giallo" : ""}`;
    $("kpiYellow").textContent = `${s.hydroPtYellow ?? 0}`;

    if (s.maxRain24hPt) {
      $("kpiRain").textContent = `${fmt(s.maxRain24hPt.mm, 1)} mm`;
      $("kpiRainSub").textContent = s.maxRain24hPt.name;
    }
    if (s.maxRainRatePt) {
      $("kpiRate").textContent = `${fmt(s.maxRainRatePt.rate, 1)} mm/h`;
      $("kpiRateSub").textContent = `${s.maxRainRatePt.name} (${fmt(s.maxRainRatePt.mm15m, 1)} mm/15')`;
    }
  }

  function renderAlerts() {
    const d = state.data;
    const bul = d.bulletins || {};
    const parts = [];
    if (bul.dataBollettino) parts.push(`Bollettino di ${bul.dataBollettino}`);
    if (bul.criticita) parts.push(bul.criticita);
    $("bulletinMeta").textContent = parts.length
      ? parts.join(" · ")
      : "Bollettini ufficiali Centro Funzionale Regione Toscana";

    const list = state.alertScope === "pt"
      ? (d.alerts || []).filter((a) => a.affectsPistoia)
      : (d.alerts || []);

    const el = $("alertsList");
    if (!list.length) {
      el.innerHTML = `<div class="alert-card sev-0"><div class="alert-top"><div class="alert-risk">Nessuna allerta attiva</div><span class="badge badge-verde">VERDE</span></div><div class="alert-time">Non risultano avvisi meteo-idrologici in corso per l'area selezionata.</div></div>`;
      return;
    }

    const ptSet = new Set(d.pistoiaZones || []);
    el.innerHTML = list.map((a) => {
      const zChips = (a.zones || []).map((z) => {
        const zName = d.zones?.[z] || z;
        return `<span class="z-chip${ptSet.has(z) ? " pt" : ""}" title="${esc(zName)}">${esc(z)} · ${esc(zName)}</span>`;
      }).join("");
      return `
        <article class="alert-card sev-${a.severity}">
          <div class="alert-top">
            <div class="alert-risk">${esc(a.risk)}</div>
            <span class="badge ${badgeClass(a.level)}">${esc(a.level)}</span>
          </div>
          <div class="alert-time">${esc(a.validity)}</div>
          <div class="alert-zones">${zChips}</div>
        </article>`;
    }).join("");
  }

  function renderHydro() {
    const el = $("hydroList");
    const q = state.hydroQuery.trim().toLowerCase();
    const list = (state.data.hydro || []).filter((s) => {
      if (state.hydroScope === "pt" && !s.isPistoiaArea) return false;
      if (state.hydroFilter === "alert" && s.severity < 2) return false;
      if (q) {
        const hay = `${s.river} ${s.cleanName} ${s.comune} ${s.province} ${s.zone}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (!list.length) {
      el.innerHTML = `<div class="empty-state">Nessuna stazione idrometrica trovata con i filtri attuali.</div>`;
      return;
    }

    el.innerHTML = list.map((s) => {
      const hasThresholds = s.s1 !== null && s.s2 !== null && s.s2 > 0;
      const scaleMax = hasThresholds
        ? Math.max(s.s2 * 1.25, (s.level ?? 0) * 1.12, 1)
        : Math.max((s.level ?? 0) * 1.4, 2);
      const fillPct = s.level !== null ? Math.max(0, Math.min(100, (s.level / scaleMax) * 100)) : 0;
      const s1Pct = s.s1 !== null ? Math.min(100, (s.s1 / scaleMax) * 100) : null;
      const s2Pct = s.s2 !== null ? Math.min(100, (s.s2 / scaleMax) * 100) : null;

      const trendCls = s.trend === "↑" ? "trend-up" : (s.trend === "↓" ? "trend-down" : "");
      const statusLabel = s.severity === 3 ? "SOPRA SOGLIA 2" : (s.severity === 2 ? "SOPRA SOGLIA 1" : (s.severity === 1 ? "ATTENZIONE" : "REGOLARE"));
      const isOpen = state.expandedHydroId === s.id;
      const flash = state.changedIds.has(s.id) ? " flash-update" : "";
      const deltaStr = [
        s.dh1 !== null ? `Δ1h ${fmtCm(s.dh1)}` : null,
        s.dh3 !== null ? `Δ3h ${fmtCm(s.dh3)}` : null,
        s.dh6 !== null ? `Δ6h ${fmtCm(s.dh6)}` : null,
      ].filter(Boolean).join(" · ");

      return `
        <div class="station-item${flash}" data-hydro-item="${esc(s.id)}">
          <button type="button" class="station-row" data-toggle-hydro="${esc(s.id)}" aria-expanded="${isOpen}">
            <div class="station-head">
              <div class="station-title-wrap">
                <div class="station-river">
                  <span>${esc(s.river)} — ${esc(s.cleanName)}</span>
                  <span class="badge ${badgeClass(s.status)}">${statusLabel}</span>
                  ${marginBadge(s)}
                </div>
                <div class="station-sub">
                  ${esc(s.comune || s.province)} (${esc(s.province)}) · Zona ${esc(s.zone)}
                  ${s.discharge !== null ? ` · <span class="mono">${fmt(s.discharge, 1)} m³/s</span>` : ""}
                </div>
              </div>
              <div class="station-reading">
                <div class="reading-main mono">
                  ${fmt(s.level)} <span class="reading-unit">m</span>
                  ${s.trend ? `<span class="reading-trend ${trendCls}">${esc(s.trend)}</span>` : ""}
                </div>
                <div class="station-sub mono">${esc(s.updatedAt)}</div>
              </div>
            </div>
            <div class="gauge-wrap">
              <div class="spark-row">
                <div class="gauge-track" style="flex:1" aria-hidden="true">
                  <div class="gauge-fill sev-${s.severity}" style="width:${fillPct.toFixed(1)}%"></div>
                  ${s1Pct !== null ? `<div class="gauge-tick s1" style="left:${s1Pct.toFixed(1)}%"></div>` : ""}
                  ${s2Pct !== null ? `<div class="gauge-tick s2" style="left:${s2Pct.toFixed(1)}%"></div>` : ""}
                </div>
                ${buildSparklineSvg(s)}
              </div>
              <div class="gauge-meta mono">
                <span>${hasThresholds ? `S1: ${fmt(s.s1)} m · S2: ${fmt(s.s2)} m` : "Soglie non definite"}</span>
                <span>${esc(deltaStr || "—")}</span>
              </div>
            </div>
          </button>
          ${isOpen ? renderHydroChartDrawer(s) : ""}
        </div>`;
    }).join("");

    if (state.expandedHydroId) bindHydroTooltip(state.expandedHydroId);
  }

  function renderHydroChartDrawer(station) {
    const pts = state.data.series?.idro?.[station.id] || [];
    const detailUrl = `https://www.cfr.toscana.it/monitoraggio/dettaglio.php?id=${encodeURIComponent(station.id)}&type=idro`;
    if (!pts.length) {
      return `<div class="chart-drawer"><div class="chart-empty">Serie 48h non precaricata per questa stazione esterna.</div><a class="cfr-detail-link" href="${detailUrl}" target="_blank" rel="noopener noreferrer">Apri grafico ufficiale CFR</a></div>`;
    }

    const W = 640, H = 195, pad = { l: 42, r: 14, t: 16, b: 26 };
    const vals = pts.map((p) => p.v);
    let maxV = Math.max(...vals, station.s1 ?? 0, station.s2 ?? 0, 0.5) * 1.12;
    let minV = Math.min(...vals, 0);
    if (maxV - minV < 0.25) maxV = minV + 0.5;
    const xOf = (i) => pad.l + (i / Math.max(1, pts.length - 1)) * (W - pad.l - pad.r);
    const yOf = (v) => pad.t + (1 - (v - minV) / (maxV - minV)) * (H - pad.t - pad.b);

    let bands = "";
    if (station.s1 !== null && station.s2 !== null) {
      bands += `<rect x="${pad.l}" y="${pad.t}" width="${W - pad.l - pad.r}" height="${Math.max(0, yOf(station.s2) - pad.t).toFixed(1)}" fill="rgba(200,30,30,0.1)"/>`;
      bands += `<rect x="${pad.l}" y="${yOf(station.s2).toFixed(1)}" width="${W - pad.l - pad.r}" height="${Math.max(0, yOf(station.s1) - yOf(station.s2)).toFixed(1)}" fill="rgba(217,155,0,0.11)"/>`;
    }

    const lineD = pts.map((p, i) => `${i === 0 ? "M" : "L"}${xOf(i).toFixed(1)},${yOf(p.v).toFixed(1)}`).join(" ");
    const areaD = `${lineD} L${xOf(pts.length - 1).toFixed(1)},${(H - pad.b).toFixed(1)} L${xOf(0).toFixed(1)},${(H - pad.b).toFixed(1)} Z`;
    const gridLines = [0, 0.5, 1].map((f) => {
      const val = minV + f * (maxV - minV), y = yOf(val);
      return `<line x1="${pad.l}" y1="${y.toFixed(1)}" x2="${W - pad.r}" y2="${y.toFixed(1)}" stroke="#E3D9C5" stroke-width="1"/>
              <text x="${pad.l - 6}" y="${(y + 4).toFixed(1)}" text-anchor="end" fill="#655B4F" font-size="11" font-family="JetBrains Mono, monospace">${val.toFixed(1)}</text>`;
    }).join("");
    const s1Line = station.s1 !== null
      ? `<line x1="${pad.l}" y1="${yOf(station.s1).toFixed(1)}" x2="${W - pad.r}" y2="${yOf(station.s1).toFixed(1)}" stroke="#B87E00" stroke-width="1.5" stroke-dasharray="5 4"/>
         <text x="${W - pad.r - 2}" y="${(yOf(station.s1) - 4).toFixed(1)}" text-anchor="end" fill="#7A5200" font-size="10.5" font-weight="800">S1 ${fmt(station.s1)}</text>` : "";
    const s2Line = station.s2 !== null
      ? `<line x1="${pad.l}" y1="${yOf(station.s2).toFixed(1)}" x2="${W - pad.r}" y2="${yOf(station.s2).toFixed(1)}" stroke="#C81E1E" stroke-width="1.6" stroke-dasharray="5 4"/>
         <text x="${W - pad.r - 2}" y="${(yOf(station.s2) - 4).toFixed(1)}" text-anchor="end" fill="#991616" font-size="10.5" font-weight="800">S2 ${fmt(station.s2)}</text>` : "";
    const peakIdx = pts.reduce((bi, p, i) => (p.v > pts[bi].v ? i : bi), 0);
    const xLabels = [0, Math.floor(pts.length / 2), pts.length - 1].map((i) =>
      `<text x="${xOf(i).toFixed(1)}" y="${H - 6}" text-anchor="${i === 0 ? "start" : (i === pts.length - 1 ? "end" : "middle")}" fill="#655B4F" font-size="10.5" font-family="JetBrains Mono, monospace">${esc(pts[i].t)}</text>`
    ).join("");
    const strokeCol = station.severity === 3 ? "#C81E1E" : (station.severity === 2 ? "#C28400" : "#2B6273");
    const fillCol = station.severity === 3 ? "rgba(200,30,30,0.16)" : (station.severity === 2 ? "rgba(217,155,0,0.16)" : "rgba(43,98,115,0.14)");

    return `
      <div class="chart-drawer">
        <div class="chart-head">
          <span><strong>Andamento 48 ore</strong> · Picco: <span class="mono">${fmt(pts[peakIdx].v)} m</span> (${esc(pts[peakIdx].t)})</span>
          <span class="chart-readout mono" id="readout-${esc(station.id)}">Attuale: ${fmt(pts[pts.length - 1].v)} m</span>
        </div>
        <div class="chart-svg-wrap">
          <svg viewBox="0 0 ${W} ${H}" class="chart-svg" id="svg-hydro-${esc(station.id)}">
            ${bands}${gridLines}
            <path d="${areaD}" fill="${fillCol}"/>
            <path d="${lineD}" fill="none" stroke="${strokeCol}" stroke-width="2.4" stroke-linejoin="round"/>
            ${s1Line}${s2Line}
            <line id="cursor-${esc(station.id)}" x1="-10" y1="${pad.t}" x2="-10" y2="${H - pad.b}" stroke="#241F1A" stroke-width="1" stroke-dasharray="2 2" opacity="0"/>
            <circle id="dot-${esc(station.id)}" cx="-10" cy="-10" r="4.2" fill="${strokeCol}" stroke="#FCF9F2" stroke-width="1.6" opacity="0"/>
            ${xLabels}
          </svg>
        </div>
        <a class="cfr-detail-link" href="${detailUrl}" target="_blank" rel="noopener noreferrer">Apri grafico ufficiale CFR</a>
      </div>`;
  }

  function bindHydroTooltip(sid) {
    const svg = $(`svg-hydro-${sid}`);
    const pts = state.data.series?.idro?.[sid] || [];
    const station = (state.data.hydro || []).find((s) => s.id === sid);
    if (!svg || !pts.length || !station) return;
    const W = 640, H = 195, pad = { l: 42, r: 14, t: 16, b: 26 };
    const vals = pts.map((p) => p.v);
    let maxV = Math.max(...vals, station.s1 ?? 0, station.s2 ?? 0, 0.5) * 1.12;
    let minV = Math.min(...vals, 0);
    if (maxV - minV < 0.25) maxV = minV + 0.5;
    const update = (clientX) => {
      const rect = svg.getBoundingClientRect();
      const relX = ((clientX - rect.left) / rect.width) * W;
      const frac = Math.max(0, Math.min(1, (relX - pad.l) / (W - pad.l - pad.r)));
      const idx = Math.round(frac * (pts.length - 1));
      const p = pts[idx];
      const cx = pad.l + (idx / Math.max(1, pts.length - 1)) * (W - pad.l - pad.r);
      const cy = pad.t + (1 - (p.v - minV) / (maxV - minV)) * (H - pad.t - pad.b);
      const cur = $(`cursor-${sid}`), dot = $(`dot-${sid}`), out = $(`readout-${sid}`);
      if (cur && dot && out) {
        cur.setAttribute("x1", cx.toFixed(1)); cur.setAttribute("x2", cx.toFixed(1)); cur.setAttribute("opacity", "0.6");
        dot.setAttribute("cx", cx.toFixed(1)); dot.setAttribute("cy", cy.toFixed(1)); dot.setAttribute("opacity", "1");
        out.textContent = `${p.t} → ${fmt(p.v)} m`;
      }
    };
    svg.addEventListener("mousemove", (e) => update(e.clientX));
    svg.addEventListener("touchmove", (e) => { if (e.touches[0]) update(e.touches[0].clientX); }, { passive: true });
  }

  function renderPluvio() {
    const el = $("pluvioList");
    const metric = state.pluvioMetric;
    const q = state.pluvioQuery.trim().toLowerCase();
    const list = (state.data.pluvio || []).filter((s) => {
      if (state.pluvioScope === "pt" && s.province !== "PT") return false;
      if (q) {
        const hay = `${s.cleanName} ${s.comune} ${s.province} ${s.zone}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    }).sort((a, b) => Number(b[metric] ?? -1) - Number(a[metric] ?? -1));

    if (!list.length) {
      el.innerHTML = `<div class="empty-state">Nessun pluviometro trovato con i filtri attuali.</div>`;
      return;
    }

    const maxVal = Math.max(...list.map((s) => Number(s[metric] ?? 0)), metric === "rainRateMmH" ? 10 : 20);
    const unit = metric === "rainRateMmH" ? "mm/h" : "mm";

    el.innerHTML = list.map((s) => {
      const val = s[metric];
      const pct = val !== null ? Math.max(0, Math.min(100, (val / maxVal) * 100)) : 0;
      const isOpen = state.expandedPluvioId === s.id;
      const rateBadgeCls = (s.rainRateMmH ?? 0) >= 15
        ? "badge-arancione"
        : ((s.rainRateMmH ?? 0) >= 5 ? "badge-giallo" : ((s.rainRateMmH ?? 0) > 0 ? "badge-blu" : "badge-verde"));
      const trActive = ["1h", "3h", "6h", "12h", "24h"].filter((k) => s.tr?.[k] && s.tr[k] !== "-").map((k) => `TR${k}: ${s.tr[k]}a`).join(" · ");

      return `
        <div class="station-item" data-pluvio-item="${esc(s.id)}">
          <button type="button" class="station-row" data-toggle-pluvio="${esc(s.id)}" aria-expanded="${isOpen}">
            <div class="station-head">
              <div class="station-title-wrap">
                <div class="station-river">
                  <span>${esc(s.cleanName)}</span>
                  <span class="badge ${rateBadgeCls}">${esc(s.intensity || "Asciutto")} · ${fmt(s.rainRateMmH, 1)} mm/h</span>
                </div>
                <div class="station-sub">
                  ${esc(s.comune || s.province)} (${esc(s.province)}) · Zona ${esc(s.zone)}
                  ${s.altitude !== null ? ` · ${s.altitude} m slm` : ""}
                  ${trActive ? ` · ${esc(trActive)}` : ""}
                </div>
              </div>
              <div class="station-reading">
                <div class="reading-main mono">${fmt(val, 1)} <span class="reading-unit">${unit}</span></div>
                <div class="station-sub mono">${esc(s.updatedAt)}</div>
              </div>
            </div>
            <div class="rain-bar-track" aria-hidden="true"><div class="rain-bar-fill" style="width:${pct.toFixed(1)}%"></div></div>
            <div class="rain-breakdown mono">
              <span>15' <strong>${fmt(s.mm15m, 1)}</strong></span>
              <span>1h <strong>${fmt(s.mm1h, 1)}</strong></span>
              <span>3h <strong>${fmt(s.mm3h, 1)}</strong></span>
              <span>6h <strong>${fmt(s.mm6h, 1)}</strong></span>
              <span>12h <strong>${fmt(s.mm12h, 1)}</strong></span>
              <span>24h <strong>${fmt(s.mm24h, 1)}</strong></span>
              <span>36h <strong>${fmt(s.mm36h, 1)}</strong></span>
            </div>
          </button>
          ${isOpen ? renderPluvioChartDrawer(s) : ""}
        </div>`;
    }).join("");
  }

  function renderPluvioChartDrawer(station) {
    const pts = state.data.series?.pluvio?.[station.id] || [];
    const detailUrl = `https://www.cfr.toscana.it/monitoraggio/dettaglio.php?id=${encodeURIComponent(station.id)}&type=pluvio`;
    const stepsHtml = station.steps3h
      ? `<div class="chart-head" style="margin-top:10px;margin-bottom:2px"><strong>Pioggia per fasce da 3 ore — Oggi (mm)</strong></div>
         <div class="steps3h">${["00-03", "03-06", "06-09", "09-12", "12-15", "15-18", "18-21", "21-24"].map((lbl, idx) => {
           const v = station.steps3h.oggi?.[idx];
           return `<div class="step-cell"><span>${lbl}</span><span class="step-val mono">${v !== null && v !== undefined ? fmt(v, 1) : "—"}</span></div>`;
         }).join("")}</div>` : "";
    if (!pts.length) {
      return `<div class="chart-drawer"><div class="chart-empty">Ietogramma 48h non precaricato per questa stazione.</div>${stepsHtml}<a class="cfr-detail-link" href="${detailUrl}" target="_blank" rel="noopener noreferrer">Apri grafico ufficiale CFR</a></div>`;
    }
    const W = 640, H = 190, pad = { l: 42, r: 42, t: 16, b: 26 };
    const maxCum = Math.max(...pts.map((p) => p.cum), 5) * 1.1;
    const maxInc = Math.max(...pts.map((p) => p.inc), 1) * 1.25;
    const xOf = (i) => pad.l + (i / Math.max(1, pts.length - 1)) * (W - pad.l - pad.r);
    const yCum = (v) => pad.t + (1 - v / maxCum) * (H - pad.t - pad.b);
    const yInc = (v) => pad.t + (1 - v / maxInc) * (H - pad.t - pad.b);
    const barW = Math.max(1.5, (W - pad.l - pad.r) / pts.length - 0.5);
    const bars = pts.map((p, i) => p.inc > 0 ? `<rect x="${(xOf(i) - barW / 2).toFixed(1)}" y="${yInc(p.inc).toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(1, H - pad.b - yInc(p.inc)).toFixed(1)}" fill="rgba(43,98,115,0.4)"/>` : "").join("");
    const cumLine = pts.map((p, i) => `${i === 0 ? "M" : "L"}${xOf(i).toFixed(1)},${yCum(p.cum).toFixed(1)}`).join(" ");
    const grid = [0, 0.5, 1].map((f) => {
      const val = f * maxCum, y = yCum(val);
      return `<line x1="${pad.l}" y1="${y.toFixed(1)}" x2="${W - pad.r}" y2="${y.toFixed(1)}" stroke="#E3D9C5" stroke-width="1"/>
              <text x="${pad.l - 6}" y="${(y + 4).toFixed(1)}" text-anchor="end" fill="#655B4F" font-size="10.5" font-family="JetBrains Mono, monospace">${val.toFixed(0)}</text>`;
    }).join("");
    const xLabels = [0, Math.floor(pts.length / 2), pts.length - 1].map((i) =>
      `<text x="${xOf(i).toFixed(1)}" y="${H - 6}" text-anchor="${i === 0 ? "start" : (i === pts.length - 1 ? "end" : "middle")}" fill="#655B4F" font-size="10.5" font-family="JetBrains Mono, monospace">${esc(pts[i].t)}</text>`
    ).join("");
    return `
      <div class="chart-drawer">
        <div class="chart-head"><span><strong>Ietogramma 48 ore</strong> · Cumulata e scatti 15'</span><span class="chart-readout mono">Totale 48h: ${fmt(pts[pts.length - 1].cum, 1)} mm</span></div>
        <div class="chart-svg-wrap"><svg viewBox="0 0 ${W} ${H}" class="chart-svg">${grid}${bars}<path d="${cumLine}" fill="none" stroke="#2B6273" stroke-width="2.3"/>${xLabels}</svg></div>
        ${stepsHtml}
        <a class="cfr-detail-link" href="${detailUrl}" target="_blank" rel="noopener noreferrer">Apri grafico ufficiale CFR</a>
      </div>`;
  }

  // Geolocation
  function initComuniDropdown() {
    const sel = $("comuneSelect");
    COMUNI_PRESETS.forEach((c, idx) => {
      const opt = document.createElement("option");
      opt.value = String(idx);
      opt.textContent = c.name;
      sel.appendChild(opt);
    });
  }

  function recalculateUserZone() {
    if (!state.userLocation || !state.data) return;
    const { lat, lon, label } = state.userLocation;
    const allStations = [...(state.data.hydro || []), ...(state.data.pluvio || [])].filter((s) => s.lat !== null && s.lon !== null && s.zone);
    let nearest = null, bestD = Infinity;
    for (const s of allStations) {
      const d = haversineKm(lat, lon, s.lat, s.lon);
      if (d < bestD) { bestD = d; nearest = s; }
    }
    if (nearest) {
      state.userLocation.inferredZone = nearest.zone;
      state.userLocation.inferredZoneName = state.data.zones?.[nearest.zone] || nearest.zoneName || nearest.zone;
      if (label === "Posizione GPS") state.userLocation.nearestPlace = nearest.comune || nearest.cleanName;
    }
  }

  function setUserLocation(lat, lon, label) {
    state.userLocation = { lat, lon, label, inferredZone: "B", inferredZoneName: "" };
    recalculateUserZone();
    renderGeoResult();
    $("geoSection").scrollIntoView({ behavior: "smooth", block: "nearest" });
    if (state.map) {
      updateUserMapMarker();
      state.map.setView([lat, lon], 12);
    }
  }

  function clearUserLocation() {
    state.userLocation = null;
    $("comuneSelect").value = "";
    $("geoError").classList.add("hidden");
    $("geoSection").classList.add("hidden");
    if (state.map && state.userMarker) {
      state.map.removeLayer(state.userMarker);
      state.userMarker = null;
    }
  }

  function renderGeoResult() {
    const section = $("geoSection");
    if (!state.userLocation || !state.data) {
      section.classList.add("hidden");
      return;
    }
    section.classList.remove("hidden");
    const { lat, lon, label, inferredZone, inferredZoneName, nearestPlace } = state.userLocation;
    const zoneAlerts = (state.data.alerts || []).filter((a) => (a.zones || []).includes(inferredZone));
    const alertsHtml = zoneAlerts.length
      ? zoneAlerts.map((a) => `
          <div class="alert-card sev-${a.severity}">
            <div class="alert-top"><div class="alert-risk">${esc(a.risk)}</div><span class="badge ${badgeClass(a.level)}">${esc(a.level)}</span></div>
            <div class="alert-time">${esc(a.validity)}</div>
          </div>`).join("")
      : `<div class="alert-card sev-0"><div class="alert-top"><div class="alert-risk">Nessuna allerta attiva nella tua zona (${esc(inferredZone)})</div><span class="badge badge-verde">VERDE</span></div></div>`;

    const nearHydro = (state.data.hydro || [])
      .filter((s) => s.lat !== null && s.lon !== null)
      .map((s) => ({ ...s, dist: haversineKm(lat, lon, s.lat, s.lon) }))
      .sort((a, b) => a.dist - b.dist).slice(0, 3);
    const nearPluvio = (state.data.pluvio || [])
      .filter((s) => s.lat !== null && s.lon !== null)
      .map((s) => ({ ...s, dist: haversineKm(lat, lon, s.lat, s.lon) }))
      .sort((a, b) => a.dist - b.dist).slice(0, 3);

    const displayTitle = nearestPlace && label === "Posizione GPS" ? `La tua zona: vicino a ${nearestPlace}` : `Zona selezionata: ${label}`;

    $("geoResult").innerHTML = `
      <div class="geo-result-head">
        <div class="geo-place">
          <div class="geo-place-title">
            <span>${esc(displayTitle)}</span>
            <span class="zone-pill">Zona ${esc(inferredZone)} · ${esc(inferredZoneName)}</span>
          </div>
          <div class="geo-place-sub mono">${lat.toFixed(4)}° N, ${lon.toFixed(4)}° E · Allarmi filtrati per la tua posizione</div>
        </div>
        <button type="button" class="link-btn" id="geoResetBtn">Chiudi posizione</button>
      </div>
      <div class="geo-alerts-box">${alertsHtml}</div>
      <div class="geo-grid">
        <div class="geo-col">
          <h3>Idrometri più vicini a te</h3>
          ${nearHydro.map((s) => `
            <div class="near-row" data-jump-hydro="${esc(s.id)}">
              <div class="near-left">
                <div class="near-name">${esc(s.river)} — ${esc(s.cleanName)}</div>
                <div class="near-meta mono">${s.dist.toFixed(1)} km · ${s.s1 !== null ? `S1 ${fmt(s.s1)} / S2 ${fmt(s.s2)}` : "Soglie n.d."}</div>
              </div>
              <div class="near-right">
                <div class="near-val mono">${fmt(s.level)} m ${esc(s.trend || "")}</div>
                <span class="badge ${badgeClass(s.status)}">${esc(s.status)}</span>
              </div>
            </div>`).join("")}
        </div>
        <div class="geo-col">
          <h3>Pluviometri più vicini a te</h3>
          ${nearPluvio.map((s) => `
            <div class="near-row" data-jump-pluvio="${esc(s.id)}">
              <div class="near-left">
                <div class="near-name">${esc(s.cleanName)}</div>
                <div class="near-meta mono">${s.dist.toFixed(1)} km · ${esc(s.intensity)} (${fmt(s.rainRateMmH, 1)} mm/h)</div>
              </div>
              <div class="near-right">
                <div class="near-val mono">${fmt(s.mm24h, 1)} mm</div>
                <div class="near-meta">24h</div>
              </div>
            </div>`).join("")}
        </div>
      </div>`;

    $("geoResetBtn").addEventListener("click", clearUserLocation);
    $("geoResult").querySelectorAll("[data-jump-hydro]").forEach((r) => r.addEventListener("click", () => jumpToStation("hydro", r.dataset.jumpHydro)));
    $("geoResult").querySelectorAll("[data-jump-pluvio]").forEach((r) => r.addEventListener("click", () => jumpToStation("pluvio", r.dataset.jumpPluvio)));
  }

  function jumpToStation(kind, id) {
    if (kind === "hydro") {
      const s = (state.data.hydro || []).find((x) => x.id === id);
      if (s && !s.isPistoiaArea) state.hydroScope = "all";
      state.hydroFilter = "all";
      state.hydroQuery = "";
      $("hydroSearch").value = "";
      state.expandedHydroId = id;
      syncScopeButtons();
      switchTab("hydro");
      renderHydro();
      setTimeout(() => document.querySelector(`[data-hydro-item="${id}"]`)?.scrollIntoView({ behavior: "smooth", block: "center" }), 60);
    } else {
      const s = (state.data.pluvio || []).find((x) => x.id === id);
      if (s && s.province !== "PT") state.pluvioScope = "all";
      state.pluvioQuery = "";
      $("pluvioSearch").value = "";
      state.expandedPluvioId = id;
      syncScopeButtons();
      switchTab("pluvio");
      renderPluvio();
      setTimeout(() => document.querySelector(`[data-pluvio-item="${id}"]`)?.scrollIntoView({ behavior: "smooth", block: "center" }), 60);
    }
  }

  function handleGeolocate() {
    const errBox = $("geoError");
    errBox.classList.add("hidden");
    if (!navigator.geolocation) {
      errBox.textContent = "Il browser non supporta il GPS. Scegli il tuo comune dal menu a tendina.";
      errBox.classList.remove("hidden");
      return;
    }
    const btn = $("heroGeoBtn");
    const lbl = $("heroGeoLabel");
    btn.disabled = true;
    lbl.textContent = "Rilevamento GPS...";
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        btn.disabled = false;
        lbl.textContent = "Aggiorna posizione GPS";
        setUserLocation(pos.coords.latitude, pos.coords.longitude, "Posizione GPS");
      },
      (err) => {
        btn.disabled = false;
        lbl.textContent = "Trova la mia posizione (GPS)";
        let msg = "Posizione non rilevata. Scegli un comune dal menu.";
        if (err.code === 1) msg = "Permesso GPS negato: scegli pure il tuo comune dal menu qui accanto.";
        if (err.code === 3) msg = "GPS troppo lento: riprova o seleziona il comune.";
        errBox.textContent = msg;
        errBox.classList.remove("hidden");
      },
      { enableHighAccuracy: false, timeout: 10000, maximumAge: 180000 }
    );
  }

  // Leaflet Map + RainViewer Live Animated Rain Radar
  function ensureMap() {
    if (state.map || typeof L === "undefined") return;
    state.map = L.map("cfrMap", { scrollWheelZoom: true }).setView([43.933, 10.917], 10);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: "&copy; OpenStreetMap",
      maxZoom: 18,
      className: "base-tiles",
    }).addTo(state.map);
    state.mapMarkersLayer = L.layerGroup().addTo(state.map);
    loadRainViewerRadar();
  }

  async function loadRainViewerRadar() {
    try {
      const res = await fetch("https://api.rainviewer.com/public/weather-maps.json", { cache: "no-store" });
      if (!res.ok) throw new Error("Radar unavailable");
      const rv = await res.json();
      const past = rv.radar?.past || [];
      if (!past.length) throw new Error("No radar frames");
      state.radarHost = rv.host || "https://tilecache.rainviewer.com";
      state.radarFrames = past;
      state.radarFrameIdx = past.length - 1;
      applyRadarFrame();
    } catch {
      $("radarTimeLabel").textContent = "Radar pioggia temporaneamente non disponibile";
    }
  }

  function applyRadarFrame() {
    if (!state.map || !state.radarFrames.length) return;
    if (state.radarLayer) {
      state.map.removeLayer(state.radarLayer);
      state.radarLayer = null;
    }
    if (!state.radarEnabled) {
      $("radarTimeLabel").textContent = "Radar precipitazioni disattivato";
      return;
    }
    const frame = state.radarFrames[state.radarFrameIdx];
    state.radarLayer = L.tileLayer(`${state.radarHost}${frame.path}/256/{z}/{x}/{y}/6/1_1.png`, {
      opacity: 0.62,
      zIndex: 250,
      maxNativeZoom: 7,
      maxZoom: 18,
    }).addTo(state.map);
    const dt = new Date(frame.time * 1000);
    const hhmm = dt.toLocaleTimeString("it-IT", { hour: "2-digit", minute: "2-digit" });
    const isLatest = state.radarFrameIdx === state.radarFrames.length - 1;
    $("radarTimeLabel").textContent = `Radar pioggia live · Frame ${hhmm}${isLatest ? " (più recente)" : ""} · ${state.radarFrameIdx + 1}/${state.radarFrames.length}`;
  }

  function toggleRadarAnimation() {
    if (!state.radarFrames.length) return;
    state.radarPlaying = !state.radarPlaying;
    const btn = $("radarPlayBtn");
    btn.classList.toggle("active", state.radarPlaying);
    btn.textContent = state.radarPlaying ? "Ferma animazione" : "Anima ultime 2h";
    if (state.radarPlaying) {
      if (!state.radarEnabled) {
        state.radarEnabled = true;
        $("radarToggleBtn").classList.add("active");
        $("radarToggleBtn").textContent = "Radar pioggia ON";
      }
      state.radarTimer = setInterval(() => {
        state.radarFrameIdx = (state.radarFrameIdx + 1) % state.radarFrames.length;
        applyRadarFrame();
      }, 700);
    } else {
      clearInterval(state.radarTimer);
      state.radarFrameIdx = state.radarFrames.length - 1;
      applyRadarFrame();
    }
  }

  function updateUserMapMarker() {
    if (!state.map || !state.userLocation) return;
    if (state.userMarker) state.map.removeLayer(state.userMarker);
    state.userMarker = L.circleMarker([state.userLocation.lat, state.userLocation.lon], {
      radius: 9, color: "#FCF9F2", weight: 3, fillColor: "#2B6273", fillOpacity: 1,
    }).addTo(state.map).bindPopup(`<div class="popup-title">${esc(state.userLocation.label)}</div><div class="popup-meta">Zona ${esc(state.userLocation.inferredZone)}</div>`);
  }

  function renderMapMarkers() {
    ensureMap();
    if (!state.map || !state.data) return;
    state.mapMarkersLayer.clearLayers();
    const showHydro = state.mapLayer === "both" || state.mapLayer === "hydro";
    const showPluvio = state.mapLayer === "both" || state.mapLayer === "pluvio";

    if (showPluvio) {
      for (const p of state.data.pluvio || []) {
        if (p.lat === null || p.lon === null) continue;
        const mm = p.mm24h ?? 0;
        const col = mm >= 100 ? "#1D4652" : (mm >= 50 ? "#2B6273" : (mm >= 20 ? "#5B92A3" : "#9BBCC6"));
        const marker = L.circleMarker([p.lat, p.lon], {
          radius: p.province === "PT" ? 7 : 5, color: "#FCF9F2", weight: 1.5, fillColor: col, fillOpacity: 0.92,
        });
        marker.bindPopup(`
          <div class="popup-title">${esc(p.cleanName)}</div>
          <div class="popup-meta">${esc(p.comune || p.province)} · Zona ${esc(p.zone)} · ${esc(p.updatedAt)}</div>
          <div class="popup-val">24h: ${fmt(p.mm24h, 1)} mm · Rate: ${fmt(p.rainRateMmH, 1)} mm/h</div>
          <button class="popup-btn" onclick="window.__idroJump('pluvio','${esc(p.id)}')">Vedi ietogramma</button>
        `);
        state.mapMarkersLayer.addLayer(marker);
      }
    }

    if (showHydro) {
      for (const h of state.data.hydro || []) {
        if (h.lat === null || h.lon === null) continue;
        const col = h.severity === 3 ? "#C81E1E" : (h.severity === 2 ? "#D99B00" : "#1E824C");
        const marker = L.circleMarker([h.lat, h.lon], {
          radius: h.severity >= 2 ? 9.5 : (h.isPistoiaArea ? 7.5 : 5.5), color: "#241F1A", weight: 1.5, fillColor: col, fillOpacity: 0.96,
        });
        marker.bindPopup(`
          <div class="popup-title">${esc(h.river)} — ${esc(h.cleanName)}</div>
          <div class="popup-meta">${esc(h.comune || h.province)} · Zona ${esc(h.zone)} · ${esc(h.updatedAt)}</div>
          <div class="popup-val">Livello: ${fmt(h.level)} m ${esc(h.trend || "")} (${esc(h.status)})</div>
          <button class="popup-btn" onclick="window.__idroJump('hydro','${esc(h.id)}')">Vedi grafico 48h</button>
        `);
        state.mapMarkersLayer.addLayer(marker);
      }
    }

    if (state.userLocation) updateUserMapMarker();
    setTimeout(() => state.map.invalidateSize(), 100);
  }

  window.__idroJump = (kind, id) => jumpToStation(kind, id);

  function shareOnWhatsApp() {
    let text = `IdroPistoia Live — Allerta meteo, fiumi e radar CFR\n${SHARE_URL}`;
    if (state.data) {
      const s = state.data.summary;
      const ptRed = (state.data.hydro || []).filter((h) => h.isPistoiaArea && h.severity === 3);
      const ptYel = (state.data.hydro || []).filter((h) => h.isPistoiaArea && h.severity === 2);
      const lines = [
        `ALLERTA ${s.pistoiaMaxAlert} — IdroPistoia Live (${state.data.generatedAtRome || ""})`,
      ];
      if (ptRed.length) {
        lines.push(`ROSSO (oltre S2): ${ptRed.map((h) => `${h.river} ${h.cleanName} ${fmt(h.level)}m ${h.trend || ""}`).join(" · ")}`);
      }
      if (ptYel.length) {
        lines.push(`GIALLO (oltre S1): ${ptYel.slice(0, 3).map((h) => `${h.river} ${h.cleanName} ${fmt(h.level)}m`).join(" · ")}`);
      }
      if (s.maxRain24hPt) {
        lines.push(`Pioggia max 24h PT: ${s.maxRain24hPt.name} (${fmt(s.maxRain24hPt.mm, 1)} mm)`);
      }
      lines.push(`Grafici live, radar pioggia e GPS: ${SHARE_URL}`);
      text = lines.join("\n");
    }
    window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, "_blank", "noopener,noreferrer");
  }

  async function copyShareLink() {
    try {
      await navigator.clipboard.writeText(SHARE_URL);
      showToast("Link copiato negli appunti");
    } catch {
      const inp = document.createElement("input");
      inp.value = SHARE_URL;
      document.body.appendChild(inp);
      inp.select();
      document.execCommand("copy");
      inp.remove();
      showToast("Link copiato negli appunti");
    }
  }

  function switchTab(tab) {
    state.activeTab = tab;
    document.querySelectorAll("[data-tab]").forEach((btn) => {
      const on = btn.dataset.tab === tab;
      btn.classList.toggle("active", on);
      btn.setAttribute("aria-selected", String(on));
    });
    $("panelHydro").classList.toggle("hidden", tab !== "hydro");
    $("panelPluvio").classList.toggle("hidden", tab !== "pluvio");
    $("panelMap").classList.toggle("hidden", tab !== "map");
    if (tab === "map") renderMapMarkers();
  }

  function syncScopeButtons() {
    document.querySelectorAll("[data-hydro-scope]").forEach((b) => {
      const on = b.dataset.hydroScope === state.hydroScope;
      b.classList.toggle("active", on);
      b.setAttribute("aria-pressed", String(on));
    });
    document.querySelectorAll("[data-hydro-filter]").forEach((b) => {
      b.classList.toggle("active", b.dataset.hydroFilter === state.hydroFilter);
    });
    document.querySelectorAll("[data-pluvio-scope]").forEach((b) => {
      const on = b.dataset.pluvioScope === state.pluvioScope;
      b.classList.toggle("active", on);
      b.setAttribute("aria-pressed", String(on));
    });
  }

  function bindEvents() {
    $("refreshBtn").addEventListener("click", () => loadData(true));
    $("copyBtn").addEventListener("click", copyShareLink);
    $("whatsappBtn").addEventListener("click", shareOnWhatsApp);
    $("heroGeoBtn").addEventListener("click", handleGeolocate);
    $("heroRadarBtn").addEventListener("click", () => {
      switchTab("map");
      $("telemetrySection").scrollIntoView({ behavior: "smooth", block: "start" });
    });

    $("soundBtn").addEventListener("click", () => {
      state.soundEnabled = !state.soundEnabled;
      const btn = $("soundBtn");
      btn.classList.toggle("sound-on", state.soundEnabled);
      btn.setAttribute("aria-pressed", String(state.soundEnabled));
      $("soundLabel").textContent = state.soundEnabled ? "Suono ON" : "Suono off";
      $("soundIcon").innerHTML = state.soundEnabled
        ? `<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/>`
        : `<polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/>`;
      if (state.soundEnabled) {
        playAlertChime(false);
        showToast("Avviso sonoro attivo: suonerà se un fiume sale o supera soglia");
      } else {
        showToast("Avviso sonoro disattivato");
      }
    });

    $("comuneSelect").addEventListener("change", (e) => {
      const idx = e.target.value;
      if (idx === "") return;
      const c = COMUNI_PRESETS[Number(idx)];
      if (c) setUserLocation(c.lat, c.lon, c.name);
    });

    document.querySelectorAll("[data-alert-scope]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.alertScope = btn.dataset.alertScope;
        document.querySelectorAll("[data-alert-scope]").forEach((b) => {
          const on = b === btn;
          b.classList.toggle("active", on);
          b.setAttribute("aria-pressed", String(on));
        });
        renderAlerts();
      });
    });

    document.querySelectorAll("[data-tab]").forEach((btn) => btn.addEventListener("click", () => switchTab(btn.dataset.tab)));
    document.querySelectorAll("[data-hydro-scope]").forEach((btn) => btn.addEventListener("click", () => { state.hydroScope = btn.dataset.hydroScope; syncScopeButtons(); renderHydro(); }));
    document.querySelectorAll("[data-hydro-filter]").forEach((btn) => btn.addEventListener("click", () => { state.hydroFilter = btn.dataset.hydroFilter; syncScopeButtons(); renderHydro(); }));
    $("hydroSearch").addEventListener("input", (e) => { state.hydroQuery = e.target.value; renderHydro(); });
    document.querySelectorAll("[data-pluvio-scope]").forEach((btn) => btn.addEventListener("click", () => { state.pluvioScope = btn.dataset.pluvioScope; syncScopeButtons(); renderPluvio(); }));
    document.querySelectorAll("[data-pluvio-metric]").forEach((btn) => btn.addEventListener("click", () => {
      state.pluvioMetric = btn.dataset.pluvioMetric;
      document.querySelectorAll("[data-pluvio-metric]").forEach((b) => b.classList.toggle("active", b === btn));
      renderPluvio();
    }));
    $("pluvioSearch").addEventListener("input", (e) => { state.pluvioQuery = e.target.value; renderPluvio(); });

    $("hydroList").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-toggle-hydro]");
      if (!btn) return;
      const id = btn.dataset.toggleHydro;
      state.expandedHydroId = state.expandedHydroId === id ? null : id;
      renderHydro();
    });
    $("pluvioList").addEventListener("click", (e) => {
      const btn = e.target.closest("[data-toggle-pluvio]");
      if (!btn) return;
      const id = btn.dataset.togglePluvio;
      state.expandedPluvioId = state.expandedPluvioId === id ? null : id;
      renderPluvio();
    });

    document.querySelectorAll("[data-map-layer]").forEach((btn) => btn.addEventListener("click", () => {
      state.mapLayer = btn.dataset.mapLayer;
      document.querySelectorAll("[data-map-layer]").forEach((b) => {
        const on = b === btn;
        b.classList.toggle("active", on);
        b.setAttribute("aria-pressed", String(on));
      });
      renderMapMarkers();
    }));

    $("radarToggleBtn").addEventListener("click", () => {
      state.radarEnabled = !state.radarEnabled;
      const b = $("radarToggleBtn");
      b.classList.toggle("active", state.radarEnabled);
      b.setAttribute("aria-pressed", String(state.radarEnabled));
      b.textContent = state.radarEnabled ? "Radar pioggia ON" : "Radar pioggia OFF";
      if (!state.radarEnabled && state.radarPlaying) toggleRadarAnimation();
      applyRadarFrame();
    });
    $("radarPlayBtn").addEventListener("click", toggleRadarAnimation);
    $("mapCenterPtBtn").addEventListener("click", () => { if (state.map) state.map.setView([43.933, 10.917], 10); });
  }

  initComuniDropdown();
  bindEvents();
  loadData(false);

  // Live 1-second countdown heartbeat & 30s auto-refresh
  setInterval(() => {
    if (document.hidden) return;
    state.countdownSec -= 1;
    if (state.countdownSec <= 0) {
      state.countdownSec = AUTO_REFRESH_SEC;
      loadData(false);
    } else if (state.data) {
      updateLiveHeaderClock();
    }
  }, 1000);
})();
