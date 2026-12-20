(() => {
  "use strict";

  const SHARE_URL = "https://snowcomingsoon.github.io/cfr-pistoia-live/";
  const DATA_SOURCES = [
    "./api/cfr",
    "https://raw.githubusercontent.com/snowcomingsoon/cfr-pistoia-live/data/live-cfr.json",
    "./data/live-cfr.json",
  ];
  const AUTO_REFRESH_MS = 60_000;

  // Municipalities of Pistoia province (+ immediate Zona B neighbors) with accurate coordinates
  const COMUNI_PRESETS = [
    { name: "Pistoia", lat: 43.9333, lon: 10.9167, defaultZone: "B" },
    { name: "Quarrata", lat: 43.8481, lon: 10.9806, defaultZone: "B" },
    { name: "Agliana", lat: 43.9022, lon: 11.0006, defaultZone: "B" },
    { name: "Montale", lat: 43.9378, lon: 11.0169, defaultZone: "B" },
    { name: "Serravalle Pistoiese", lat: 43.9061, lon: 10.8322, defaultZone: "B" },
    { name: "Montecatini Terme", lat: 43.8832, lon: 10.7717, defaultZone: "S1" },
    { name: "Monsummano Terme", lat: 43.8675, lon: 10.8136, defaultZone: "A4" },
    { name: "Pescia", lat: 43.9014, lon: 10.6901, defaultZone: "S1" },
    { name: "Pieve a Nievole", lat: 43.8789, lon: 10.7931, defaultZone: "S1" },
    { name: "Ponte Buggianese", lat: 43.8414, lon: 10.7478, defaultZone: "A4" },
    { name: "Lamporecchio", lat: 43.8225, lon: 10.8939, defaultZone: "A4" },
    { name: "Larciano", lat: 43.8264, lon: 10.8122, defaultZone: "A4" },
    { name: "Buggiano", lat: 43.8758, lon: 10.7336, defaultZone: "S1" },
    { name: "Massa e Cozzile", lat: 43.9119, lon: 10.7478, defaultZone: "S1" },
    { name: "Uzzano", lat: 43.8936, lon: 10.7069, defaultZone: "S1" },
    { name: "Chiesina Uzzanese", lat: 43.8386, lon: 10.7156, defaultZone: "A4" },
    { name: "Marliana", lat: 43.9378, lon: 10.7711, defaultZone: "S1" },
    { name: "San Marcello Piteglio", lat: 44.0544, lon: 10.7889, defaultZone: "S1" },
    { name: "Abetone Cutigliano", lat: 44.1458, lon: 10.6653, defaultZone: "S1" },
    { name: "Sambuca Pistoiese", lat: 44.1047, lon: 11.0003, defaultZone: "R1" },
    { name: "Prato (Zona B)", lat: 43.8777, lon: 11.1022, defaultZone: "B" },
    { name: "Poggio a Caiano (Zona B)", lat: 43.8167, lon: 11.0500, defaultZone: "B" },
  ];

  const state = {
    data: null,
    activeSource: null,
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
    userLocation: null, // { lat, lon, label, inferredZone }
    map: null,
    mapMarkersLayer: null,
    userMarker: null,
  };

  // DOM shortcuts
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
    showToast._timer = setTimeout(() => t.classList.add("hidden"), 2600);
  }

  function badgeClass(level) {
    const l = String(level || "").toUpperCase();
    if (l === "ROSSO") return "badge-rosso";
    if (l === "ARANCIONE") return "badge-arancione";
    if (l === "GIALLO") return "badge-giallo";
    if (l === "BLU") return "badge-blu";
    return "badge-verde";
  }

  function sevFromLevel(level) {
    const l = String(level || "").toUpperCase();
    if (l === "ROSSO") return 3;
    if (l === "ARANCIONE") return 2;
    if (l === "GIALLO") return 1;
    return 0;
  }

  async function fetchJsonWithTimeout(url, timeoutMs = 10000) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(url, { cache: "no-store", signal: ctrl.signal });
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
    let sourceUsed = null;
    const bust = `t=${Date.now()}`;

    for (const baseUrl of DATA_SOURCES) {
      // Skip local /api/cfr immediately when hosted on github.io to avoid a slow 404
      if (baseUrl === "./api/cfr" && location.hostname.endsWith("github.io")) continue;
      try {
        const sep = baseUrl.includes("?") ? "&" : "?";
        const candidate = await fetchJsonWithTimeout(`${baseUrl}${sep}${bust}`, 9000);
        if (candidate && Array.isArray(candidate.hydro) && candidate.hydro.length > 0) {
          loaded = candidate;
          sourceUsed = baseUrl;
          break;
        }
      } catch {
        // try next source
      }
    }

    if (manual) setTimeout(() => icon.classList.remove("spin"), 350);

    if (!loaded) {
      $("liveDot").classList.add("stale");
      if (!state.data) {
        $("syncText").textContent = "Connessione non riuscita";
      }
      notice.textContent = "Impossibile recuperare gli ultimi dati CFR. Riprova tra qualche secondo oppure apri cfr.toscana.it.";
      notice.classList.remove("hidden");
      return;
    }

    state.data = loaded;
    state.activeSource = sourceUsed;
    notice.classList.add("hidden");
    $("liveDot").classList.remove("stale");

    const stamp = loaded.generatedAtRome || "";
    const timePart = stamp.split(" ")[1] || stamp;
    const modeTag = sourceUsed === "./api/cfr" ? "diretta" : "sync CFR";
    $("syncText").textContent = `Agg. ${timePart} · ${modeTag}`;

    if (state.userLocation) {
      recalculateUserZone();
    }

    renderAll();
    if (manual) showToast("Dati aggiornati");
  }

  function renderAll() {
    if (!state.data) return;
    renderKpis();
    renderGeoResult();
    renderAlerts();
    renderFeaturedCharts();
    renderHydro();
    renderPluvio();
    if (state.activeTab === "map") {
      renderMapMarkers();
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

    const hydroCardHtml = activeHydro
      ? buildFeaturedHydroCard(activeHydro, hydroCandidates, hydroSeries[activeHydro.id])
      : `<div class="paper-chart-card"><div class="chart-empty">Nessun grafico idrometrico disponibile al momento.</div></div>`;

    const pluvioCardHtml = activePluvio
      ? buildFeaturedPluvioCard(activePluvio, pluvioCandidates, pluvioSeries[activePluvio.id])
      : `<div class="paper-chart-card"><div class="chart-empty">Nessun ietogramma disponibile al momento.</div></div>`;

    grid.innerHTML = hydroCardHtml + pluvioCardHtml;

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
    const W = 540, H = 205, pad = { l: 42, r: 16, t: 18, b: 28 };
    const vals = pts.map((p) => p.v);
    let maxV = Math.max(...vals, station.s1 ?? 0, station.s2 ?? 0, 0.5) * 1.1;
    let minV = Math.min(...vals, 0);
    if (maxV - minV < 0.2) maxV = minV + 0.5;
    const xOf = (i) => pad.l + (i / Math.max(1, pts.length - 1)) * (W - pad.l - pad.r);
    const yOf = (v) => pad.t + (1 - (v - minV) / (maxV - minV)) * (H - pad.t - pad.b);

    const lineD = pts.map((p, i) => `${i === 0 ? "M" : "L"}${xOf(i).toFixed(1)},${yOf(p.v).toFixed(1)}`).join(" ");
    const areaD = `${lineD} L${xOf(pts.length - 1).toFixed(1)},${(H - pad.b).toFixed(1)} L${xOf(0).toFixed(1)},${(H - pad.b).toFixed(1)} Z`;
    const peakIdx = pts.reduce((bi, p, i) => (p.v > pts[bi].v ? i : bi), 0);

    const gridLines = [0, 0.25, 0.5, 0.75, 1].map((f) => {
      const val = minV + f * (maxV - minV);
      const y = yOf(val);
      return `<line x1="${pad.l}" y1="${y.toFixed(1)}" x2="${W - pad.r}" y2="${y.toFixed(1)}" stroke="#E6DEC8" stroke-width="1"/>
              <text x="${pad.l - 6}" y="${(y + 4).toFixed(1)}" text-anchor="end" fill="#6C6256" font-size="10.5" font-family="JetBrains Mono, monospace">${val.toFixed(1)}</text>`;
    }).join("");

    const s1Line = station.s1 !== null
      ? `<line x1="${pad.l}" y1="${yOf(station.s1).toFixed(1)}" x2="${W - pad.r}" y2="${yOf(station.s1).toFixed(1)}" stroke="#C9A034" stroke-width="1.6" stroke-dasharray="5 4"/>
         <text x="${pad.l + 4}" y="${Math.max(12, yOf(station.s1) - 4).toFixed(1)}" fill="#7A5A12" font-size="10.5" font-weight="700">S1 ${fmt(station.s1)} m</text>`
      : "";
    const s2Line = station.s2 !== null
      ? `<line x1="${pad.l}" y1="${yOf(station.s2).toFixed(1)}" x2="${W - pad.r}" y2="${yOf(station.s2).toFixed(1)}" stroke="#BF5656" stroke-width="1.6" stroke-dasharray="5 4"/>
         <text x="${pad.l + 4}" y="${Math.max(12, yOf(station.s2) - 4).toFixed(1)}" fill="#8A2C2C" font-size="10.5" font-weight="700">S2 ${fmt(station.s2)} m</text>`
      : "";

    const xLabels = [0, Math.floor(pts.length / 2), pts.length - 1].map((i) =>
      `<text x="${xOf(i).toFixed(1)}" y="${H - 7}" text-anchor="${i === 0 ? "start" : (i === pts.length - 1 ? "end" : "middle")}" fill="#6C6256" font-size="10.5" font-family="JetBrains Mono, monospace">${esc(pts[i].t)}</text>`
    ).join("");

    const strokeCol = station.severity === 3 ? "#BF5656" : (station.severity === 2 ? "#B88C24" : "#3D6E7B");
    const fillCol = station.severity === 3 ? "rgba(191,86,86,0.16)" : (station.severity === 2 ? "rgba(201,160,52,0.16)" : "rgba(61,110,123,0.14)");
    const pills = candidates.map((c) => `
      <button type="button" class="chart-pill sev-${c.severity}${c.id === station.id ? " active" : ""}" data-feat-hydro="${esc(c.id)}">
        ${esc(c.river)} · ${esc(c.cleanName)}
      </button>`).join("");

    return `
      <article class="paper-chart-card">
        <div class="featured-chart-head">
          <div>
            <div class="featured-chart-title">Livello idrometrico (48 ore) — ${esc(station.river)} ${esc(station.cleanName)}</div>
            <div class="featured-chart-sub">Picco <span class="mono">${fmt(pts[peakIdx].v)} m</span> (${esc(pts[peakIdx].t)}) · <span id="feat-hydro-readout" class="mono">Tocca o passa sul grafico</span></div>
          </div>
          <div class="featured-chart-value">
            <strong class="mono">${fmt(station.level)} m ${esc(station.trend || "")}</strong>
            <span class="badge ${badgeClass(station.status)}">${esc(station.status)}</span>
          </div>
        </div>
        <div class="chart-pills">${pills}</div>
        <div class="chart-svg-wrap">
          <svg viewBox="0 0 ${W} ${H}" class="featured-svg" id="feat-hydro-svg" role="img" aria-label="Grafico livello 48 ore ${esc(station.river)} ${esc(station.cleanName)}">
            ${gridLines}
            <path d="${areaD}" fill="${fillCol}"/>
            <path d="${lineD}" fill="none" stroke="${strokeCol}" stroke-width="2.4" stroke-linejoin="round"/>
            ${s1Line}
            ${s2Line}
            <circle cx="${xOf(peakIdx).toFixed(1)}" cy="${yOf(pts[peakIdx].v).toFixed(1)}" r="3.6" fill="${strokeCol}" stroke="#FCF9F2" stroke-width="1.5"/>
            <line id="feat-hydro-cursor" x1="-10" y1="${pad.t}" x2="-10" y2="${H - pad.b}" stroke="#2C2620" stroke-width="1" stroke-dasharray="2 2" opacity="0"/>
            <circle id="feat-hydro-dot" cx="-10" cy="-10" r="4.5" fill="${strokeCol}" stroke="#FCF9F2" stroke-width="2" opacity="0"/>
            ${xLabels}
          </svg>
        </div>
      </article>`;
  }

  function bindFeaturedHydroTooltip(station, pts) {
    const svg = $("feat-hydro-svg");
    if (!svg || !pts.length) return;
    const W = 540, H = 205, pad = { l: 42, r: 16, t: 18, b: 28 };
    const vals = pts.map((p) => p.v);
    let maxV = Math.max(...vals, station.s1 ?? 0, station.s2 ?? 0, 0.5) * 1.1;
    let minV = Math.min(...vals, 0);
    if (maxV - minV < 0.2) maxV = minV + 0.5;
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
      $("feat-hydro-cursor").setAttribute("opacity", "0.55");
      $("feat-hydro-dot").setAttribute("cx", cx.toFixed(1));
      $("feat-hydro-dot").setAttribute("cy", cy.toFixed(1));
      $("feat-hydro-dot").setAttribute("opacity", "1");
      $("feat-hydro-readout").textContent = `${p.t} → ${fmt(p.v)} m`;
    };
    svg.addEventListener("mousemove", (e) => update(e.clientX));
    svg.addEventListener("touchmove", (e) => { if (e.touches[0]) update(e.touches[0].clientX); }, { passive: true });
  }

  function buildFeaturedPluvioCard(station, candidates, pts) {
    const W = 540, H = 205, pad = { l: 42, r: 40, t: 18, b: 28 };
    const maxCum = Math.max(...pts.map((p) => p.cum), 10) * 1.1;
    const maxInc = Math.max(...pts.map((p) => p.inc), 1) * 1.25;
    const xOf = (i) => pad.l + (i / Math.max(1, pts.length - 1)) * (W - pad.l - pad.r);
    const yCum = (v) => pad.t + (1 - v / maxCum) * (H - pad.t - pad.b);
    const yInc = (v) => pad.t + (1 - v / maxInc) * (H - pad.t - pad.b);
    const barW = Math.max(1.6, (W - pad.l - pad.r) / pts.length - 0.5);

    const bars = pts.map((p, i) => {
      if (p.inc <= 0) return "";
      const y = yInc(p.inc);
      return `<rect x="${(xOf(i) - barW / 2).toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(1, H - pad.b - y).toFixed(1)}" fill="rgba(61,110,123,0.34)"/>`;
    }).join("");
    const lineD = pts.map((p, i) => `${i === 0 ? "M" : "L"}${xOf(i).toFixed(1)},${yCum(p.cum).toFixed(1)}`).join(" ");
    const grid = [0, 0.25, 0.5, 0.75, 1].map((f) => {
      const val = f * maxCum;
      const y = yCum(val);
      return `<line x1="${pad.l}" y1="${y.toFixed(1)}" x2="${W - pad.r}" y2="${y.toFixed(1)}" stroke="#E6DEC8" stroke-width="1"/>
              <text x="${pad.l - 6}" y="${(y + 4).toFixed(1)}" text-anchor="end" fill="#6C6256" font-size="10.5" font-family="JetBrains Mono, monospace">${val.toFixed(0)}</text>`;
    }).join("");
    const xLabels = [0, Math.floor(pts.length / 2), pts.length - 1].map((i) =>
      `<text x="${xOf(i).toFixed(1)}" y="${H - 7}" text-anchor="${i === 0 ? "start" : (i === pts.length - 1 ? "end" : "middle")}" fill="#6C6256" font-size="10.5" font-family="JetBrains Mono, monospace">${esc(pts[i].t)}</text>`
    ).join("");
    const pills = candidates.map((c) => `
      <button type="button" class="chart-pill${c.id === station.id ? " active" : ""}" data-feat-pluvio="${esc(c.id)}">
        ${esc(c.cleanName)}
      </button>`).join("");

    return `
      <article class="paper-chart-card">
        <div class="featured-chart-head">
          <div>
            <div class="featured-chart-title">Pioggia cumulata e scatti 15' — ${esc(station.cleanName)}</div>
            <div class="featured-chart-sub">Zona ${esc(station.zone)} · <span id="feat-pluvio-readout" class="mono">Tocca o passa sul grafico</span></div>
          </div>
          <div class="featured-chart-value">
            <strong class="mono">${fmt(station.mm24h, 1)} mm</strong>
            <span class="featured-chart-sub mono">24h · Rate ${fmt(station.rainRateMmH, 1)} mm/h</span>
          </div>
        </div>
        <div class="chart-pills">${pills}</div>
        <div class="chart-svg-wrap">
          <svg viewBox="0 0 ${W} ${H}" class="featured-svg" id="feat-pluvio-svg" role="img" aria-label="Ietogramma 48 ore ${esc(station.cleanName)}">
            ${grid}
            ${bars}
            <path d="${lineD}" fill="none" stroke="#3D6E7B" stroke-width="2.4" stroke-linejoin="round"/>
            <line id="feat-pluvio-cursor" x1="-10" y1="${pad.t}" x2="-10" y2="${H - pad.b}" stroke="#2C2620" stroke-width="1" stroke-dasharray="2 2" opacity="0"/>
            <circle id="feat-pluvio-dot" cx="-10" cy="-10" r="4.5" fill="#3D6E7B" stroke="#FCF9F2" stroke-width="2" opacity="0"/>
            ${xLabels}
            <text x="${W - pad.r + 5}" y="${pad.t + 8}" fill="#6C6256" font-size="10" font-family="JetBrains Mono, monospace">mm</text>
          </svg>
        </div>
      </article>`;
  }

  function bindFeaturedPluvioTooltip(station, pts) {
    const svg = $("feat-pluvio-svg");
    if (!svg || !pts.length) return;
    const W = 540, H = 205, pad = { l: 42, r: 40, t: 18, b: 28 };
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
      $("feat-pluvio-cursor").setAttribute("opacity", "0.55");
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
    const col = station.severity === 3 ? "#BF5656" : (station.severity === 2 ? "#B88C24" : "#3D6E7B");
    const s2y = station.s2 !== null ? `<line x1="0" y1="${yOf(station.s2).toFixed(1)}" x2="${W}" y2="${yOf(station.s2).toFixed(1)}" stroke="#BF5656" stroke-width="0.9" stroke-dasharray="2 2" opacity="0.65"/>` : "";
    return `<div class="spark-box" title="Andamento 48h"><svg viewBox="0 0 ${W} ${H}" width="90" height="24" aria-hidden="true">${s2y}<path d="${d}" fill="none" stroke="${col}" stroke-width="1.7" stroke-linejoin="round"/></svg></div>`;
  }

  function renderKpis() {
    const s = state.data.summary || {};
    const maxLevel = s.pistoiaMaxAlert || "VERDE";
    const alertCell = $("kpiAlertCell");
    alertCell.className = `kpi-cell kpi-level-${maxLevel.toLowerCase()}`;
    $("kpiAlert").textContent = maxLevel;
    $("kpiAlertSub").textContent = s.pistoiaAlertCount
      ? `${s.pistoiaAlertCount} ${s.pistoiaAlertCount === 1 ? "allerta attiva" : "allerte attive"}`
      : "Nessuna criticità";

    $("kpiRed").textContent = `${s.hydroPtRed ?? 0}`;
    $("kpiRedSub").textContent = `Su ${s.hydroPtTotal ?? 0} idrometri PT/B`;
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
    if (bul.criticita) parts.push(`Criticità: ${bul.criticita}`);
    if (bul.vigilanza) parts.push(`Vigilanza: ${bul.vigilanza}`);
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
        const isPt = ptSet.has(z);
        return `<span class="z-chip${isPt ? " pt" : ""}" title="${esc(zName)}">${esc(z)} · ${esc(zName)}</span>`;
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
    let list = (state.data.hydro || []).filter((s) => {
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
      const deltaStr = [
        s.dh1 !== null ? `Δ1h ${s.dh1 >= 0 ? "+" : ""}${fmt(s.dh1)}` : null,
        s.dh3 !== null ? `Δ3h ${s.dh3 >= 0 ? "+" : ""}${fmt(s.dh3)}` : null,
        s.dh6 !== null ? `Δ6h ${s.dh6 >= 0 ? "+" : ""}${fmt(s.dh6)}` : null,
      ].filter(Boolean).join(" · ");

      return `
        <div class="station-item" data-hydro-item="${esc(s.id)}">
          <button type="button" class="station-row" data-toggle-hydro="${esc(s.id)}" aria-expanded="${isOpen}">
            <div class="station-head">
              <div class="station-title-wrap">
                <div class="station-river">
                  <span>${esc(s.river)} — ${esc(s.cleanName)}</span>
                  <span class="badge ${badgeClass(s.status)}">${statusLabel}</span>
                </div>
                <div class="station-sub">
                  ${esc(s.comune || s.province)} (${esc(s.province)}) · Zona ${esc(s.zone)}
                  ${s.discharge !== null ? ` · <span class="mono">${fmt(s.discharge, 1)} m³/s</span>` : ""}
                </div>
              </div>
              <div class="station-reading">
                <div class="reading-main mono">
                  ${fmt(s.level)} <span class="reading-unit">m</span>
                  ${s.trend ? `<span class="reading-trend ${trendCls}" aria-label="${s.trend === "↑" ? "In salita" : "In calo"}">${esc(s.trend)}</span>` : ""}
                </div>
                <div class="station-sub mono">${esc(s.updatedAt)}</div>
              </div>
            </div>
            <div class="gauge-wrap">
              <div class="spark-row">
                <div class="gauge-track" style="flex:1" aria-hidden="true">
                  <div class="gauge-fill sev-${s.severity}" style="width:${fillPct.toFixed(1)}%"></div>
                  ${s1Pct !== null ? `<div class="gauge-tick s1" style="left:${s1Pct.toFixed(1)}%" title="Soglia 1: ${fmt(s.s1)} m"></div>` : ""}
                  ${s2Pct !== null ? `<div class="gauge-tick s2" style="left:${s2Pct.toFixed(1)}%" title="Soglia 2: ${fmt(s.s2)} m"></div>` : ""}
                </div>
                ${buildSparklineSvg(s)}
              </div>
              <div class="gauge-meta mono">
                <span>${hasThresholds ? `Soglia 1: ${fmt(s.s1)} m · Soglia 2: ${fmt(s.s2)} m` : "Soglie non definite"}</span>
                <span>${esc(deltaStr || "—")}</span>
              </div>
            </div>
          </button>
          ${isOpen ? renderHydroChartDrawer(s) : ""}
        </div>`;
    }).join("");

    // Attach interactive hover listeners on open chart
    if (state.expandedHydroId) {
      bindHydroTooltip(state.expandedHydroId);
    }
  }

  function renderHydroChartDrawer(station) {
    const pts = state.data.series?.idro?.[station.id] || [];
    const detailUrl = `https://www.cfr.toscana.it/monitoraggio/dettaglio.php?id=${encodeURIComponent(station.id)}&type=idro`;
    if (!pts.length) {
      return `
        <div class="chart-drawer">
          <div class="chart-empty">Serie 48h non precaricata per questa stazione esterna.</div>
          <a class="cfr-detail-link" href="${detailUrl}" target="_blank" rel="noopener noreferrer">Apri grafico ufficiale CFR</a>
        </div>`;
    }

    const W = 640, H = 185;
    const pad = { l: 42, r: 14, t: 16, b: 26 };
    const vals = pts.map((p) => p.v);
    let maxV = Math.max(...vals, station.s1 ?? 0, station.s2 ?? 0, 0.5) * 1.1;
    let minV = Math.min(...vals, 0);
    if (maxV - minV < 0.2) maxV = minV + 0.5;
    const xOf = (i) => pad.l + (i / Math.max(1, pts.length - 1)) * (W - pad.l - pad.r);
    const yOf = (v) => pad.t + (1 - (v - minV) / (maxV - minV)) * (H - pad.t - pad.b);

    const lineD = pts.map((p, i) => `${i === 0 ? "M" : "L"}${xOf(i).toFixed(1)},${yOf(p.v).toFixed(1)}`).join(" ");
    const areaD = `${lineD} L${xOf(pts.length - 1).toFixed(1)},${(H - pad.b).toFixed(1)} L${xOf(0).toFixed(1)},${(H - pad.b).toFixed(1)} Z`;

    const gridLines = [0, 0.5, 1].map((f) => {
      const val = minV + f * (maxV - minV);
      const y = yOf(val);
      return `<line x1="${pad.l}" y1="${y.toFixed(1)}" x2="${W - pad.r}" y2="${y.toFixed(1)}" stroke="#E0D6C4" stroke-width="1"/>
              <text x="${pad.l - 6}" y="${(y + 4).toFixed(1)}" text-anchor="end" fill="#6C6256" font-size="11" font-family="JetBrains Mono, monospace">${val.toFixed(1)}</text>`;
    }).join("");

    const s1Line = station.s1 !== null
      ? `<line x1="${pad.l}" y1="${yOf(station.s1).toFixed(1)}" x2="${W - pad.r}" y2="${yOf(station.s1).toFixed(1)}" stroke="#C9A034" stroke-width="1.5" stroke-dasharray="5 4"/>
         <text x="${W - pad.r - 2}" y="${(yOf(station.s1) - 4).toFixed(1)}" text-anchor="end" fill="#7A5A12" font-size="10.5" font-weight="700">S1 ${fmt(station.s1)}</text>`
      : "";
    const s2Line = station.s2 !== null
      ? `<line x1="${pad.l}" y1="${yOf(station.s2).toFixed(1)}" x2="${W - pad.r}" y2="${yOf(station.s2).toFixed(1)}" stroke="#BF5656" stroke-width="1.5" stroke-dasharray="5 4"/>
         <text x="${W - pad.r - 2}" y="${(yOf(station.s2) - 4).toFixed(1)}" text-anchor="end" fill="#8A2C2C" font-size="10.5" font-weight="700">S2 ${fmt(station.s2)}</text>`
      : "";

    const peakIdx = pts.reduce((bi, p, i) => (p.v > pts[bi].v ? i : bi), 0);
    const labelIdxs = [0, Math.floor(pts.length / 2), pts.length - 1];
    const xLabels = labelIdxs.map((i) =>
      `<text x="${xOf(i).toFixed(1)}" y="${H - 6}" text-anchor="${i === 0 ? "start" : (i === pts.length - 1 ? "end" : "middle")}" fill="#6C6256" font-size="10.5" font-family="JetBrains Mono, monospace">${esc(pts[i].t)}</text>`
    ).join("");

    const strokeCol = station.severity === 3 ? "#BF5656" : (station.severity === 2 ? "#B88C24" : "#3D6E7B");
    const fillCol = station.severity === 3 ? "rgba(191,86,86,0.14)" : (station.severity === 2 ? "rgba(201,160,52,0.15)" : "rgba(61,110,123,0.13)");

    return `
      <div class="chart-drawer">
        <div class="chart-head">
          <span><strong>Andamento 48 ore</strong> · Picco: <span class="mono">${fmt(pts[peakIdx].v)} m</span> (${esc(pts[peakIdx].t)})</span>
          <span class="chart-readout mono" id="readout-${esc(station.id)}">Attuale: ${fmt(pts[pts.length - 1].v)} m</span>
        </div>
        <div class="chart-svg-wrap">
          <svg viewBox="0 0 ${W} ${H}" class="chart-svg" id="svg-hydro-${esc(station.id)}" role="img" aria-label="Grafico livello 48 ore ${esc(station.cleanName)}">
            ${gridLines}
            <path d="${areaD}" fill="${fillCol}"/>
            <path d="${lineD}" fill="none" stroke="${strokeCol}" stroke-width="2.2" stroke-linejoin="round"/>
            ${s1Line}
            ${s2Line}
            <line id="cursor-${esc(station.id)}" x1="-10" y1="${pad.t}" x2="-10" y2="${H - pad.b}" stroke="#10212B" stroke-width="1" stroke-dasharray="2 2" opacity="0"/>
            <circle id="dot-${esc(station.id)}" cx="-10" cy="-10" r="4" fill="${strokeCol}" stroke="#fff" stroke-width="1.5" opacity="0"/>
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
    const W = 640, H = 185, pad = { l: 42, r: 14, t: 16, b: 26 };
    const vals = pts.map((p) => p.v);
    let maxV = Math.max(...vals, station.s1 ?? 0, station.s2 ?? 0, 0.5) * 1.1;
    let minV = Math.min(...vals, 0);
    if (maxV - minV < 0.2) maxV = minV + 0.5;

    const update = (clientX) => {
      const rect = svg.getBoundingClientRect();
      const relX = ((clientX - rect.left) / rect.width) * W;
      const frac = Math.max(0, Math.min(1, (relX - pad.l) / (W - pad.l - pad.r)));
      const idx = Math.round(frac * (pts.length - 1));
      const p = pts[idx];
      const cx = pad.l + (idx / Math.max(1, pts.length - 1)) * (W - pad.l - pad.r);
      const cy = pad.t + (1 - (p.v - minV) / (maxV - minV)) * (H - pad.t - pad.b);
      const cur = $(`cursor-${sid}`);
      const dot = $(`dot-${sid}`);
      const out = $(`readout-${sid}`);
      if (cur && dot && out) {
        cur.setAttribute("x1", cx.toFixed(1));
        cur.setAttribute("x2", cx.toFixed(1));
        cur.setAttribute("opacity", "0.65");
        dot.setAttribute("cx", cx.toFixed(1));
        dot.setAttribute("cy", cy.toFixed(1));
        dot.setAttribute("opacity", "1");
        out.textContent = `${p.t} → ${fmt(p.v)} m`;
      }
    };
    svg.addEventListener("mousemove", (e) => update(e.clientX));
    svg.addEventListener("touchmove", (e) => {
      if (e.touches[0]) update(e.touches[0].clientX);
    }, { passive: true });
  }

  function renderPluvio() {
    const el = $("pluvioList");
    const metric = state.pluvioMetric;
    const q = state.pluvioQuery.trim().toLowerCase();
    let list = (state.data.pluvio || []).filter((s) => {
      if (state.pluvioScope === "pt" && s.province !== "PT") return false;
      if (q) {
        const hay = `${s.cleanName} ${s.comune} ${s.province} ${s.zone}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    list.sort((a, b) => (Number(b[metric] ?? -1) - Number(a[metric] ?? -1)));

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
      const trActive = ["1h", "3h", "6h", "12h", "24h"]
        .filter((k) => s.tr?.[k] && s.tr[k] !== "-")
        .map((k) => `TR${k}: ${s.tr[k]}a`)
        .join(" · ");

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
            <div class="rain-bar-track" aria-hidden="true">
              <div class="rain-bar-fill" style="width:${pct.toFixed(1)}%"></div>
            </div>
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
      ? `
        <div class="chart-head" style="margin-top:10px;margin-bottom:2px"><strong>Pioggia per fasce da 3 ore — Oggi (mm)</strong></div>
        <div class="steps3h">
          ${["00-03", "03-06", "06-09", "09-12", "12-15", "15-18", "18-21", "21-24"].map((lbl, idx) => {
            const v = station.steps3h.oggi?.[idx];
            return `<div class="step-cell"><span>${lbl}</span><span class="step-val mono">${v !== null && v !== undefined ? fmt(v, 1) : "—"}</span></div>`;
          }).join("")}
        </div>`
      : "";

    if (!pts.length) {
      return `
        <div class="chart-drawer">
          <div class="chart-empty">Ietogramma 48h non precaricato per questa stazione.</div>
          ${stepsHtml}
          <a class="cfr-detail-link" href="${detailUrl}" target="_blank" rel="noopener noreferrer">Apri grafico ufficiale CFR</a>
        </div>`;
    }

    const W = 640, H = 185, pad = { l: 42, r: 42, t: 16, b: 26 };
    const maxCum = Math.max(...pts.map((p) => p.cum), 5) * 1.1;
    const maxInc = Math.max(...pts.map((p) => p.inc), 1) * 1.25;
    const xOf = (i) => pad.l + (i / Math.max(1, pts.length - 1)) * (W - pad.l - pad.r);
    const yCum = (v) => pad.t + (1 - v / maxCum) * (H - pad.t - pad.b);
    const yInc = (v) => pad.t + (1 - v / maxInc) * (H - pad.t - pad.b);
    const barW = Math.max(1.5, (W - pad.l - pad.r) / pts.length - 0.5);

    const bars = pts.map((p, i) => {
      if (p.inc <= 0) return "";
      const y = yInc(p.inc);
      const h = (H - pad.b) - y;
      return `<rect x="${(xOf(i) - barW / 2).toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(1, h).toFixed(1)}" fill="rgba(61,110,123,0.36)"/>`;
    }).join("");

    const cumLine = pts.map((p, i) => `${i === 0 ? "M" : "L"}${xOf(i).toFixed(1)},${yCum(p.cum).toFixed(1)}`).join(" ");
    const grid = [0, 0.5, 1].map((f) => {
      const val = f * maxCum;
      const y = yCum(val);
      return `<line x1="${pad.l}" y1="${y.toFixed(1)}" x2="${W - pad.r}" y2="${y.toFixed(1)}" stroke="#E0D6C4" stroke-width="1"/>
              <text x="${pad.l - 6}" y="${(y + 4).toFixed(1)}" text-anchor="end" fill="#6C6256" font-size="10.5" font-family="JetBrains Mono, monospace">${val.toFixed(0)}</text>`;
    }).join("");
    const xLabels = [0, Math.floor(pts.length / 2), pts.length - 1].map((i) =>
      `<text x="${xOf(i).toFixed(1)}" y="${H - 6}" text-anchor="${i === 0 ? "start" : (i === pts.length - 1 ? "end" : "middle")}" fill="#6C6256" font-size="10.5" font-family="JetBrains Mono, monospace">${esc(pts[i].t)}</text>`
    ).join("");

    return `
      <div class="chart-drawer">
        <div class="chart-head">
          <span><strong>Ietogramma 48 ore</strong> · Cumulata (linea) e scatti 15' (barre)</span>
          <span class="chart-readout mono">Totale 48h: ${fmt(pts[pts.length - 1].cum, 1)} mm</span>
        </div>
        <div class="chart-svg-wrap">
          <svg viewBox="0 0 ${W} ${H}" class="chart-svg" role="img" aria-label="Ietogramma ${esc(station.cleanName)}">
            ${grid}
            ${bars}
            <path d="${cumLine}" fill="none" stroke="#3D6E7B" stroke-width="2.2"/>
            ${xLabels}
          </svg>
        </div>
        ${stepsHtml}
        <a class="cfr-detail-link" href="${detailUrl}" target="_blank" rel="noopener noreferrer">Apri grafico ufficiale CFR</a>
      </div>`;
  }

  // Geolocation logic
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
    const allStations = [...(state.data.hydro || []), ...(state.data.pluvio || [])]
      .filter((s) => s.lat !== null && s.lon !== null && s.zone);
    let nearest = null;
    let bestD = Infinity;
    for (const s of allStations) {
      const d = haversineKm(lat, lon, s.lat, s.lon);
      if (d < bestD) {
        bestD = d;
        nearest = s;
      }
    }
    if (nearest) {
      state.userLocation.inferredZone = nearest.zone;
      state.userLocation.inferredZoneName = state.data.zones?.[nearest.zone] || nearest.zoneName || nearest.zone;
      if (label === "Posizione GPS") {
        state.userLocation.nearestPlace = nearest.comune || nearest.cleanName;
      }
    }
  }

  function setUserLocation(lat, lon, label) {
    state.userLocation = { lat, lon, label, inferredZone: "B", inferredZoneName: "" };
    recalculateUserZone();
    renderGeoResult();
    if (state.map) {
      updateUserMapMarker();
      state.map.setView([lat, lon], 12);
    }
  }

  function clearUserLocation() {
    state.userLocation = null;
    $("comuneSelect").value = "";
    $("geoError").classList.add("hidden");
    $("geoResult").classList.add("hidden");
    $("geoPrompt").classList.remove("hidden");
    if (state.map && state.userMarker) {
      state.map.removeLayer(state.userMarker);
      state.userMarker = null;
    }
  }

  function renderGeoResult() {
    if (!state.userLocation || !state.data) return;
    const { lat, lon, label, inferredZone, inferredZoneName, nearestPlace } = state.userLocation;
    $("geoPrompt").classList.add("hidden");
    const box = $("geoResult");
    box.classList.remove("hidden");

    const zoneAlerts = (state.data.alerts || []).filter((a) => (a.zones || []).includes(inferredZone));
    const alertsHtml = zoneAlerts.length
      ? zoneAlerts.map((a) => `
          <div class="alert-card sev-${a.severity}">
            <div class="alert-top">
              <div class="alert-risk">${esc(a.risk)}</div>
              <span class="badge ${badgeClass(a.level)}">${esc(a.level)}</span>
            </div>
            <div class="alert-time">${esc(a.validity)}</div>
          </div>`).join("")
      : `<div class="alert-card sev-0"><div class="alert-top"><div class="alert-risk">Nessuna allerta attiva nella tua zona (${esc(inferredZone)})</div><span class="badge badge-verde">VERDE</span></div></div>`;

    const nearHydro = (state.data.hydro || [])
      .filter((s) => s.lat !== null && s.lon !== null)
      .map((s) => ({ ...s, dist: haversineKm(lat, lon, s.lat, s.lon) }))
      .sort((a, b) => a.dist - b.dist)
      .slice(0, 3);

    const nearPluvio = (state.data.pluvio || [])
      .filter((s) => s.lat !== null && s.lon !== null)
      .map((s) => ({ ...s, dist: haversineKm(lat, lon, s.lat, s.lon) }))
      .sort((a, b) => a.dist - b.dist)
      .slice(0, 3);

    const displayTitle = nearestPlace && label === "Posizione GPS" ? `Vicino a ${nearestPlace}` : label;

    box.innerHTML = `
      <div class="geo-result-head">
        <div class="geo-place">
          <div class="geo-place-title">
            <span>${esc(displayTitle)}</span>
            <span class="zone-pill">Zona ${esc(inferredZone)} · ${esc(inferredZoneName)}</span>
          </div>
          <div class="geo-place-sub mono">${lat.toFixed(4)}° N, ${lon.toFixed(4)}° E · Allerte e stazioni più vicine</div>
        </div>
        <button type="button" class="link-btn" id="geoResetBtn">Cambia posizione</button>
      </div>
      <div class="geo-alerts-box">${alertsHtml}</div>
      <div class="geo-grid">
        <div class="geo-col">
          <h3>Idrometri più vicini</h3>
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
          <h3>Pluviometri più vicini</h3>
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
    box.querySelectorAll("[data-jump-hydro]").forEach((row) => {
      row.addEventListener("click", () => jumpToStation("hydro", row.dataset.jumpHydro));
    });
    box.querySelectorAll("[data-jump-pluvio]").forEach((row) => {
      row.addEventListener("click", () => jumpToStation("pluvio", row.dataset.jumpPluvio));
    });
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
      setTimeout(() => {
        document.querySelector(`[data-hydro-item="${id}"]`)?.scrollIntoView({ behavior: "smooth", block: "center" });
      }, 60);
    } else {
      const s = (state.data.pluvio || []).find((x) => x.id === id);
      if (s && s.province !== "PT") state.pluvioScope = "all";
      state.pluvioQuery = "";
      $("pluvioSearch").value = "";
      state.expandedPluvioId = id;
      syncScopeButtons();
      switchTab("pluvio");
      renderPluvio();
      setTimeout(() => {
        document.querySelector(`[data-pluvio-item="${id}"]`)?.scrollIntoView({ behavior: "smooth", block: "center" });
      }, 60);
    }
  }

  function handleGeolocate() {
    const errBox = $("geoError");
    errBox.classList.add("hidden");
    if (!navigator.geolocation) {
      errBox.textContent = "Il tuo browser non supporta la geolocalizzazione. Scegli il comune dal menu a tendina.";
      errBox.classList.remove("hidden");
      return;
    }
    const btn = $("geoBtn");
    const lbl = $("geoBtnLabel");
    btn.disabled = true;
    lbl.textContent = "Ricerca posizione...";

    navigator.geolocation.getCurrentPosition(
      (pos) => {
        btn.disabled = false;
        lbl.textContent = "Trova la mia posizione";
        setUserLocation(pos.coords.latitude, pos.coords.longitude, "Posizione GPS");
      },
      (err) => {
        btn.disabled = false;
        lbl.textContent = "Trova la mia posizione";
        let msg = "Impossibile rilevare la posizione. Scegli un comune dal menu.";
        if (err.code === 1) msg = "Permesso di geolocalizzazione negato. Puoi comunque scegliere il tuo comune dal menu.";
        if (err.code === 3) msg = "Tempo scaduto nel rilevamento GPS. Riprova o seleziona il comune.";
        errBox.textContent = msg;
        errBox.classList.remove("hidden");
      },
      { enableHighAccuracy: false, timeout: 10000, maximumAge: 180000 }
    );
  }

  // Leaflet Map
  function ensureMap() {
    if (state.map || typeof L === "undefined") return;
    state.map = L.map("cfrMap", { scrollWheelZoom: true }).setView([43.933, 10.917], 11);
    L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      attribution: "&copy; OpenStreetMap",
      maxZoom: 18,
    }).addTo(state.map);
    state.mapMarkersLayer = L.layerGroup().addTo(state.map);
  }

  function updateUserMapMarker() {
    if (!state.map || !state.userLocation) return;
    if (state.userMarker) state.map.removeLayer(state.userMarker);
    state.userMarker = L.circleMarker([state.userLocation.lat, state.userLocation.lon], {
      radius: 9,
      color: "#FCF9F2",
      weight: 3,
      fillColor: "#3D6E7B",
      fillOpacity: 1,
    })
      .addTo(state.map)
      .bindPopup(`<div class="popup-title">${esc(state.userLocation.label)}</div><div class="popup-meta">Zona ${esc(state.userLocation.inferredZone)}</div>`);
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
        const col = mm >= 100 ? "#2E5763" : (mm >= 50 ? "#3D6E7B" : (mm >= 20 ? "#6C99A6" : "#A6C2CA"));
        const marker = L.circleMarker([p.lat, p.lon], {
          radius: p.province === "PT" ? 7 : 5,
          color: "#FCF9F2",
          weight: 1.5,
          fillColor: col,
          fillOpacity: 0.9,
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
        const col = h.severity === 3 ? "#BF5656" : (h.severity === 2 ? "#C9A034" : "#548C6E");
        const marker = L.circleMarker([h.lat, h.lon], {
          radius: h.severity >= 2 ? 9 : (h.isPistoiaArea ? 7.5 : 5.5),
          color: "#2C2620",
          weight: 1.5,
          fillColor: col,
          fillOpacity: 0.95,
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

  // WhatsApp share message builder
  function shareOnWhatsApp() {
    let text = `IdroPistoia Live — Dati CFR Toscana in tempo reale\n${SHARE_URL}`;
    if (state.data) {
      const s = state.data.summary;
      const ptRed = (state.data.hydro || []).filter((h) => h.isPistoiaArea && h.severity === 3);
      const ptYel = (state.data.hydro || []).filter((h) => h.isPistoiaArea && h.severity === 2);
      const lines = [
        `IdroPistoia Live (${state.data.generatedAtRome || ""})`,
        `Allerta max Pistoia: ${s.pistoiaMaxAlert}`,
      ];
      if (ptRed.length) {
        lines.push(`Fiumi sopra soglia 2: ${ptRed.map((h) => `${h.river} ${h.cleanName} (${fmt(h.level)} m)`).join(", ")}`);
      } else if (ptYel.length) {
        lines.push(`Fiumi sopra soglia 1: ${ptYel.slice(0, 3).map((h) => `${h.river} ${h.cleanName} (${fmt(h.level)} m)`).join(", ")}`);
      } else {
        lines.push("Tutti i fiumi di Pistoia sotto soglia.");
      }
      if (s.maxRain24hPt) {
        lines.push(`Pioggia max 24h PT: ${s.maxRain24hPt.name} (${fmt(s.maxRain24hPt.mm, 1)} mm)`);
      }
      lines.push(`Apri la dashboard live con GPS: ${SHARE_URL}`);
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
    if (tab === "map") {
      renderMapMarkers();
    }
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
    $("geoBtn").addEventListener("click", handleGeolocate);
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

    document.querySelectorAll("[data-tab]").forEach((btn) => {
      btn.addEventListener("click", () => switchTab(btn.dataset.tab));
    });

    document.querySelectorAll("[data-hydro-scope]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.hydroScope = btn.dataset.hydroScope;
        syncScopeButtons();
        renderHydro();
      });
    });

    document.querySelectorAll("[data-hydro-filter]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.hydroFilter = btn.dataset.hydroFilter;
        syncScopeButtons();
        renderHydro();
      });
    });

    $("hydroSearch").addEventListener("input", (e) => {
      state.hydroQuery = e.target.value;
      renderHydro();
    });

    document.querySelectorAll("[data-pluvio-scope]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.pluvioScope = btn.dataset.pluvioScope;
        syncScopeButtons();
        renderPluvio();
      });
    });

    document.querySelectorAll("[data-pluvio-metric]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.pluvioMetric = btn.dataset.pluvioMetric;
        document.querySelectorAll("[data-pluvio-metric]").forEach((b) => b.classList.toggle("active", b === btn));
        renderPluvio();
      });
    });

    $("pluvioSearch").addEventListener("input", (e) => {
      state.pluvioQuery = e.target.value;
      renderPluvio();
    });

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

    document.querySelectorAll("[data-map-layer]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.mapLayer = btn.dataset.mapLayer;
        document.querySelectorAll("[data-map-layer]").forEach((b) => {
          const on = b === btn;
          b.classList.toggle("active", on);
          b.setAttribute("aria-pressed", String(on));
        });
        renderMapMarkers();
      });
    });

    $("mapCenterPtBtn").addEventListener("click", () => {
      if (state.map) state.map.setView([43.933, 10.917], 11);
    });
  }

  initComuniDropdown();
  bindEvents();
  loadData(false);
  setInterval(() => {
    if (!document.hidden) loadData(false);
  }, AUTO_REFRESH_MS);
})();
