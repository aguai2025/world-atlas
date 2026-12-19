/**
 * js/geo_dynamics.js
 * 階段四：地理動態機制控制器
 * 支援三大動態圖層（整合至「自然地理」模式，支援 3D 地球 / 2D 平面切換）：
 *  1. 冷暖洋流（動態虛線＋離屏 Canvas SDF 方向箭頭，±180° 換日線分段防拉線，懸停／點擊顯示氣候影響）
 *  2. 季節季風與西北太平洋典型颱風路徑（連動 4/7/10/1 月季節選擇器，任意基礎地理子圖層皆可開啟）
 *  3. 行星風帶與氣壓帶隨季節移動（教學簡化示意，含「看地中海夏乾冬雨原理」鏡頭飛越與對照卡）
 */

const DASH_ARRAY_SEQUENCE = [
  [0, 4, 3],
  [0.5, 4, 2.5],
  [1, 4, 2],
  [1.5, 4, 1.5],
  [2, 4, 1],
  [2.5, 4, 0.5],
  [3, 4, 0],
  [0, 0.5, 3, 3.5],
  [0, 1, 3, 3],
  [0, 1.5, 3, 2.5],
  [0, 2, 3, 2],
  [0, 2.5, 3, 1.5],
  [0, 3, 3, 1],
  [0, 3.5, 3, 0.5],
];

const ALL_DYNAMIC_LAYER_IDS = [
  "geo-dyn-belts-fill",
  "geo-dyn-belts-border",
  "geo-dyn-belts-wind-line",
  "geo-dyn-belts-wind-arrows",
  "geo-dyn-currents-glow",
  "geo-dyn-currents-base",
  "geo-dyn-currents-dash",
  "geo-dyn-currents-arrows",
  "geo-dyn-currents-hit",
  "geo-dyn-monsoon-glow",
  "geo-dyn-monsoon-dash",
  "geo-dyn-monsoon-arrows",
  "geo-dyn-monsoon-hit",
  "geo-dyn-typhoon-glow",
  "geo-dyn-typhoon-dash",
  "geo-dyn-typhoon-arrows",
  "geo-dyn-typhoon-hit",
  "geo-dyn-typhoon-icons",
];

function escapeHtml(str) {
  return String(str)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function clampLat(lat) {
  return Math.max(-82, Math.min(82, lat));
}

/**
 * 依經度 10° 加密產生緯度色帶多邊形，確保 3D 地球貼合球面且 2D 平面無換日線異常
 */
function buildLatBandPolygon(minLat, maxLat, step = 10) {
  const latLo = clampLat(minLat);
  const latHi = clampLat(maxLat);
  const ring = [];
  for (let lon = -179.5; lon <= 179.5; lon += step) {
    ring.push([Number(lon.toFixed(2)), latLo]);
  }
  if (ring[ring.length - 1][0] < 179.5) ring.push([179.5, latLo]);
  for (let lon = 179.5; lon >= -179.5; lon -= step) {
    ring.push([Number(lon.toFixed(2)), latHi]);
  }
  if (ring[ring.length - 1][0] > -179.5) ring.push([-179.5, latHi]);
  ring.push(ring[0]);
  return [ring];
}

/**
 * 依風帶方向產生多段均勻分布的風向示意線（避開 ±180° 換日線）
 */
function buildWindStreamFeatures(streams, shiftDeg) {
  const features = [];
  const lonSpans = [
    [-168, -112],
    [-96, -42],
    [-28, 26],
    [40, 96],
    [110, 166],
  ];

  for (const s of streams) {
    const centerLat = clampLat(s.baseLat + shiftDeg);
    const latDelta = 4.2;
    for (let idx = 0; idx < lonSpans.length; idx++) {
      const [lonA, lonB] = lonSpans[idx];
      const midLon = (lonA + lonB) / 2;
      let coords;
      if (s.direction === "ne_to_sw") {
        // 東北信風：東偏北 → 西偏南
        coords = [
          [lonB, clampLat(centerLat + latDelta)],
          [midLon, centerLat],
          [lonA, clampLat(centerLat - latDelta)],
        ];
      } else if (s.direction === "se_to_nw") {
        // 東南信風：東偏南 → 西偏北
        coords = [
          [lonB, clampLat(centerLat - latDelta)],
          [midLon, centerLat],
          [lonA, clampLat(centerLat + latDelta)],
        ];
      } else if (s.direction === "sw_to_ne") {
        // 北半球盛行西風：西偏南 → 東偏北
        coords = [
          [lonA, clampLat(centerLat - latDelta)],
          [midLon, centerLat],
          [lonB, clampLat(centerLat + latDelta)],
        ];
      } else {
        // 南半球盛行西風：西偏北 → 東偏南
        coords = [
          [lonA, clampLat(centerLat + latDelta)],
          [midLon, centerLat],
          [lonB, clampLat(centerLat - latDelta)],
        ];
      }
      features.push({
        type: "Feature",
        properties: {
          id: `${s.id}_${idx}`,
          labelZh: s.labelZh,
          color: s.color,
        },
        geometry: {
          type: "LineString",
          coordinates: coords,
        },
      });
    }
  }
  return { type: "FeatureCollection", features };
}

/**
 * 沿折線依比例 t ∈ [0, 1] 內插座標（用於颱風動態圖示）
 */
function interpolateAlongLine(coords, t) {
  if (!coords || coords.length === 0) return [130, 20];
  if (coords.length === 1) return coords[0];

  const segLengths = [];
  let total = 0;
  for (let i = 0; i < coords.length - 1; i++) {
    const dx = coords[i + 1][0] - coords[i][0];
    const dy = coords[i + 1][1] - coords[i][1];
    const len = Math.hypot(dx, dy);
    segLengths.push(len);
    total += len;
  }
  if (total === 0) return coords[0];

  let target = Math.max(0, Math.min(1, t)) * total;
  for (let i = 0; i < segLengths.length; i++) {
    if (target <= segLengths[i] || i === segLengths.length - 1) {
      const f = segLengths[i] > 0 ? target / segLengths[i] : 0;
      return [
        coords[i][0] + (coords[i + 1][0] - coords[i][0]) * f,
        coords[i][1] + (coords[i + 1][1] - coords[i][1]) * f,
      ];
    }
    target -= segLengths[i];
  }
  return coords[coords.length - 1];
}

export class GeoDynamicsController {
  constructor(map, geographyController) {
    this.map = map;
    this.geo = geographyController;

    this.data = null;
    this.initialized = false;
    this.layersReady = false;
    this.isVisible = false;

    // Feature toggles
    this.currentsEnabled = false;
    this.monsoonEnabled = false;
    this.windBeltsEnabled = false;

    // Runtime visual state
    this.activePopup = null;
    this.beltMarkers = [];
    this.animFrameId = null;
    this.animStep = 0;
    this.lastDashTime = 0;
    this.typhoonPhase = 0;
    this.lastFrameTime = 0;

    // DOM containers (mounted inside #panel-geography-content by GeographyController)
    this.controlsContainer = null;
    this.legendContainer = null;
    this.chkCurrents = null;
    this.chkMonsoon = null;
    this.chkWindBelts = null;
    this.btnMedGuide = null;
    this.monsoonStatusEl = null;
    this.windBeltsStatusEl = null;
  }

  async init(controlsContainer, legendContainer) {
    if (this.initialized) return;
    this.initialized = true;
    this.controlsContainer = controlsContainer;
    this.legendContainer = legendContainer;

    this._renderControlsUI();

    try {
      const resp = await fetch("./data/geo_dynamics.json");
      if (!resp.ok) throw new Error(`geo_dynamics.json HTTP ${resp.status}`);
      this.data = await resp.json();
    } catch (err) {
      console.error("GeoDynamicsController load error:", err);
      return;
    }

    this._registerCanvasIcons();
    this._setupMapLayers();
    this._bindMapClickEvents();
    this._renderLegend();
    this._updateStatusBadges();
    this._syncAllLayers();
  }

  needsSeasonSelector() {
    return this.monsoonEnabled || this.windBeltsEnabled;
  }

  // =========================================================================
  // Offscreen Canvas SDF Icons (no external glyphs required)
  // =========================================================================
  _registerCanvasIcons() {
    // 1. Directional chevron arrow (SDF)
    if (!this.map.hasImage("geo-dyn-arrow")) {
      const size = 24;
      const canvas = document.createElement("canvas");
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext("2d");
      ctx.clearRect(0, 0, size, size);
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 3.2;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.beginPath();
      ctx.moveTo(7, 5);
      ctx.lineTo(17, 12);
      ctx.lineTo(7, 19);
      ctx.stroke();

      const imgData = ctx.getImageData(0, 0, size, size);
      this.map.addImage(
        "geo-dyn-arrow",
        { width: size, height: size, data: new Uint8Array(imgData.data.buffer) },
        { sdf: true }
      );
    }

    // 2. Tropical cyclone / typhoon spiral symbol (SDF)
    if (!this.map.hasImage("geo-typhoon-icon")) {
      const size = 36;
      const canvas = document.createElement("canvas");
      canvas.width = size;
      canvas.height = size;
      const ctx = canvas.getContext("2d");
      ctx.clearRect(0, 0, size, size);
      ctx.strokeStyle = "#ffffff";
      ctx.fillStyle = "#ffffff";
      ctx.lineCap = "round";

      const cx = size / 2;
      const cy = size / 2;

      // Center ring (eye)
      ctx.lineWidth = 3.0;
      ctx.beginPath();
      ctx.arc(cx, cy, 5.2, 0, Math.PI * 2);
      ctx.stroke();

      // Two curved cyclone arms (NH counterclockwise spiral)
      ctx.lineWidth = 3.2;
      ctx.beginPath();
      ctx.arc(cx + 2.5, cy - 2.0, 9.5, -Math.PI * 0.85, Math.PI * 0.15);
      ctx.stroke();

      ctx.beginPath();
      ctx.arc(cx - 2.5, cy + 2.0, 9.5, Math.PI * 0.15, Math.PI * 1.15);
      ctx.stroke();

      const imgData = ctx.getImageData(0, 0, size, size);
      this.map.addImage(
        "geo-typhoon-icon",
        { width: size, height: size, data: new Uint8Array(imgData.data.buffer) },
        { sdf: true }
      );
    }
  }

  // =========================================================================
  // UI Rendering & Control Binding
  // =========================================================================
  _renderControlsUI() {
    if (!this.controlsContainer) return;
    this.controlsContainer.innerHTML = `
      <div class="section-label">地理動態機制（階段四）</div>
      <div class="geo-dyn-stack">
        <label class="geo-switch-row geo-switch-currents" for="toggle-geo-currents">
          <span class="geo-switch-text">
            冷暖洋流（動態箭頭）
            <small class="geo-switch-sub">紅暖流／藍寒流，懸停或點擊看沿岸氣候影響</small>
          </span>
          <span class="geo-switch">
            <input type="checkbox" id="toggle-geo-currents" class="geo-switch-input" />
            <span class="geo-switch-slider" aria-hidden="true"></span>
          </span>
        </label>

        <div class="geo-dyn-card">
          <label class="geo-switch-row geo-switch-monsoon" for="toggle-geo-monsoon">
            <span class="geo-switch-text">
              季節季風與典型颱風路徑
              <small class="geo-switch-sub">連動 4／7／10／1 月季節選擇器</small>
            </span>
            <span class="geo-switch">
              <input type="checkbox" id="toggle-geo-monsoon" class="geo-switch-input" />
              <span class="geo-switch-slider" aria-hidden="true"></span>
            </span>
          </label>
          <div id="geo-monsoon-status" class="geo-dyn-note hidden"></div>
        </div>

        <div class="geo-dyn-card">
          <label class="geo-switch-row geo-switch-winds" for="toggle-geo-windbelts">
            <span class="geo-switch-text">
              行星風帶與氣壓帶（教學示意）
              <small class="geo-switch-sub">夏北移／冬南移，隨季節偏移 ±7°</small>
            </span>
            <span class="geo-switch">
              <input type="checkbox" id="toggle-geo-windbelts" class="geo-switch-input" />
              <span class="geo-switch-slider" aria-hidden="true"></span>
            </span>
          </label>
          <div id="geo-windbelts-status" class="geo-dyn-note hidden"></div>
          <button type="button" id="btn-mediterranean-guide" class="geo-med-btn">
            <span>☀</span>
            <span>看地中海夏乾冬雨原理</span>
          </button>
        </div>
      </div>
    `;

    this.chkCurrents = document.getElementById("toggle-geo-currents");
    this.chkMonsoon = document.getElementById("toggle-geo-monsoon");
    this.chkWindBelts = document.getElementById("toggle-geo-windbelts");
    this.btnMedGuide = document.getElementById("btn-mediterranean-guide");
    this.monsoonStatusEl = document.getElementById("geo-monsoon-status");
    this.windBeltsStatusEl = document.getElementById("geo-windbelts-status");

    if (this.chkCurrents) {
      this.chkCurrents.addEventListener("change", () => {
        this.setCurrentsEnabled(this.chkCurrents.checked);
      });
    }
    if (this.chkMonsoon) {
      this.chkMonsoon.addEventListener("change", () => {
        this.setMonsoonEnabled(this.chkMonsoon.checked);
      });
    }
    if (this.chkWindBelts) {
      this.chkWindBelts.addEventListener("change", () => {
        this.setWindBeltsEnabled(this.chkWindBelts.checked);
      });
    }
    if (this.btnMedGuide) {
      this.btnMedGuide.addEventListener("click", () => {
        this.showMediterraneanGuide();
      });
    }
  }

  // =========================================================================
  // Map Sources & Layers Setup
  // =========================================================================
  _setupMapLayers() {
    if (this.layersReady || !this.data) return;
    this.layersReady = true;

    // 1. Planetary Wind & Pressure Belts
    this.map.addSource("geo-dyn-belts-fill-src", {
      type: "geojson",
      data: { type: "FeatureCollection", features: [] },
    });
    this.map.addLayer({
      id: "geo-dyn-belts-fill",
      type: "fill",
      source: "geo-dyn-belts-fill-src",
      layout: { visibility: "none" },
      paint: {
        "fill-color": ["get", "fillColor"],
        "fill-opacity": ["get", "fillOpacity"],
      },
    });
    this.map.addLayer({
      id: "geo-dyn-belts-border",
      type: "line",
      source: "geo-dyn-belts-fill-src",
      layout: { visibility: "none" },
      paint: {
        "line-color": ["get", "borderColor"],
        "line-width": 1.1,
        "line-dasharray": [4, 3],
        "line-opacity": 0.65,
      },
    });

    this.map.addSource("geo-dyn-belts-wind-src", {
      type: "geojson",
      data: { type: "FeatureCollection", features: [] },
    });
    this.map.addLayer({
      id: "geo-dyn-belts-wind-line",
      type: "line",
      source: "geo-dyn-belts-wind-src",
      layout: { visibility: "none", "line-cap": "round" },
      paint: {
        "line-color": ["get", "color"],
        "line-width": 1.4,
        "line-dasharray": [3, 3],
        "line-opacity": 0.58,
      },
    });
    this.map.addLayer({
      id: "geo-dyn-belts-wind-arrows",
      type: "symbol",
      source: "geo-dyn-belts-wind-src",
      layout: {
        visibility: "none",
        "symbol-placement": "line",
        "symbol-spacing": 115,
        "icon-image": "geo-dyn-arrow",
        "icon-size": 0.58,
        "icon-rotation-alignment": "map",
        "icon-allow-overlap": true,
        "icon-ignore-placement": true,
      },
      paint: {
        "icon-color": ["get", "color"],
        "icon-halo-color": "#060e1c",
        "icon-halo-width": 1.2,
        "icon-opacity": 0.9,
      },
    });

    // 2. Ocean Currents (Warm = Red, Cold = Blue)
    this.map.addSource("geo-dyn-currents-src", {
      type: "geojson",
      data: this._buildCurrentsGeoJSON(),
    });
    this.map.addLayer({
      id: "geo-dyn-currents-glow",
      type: "line",
      source: "geo-dyn-currents-src",
      layout: { visibility: "none", "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": ["get", "color"],
        "line-width": 6.5,
        "line-opacity": 0.22,
      },
    });
    this.map.addLayer({
      id: "geo-dyn-currents-base",
      type: "line",
      source: "geo-dyn-currents-src",
      layout: { visibility: "none", "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": ["get", "color"],
        "line-width": 2.0,
        "line-opacity": 0.36,
      },
    });
    this.map.addLayer({
      id: "geo-dyn-currents-dash",
      type: "line",
      source: "geo-dyn-currents-src",
      layout: { visibility: "none", "line-cap": "butt", "line-join": "round" },
      paint: {
        "line-color": ["get", "color"],
        "line-width": 3.0,
        "line-opacity": 0.95,
        "line-dasharray": DASH_ARRAY_SEQUENCE[0],
      },
    });
    this.map.addLayer({
      id: "geo-dyn-currents-arrows",
      type: "symbol",
      source: "geo-dyn-currents-src",
      layout: {
        visibility: "none",
        "symbol-placement": "line",
        "symbol-spacing": 88,
        "icon-image": "geo-dyn-arrow",
        "icon-size": 0.62,
        "icon-rotation-alignment": "map",
        "icon-allow-overlap": true,
        "icon-ignore-placement": true,
      },
      paint: {
        "icon-color": ["get", "color"],
        "icon-halo-color": "#060e1c",
        "icon-halo-width": 1.3,
        "icon-opacity": 0.96,
      },
    });
    this.map.addLayer({
      id: "geo-dyn-currents-hit",
      type: "line",
      source: "geo-dyn-currents-src",
      layout: { visibility: "none", "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": "#ffffff",
        "line-width": 16,
        "line-opacity": 0,
      },
    });

    // 3. Seasonal Monsoons
    this.map.addSource("geo-dyn-monsoon-src", {
      type: "geojson",
      data: { type: "FeatureCollection", features: [] },
    });
    this.map.addLayer({
      id: "geo-dyn-monsoon-glow",
      type: "line",
      source: "geo-dyn-monsoon-src",
      layout: { visibility: "none", "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": ["get", "color"],
        "line-width": 7.5,
        "line-opacity": 0.24,
      },
    });
    this.map.addLayer({
      id: "geo-dyn-monsoon-dash",
      type: "line",
      source: "geo-dyn-monsoon-src",
      layout: { visibility: "none", "line-cap": "butt", "line-join": "round" },
      paint: {
        "line-color": ["get", "color"],
        "line-width": 3.4,
        "line-opacity": 0.94,
        "line-dasharray": DASH_ARRAY_SEQUENCE[0],
      },
    });
    this.map.addLayer({
      id: "geo-dyn-monsoon-arrows",
      type: "symbol",
      source: "geo-dyn-monsoon-src",
      layout: {
        visibility: "none",
        "symbol-placement": "line",
        "symbol-spacing": 72,
        "icon-image": "geo-dyn-arrow",
        "icon-size": 0.72,
        "icon-rotation-alignment": "map",
        "icon-allow-overlap": true,
        "icon-ignore-placement": true,
      },
      paint: {
        "icon-color": ["get", "color"],
        "icon-halo-color": "#060e1c",
        "icon-halo-width": 1.4,
        "icon-opacity": 0.96,
      },
    });
    this.map.addLayer({
      id: "geo-dyn-monsoon-hit",
      type: "line",
      source: "geo-dyn-monsoon-src",
      layout: { visibility: "none", "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": "#ffffff",
        "line-width": 18,
        "line-opacity": 0,
      },
    });

    // 4. Typical WNP Typhoon Tracks (Summer only)
    this.map.addSource("geo-dyn-typhoon-src", {
      type: "geojson",
      data: this._buildTyphoonTracksGeoJSON(),
    });
    this.map.addLayer({
      id: "geo-dyn-typhoon-glow",
      type: "line",
      source: "geo-dyn-typhoon-src",
      layout: { visibility: "none", "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": ["get", "color"],
        "line-width": 6.5,
        "line-opacity": 0.25,
      },
    });
    this.map.addLayer({
      id: "geo-dyn-typhoon-dash",
      type: "line",
      source: "geo-dyn-typhoon-src",
      layout: { visibility: "none", "line-cap": "butt", "line-join": "round" },
      paint: {
        "line-color": ["get", "color"],
        "line-width": 2.8,
        "line-opacity": 0.95,
        "line-dasharray": DASH_ARRAY_SEQUENCE[0],
      },
    });
    this.map.addLayer({
      id: "geo-dyn-typhoon-arrows",
      type: "symbol",
      source: "geo-dyn-typhoon-src",
      layout: {
        visibility: "none",
        "symbol-placement": "line",
        "symbol-spacing": 84,
        "icon-image": "geo-dyn-arrow",
        "icon-size": 0.56,
        "icon-rotation-alignment": "map",
        "icon-allow-overlap": true,
        "icon-ignore-placement": true,
      },
      paint: {
        "icon-color": ["get", "color"],
        "icon-halo-color": "#060e1c",
        "icon-halo-width": 1.2,
        "icon-opacity": 0.95,
      },
    });
    this.map.addLayer({
      id: "geo-dyn-typhoon-hit",
      type: "line",
      source: "geo-dyn-typhoon-src",
      layout: { visibility: "none", "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": "#ffffff",
        "line-width": 16,
        "line-opacity": 0,
      },
    });

    this.map.addSource("geo-dyn-typhoon-icons-src", {
      type: "geojson",
      data: this._buildTyphoonIconsGeoJSON(0),
    });
    this.map.addLayer({
      id: "geo-dyn-typhoon-icons",
      type: "symbol",
      source: "geo-dyn-typhoon-icons-src",
      layout: {
        visibility: "none",
        "icon-image": "geo-typhoon-icon",
        "icon-size": 0.72,
        "icon-rotate": ["get", "spin"],
        "icon-rotation-alignment": "viewport",
        "icon-allow-overlap": true,
        "icon-ignore-placement": true,
      },
      paint: {
        "icon-color": ["get", "color"],
        "icon-halo-color": "#050b16",
        "icon-halo-width": 1.8,
        "icon-opacity": 0.98,
      },
    });

    // Build initial season-dependent sources & belt markers
    this._updateMonsoonData();
    this._updateWindBeltsData();
  }

  _buildCurrentsGeoJSON() {
    const features = [];
    for (const c of this.data?.currents || []) {
      const isWarm = c.type === "warm";
      const color = isWarm ? "#f43f5e" : "#38bdf8";
      for (const seg of c.segments || []) {
        features.push({
          type: "Feature",
          properties: {
            id: c.id,
            nameZh: c.nameZh,
            nameEn: c.nameEn,
            type: c.type,
            typeZh: isWarm ? "暖流" : "寒流",
            ocean: c.ocean,
            impactZh: c.impactZh,
            color,
          },
          geometry: {
            type: "LineString",
            coordinates: seg,
          },
        });
      }
    }
    return { type: "FeatureCollection", features };
  }

  _buildTyphoonTracksGeoJSON() {
    const features = [];
    const disclaimer = this.data?.typhoons?.disclaimerZh || "氣候統計典型路徑示意，非即時氣象預報";
    for (const t of this.data?.typhoons?.tracks || []) {
      features.push({
        type: "Feature",
        properties: {
          id: t.id,
          nameZh: t.nameZh,
          descZh: t.descZh,
          color: t.color,
          disclaimer,
        },
        geometry: {
          type: "LineString",
          coordinates: t.coords,
        },
      });
    }
    return { type: "FeatureCollection", features };
  }

  _buildTyphoonIconsGeoJSON(phase) {
    const tracks = this.data?.typhoons?.tracks || [];
    const features = tracks.map((t, idx) => {
      const progress = (phase + idx * 0.33) % 1;
      const coord = interpolateAlongLine(t.coords, progress);
      const spin = -((phase * 720 + idx * 120) % 360);
      return {
        type: "Feature",
        properties: {
          id: t.id,
          nameZh: t.nameZh,
          color: t.color,
          spin,
        },
        geometry: {
          type: "Point",
          coordinates: coord,
        },
      };
    });
    return { type: "FeatureCollection", features };
  }

  _updateMonsoonData() {
    if (!this.layersReady || !this.data) return;
    const season = this.geo.activeSeason || "summer";
    const mData = this.data.monsoons?.[season] || this.data.monsoons?.summer;
    if (!mData) return;

    const isTransition = season === "spring" || season === "autumn";
    const features = (mData.arrows || []).map((a) => ({
      type: "Feature",
      properties: {
        id: a.id,
        region: a.region,
        descZh: a.descZh,
        seasonLabel: mData.labelZh,
        color: mData.color,
        isTransition,
      },
      geometry: {
        type: "LineString",
        coordinates: a.coords,
      },
    }));

    const src = this.map.getSource("geo-dyn-monsoon-src");
    if (src) {
      src.setData({ type: "FeatureCollection", features });
    }

    // Fade monsoon arrows in spring/autumn transition seasons
    if (this.map.getLayer("geo-dyn-monsoon-glow")) {
      this.map.setPaintProperty("geo-dyn-monsoon-glow", "line-opacity", isTransition ? 0.1 : 0.24);
    }
    if (this.map.getLayer("geo-dyn-monsoon-dash")) {
      this.map.setPaintProperty("geo-dyn-monsoon-dash", "line-opacity", isTransition ? 0.48 : 0.94);
      this.map.setPaintProperty("geo-dyn-monsoon-dash", "line-width", isTransition ? 2.4 : 3.4);
    }
    if (this.map.getLayer("geo-dyn-monsoon-arrows")) {
      this.map.setPaintProperty("geo-dyn-monsoon-arrows", "icon-opacity", isTransition ? 0.55 : 0.96);
    }
  }

  _updateWindBeltsData() {
    if (!this.layersReady || !this.data) return;
    const season = this.geo.activeSeason || "summer";
    const wb = this.data.windBelts;
    if (!wb) return;
    const shift = wb.seasonShiftDeg?.[season] ?? 0;

    const bandFeatures = (wb.bands || []).map((b) => {
      const minLat = clampLat(b.baseMinLat + shift);
      const maxLat = clampLat(b.baseMaxLat + shift);
      return {
        type: "Feature",
        properties: {
          id: b.id,
          nameZh: b.nameZh,
          shortZh: b.shortZh,
          fillColor: b.fillColor,
          fillOpacity: b.fillOpacity,
          borderColor: b.borderColor,
          descZh: b.descZh,
          shiftDeg: shift,
          latRange: `${Math.round(minLat)}° ～ ${Math.round(maxLat)}°`,
        },
        geometry: {
          type: "Polygon",
          coordinates: buildLatBandPolygon(minLat, maxLat, 10),
        },
      };
    });

    const fillSrc = this.map.getSource("geo-dyn-belts-fill-src");
    if (fillSrc) {
      fillSrc.setData({ type: "FeatureCollection", features: bandFeatures });
    }

    const windSrc = this.map.getSource("geo-dyn-belts-wind-src");
    if (windSrc) {
      windSrc.setData(buildWindStreamFeatures(wb.windStreams || [], shift));
    }

    this._syncBeltMarkers(shift);
  }

  _syncBeltMarkers(shift) {
    // Clear existing markers first
    for (const m of this.beltMarkers) {
      m.remove();
    }
    this.beltMarkers = [];

    if (!this.data?.windBelts?.bands) return;

    const labelLon = 15.5; // Centered on Europe/Mediterranean/Africa meridian
    const show = this.isVisible && this.windBeltsEnabled;

    for (const b of this.data.windBelts.bands) {
      const centerLat = clampLat((b.baseMinLat + b.baseMaxLat) / 2 + shift);
      const el = document.createElement("div");
      el.className = `geo-belt-pill belt-${b.id}`;
      el.style.borderColor = b.borderColor;
      el.innerHTML = `<span class="geo-belt-dot" style="background:${b.fillColor}"></span><span>${escapeHtml(b.shortZh)}</span>`;
      el.style.display = show ? "" : "none";

      const marker = new maplibregl.Marker({ element: el, anchor: "center" })
        .setLngLat([labelLon, centerLat])
        .addTo(this.map);
      this.beltMarkers.push(marker);
    }
  }

  _setBeltMarkersVisible(visible) {
    const show = this.isVisible && visible;
    for (const m of this.beltMarkers) {
      m.getElement().style.display = show ? "" : "none";
    }
  }

  // =========================================================================
  // Public State Control Methods
  // =========================================================================
  setVisible(visible) {
    this.isVisible = Boolean(visible);
    if (!this.isVisible) {
      this._closePopup();
      this._stopAnimation();
      this._hideAllLayers();
      this._setBeltMarkersVisible(false);
      return;
    }
    this._syncAllLayers();
  }

  onSeasonChange() {
    this._updateMonsoonData();
    this._updateWindBeltsData();
    this._updateStatusBadges();
    this._renderLegend();
    this._syncAllLayers();
  }

  setCurrentsEnabled(enabled) {
    this.currentsEnabled = Boolean(enabled);
    if (this.chkCurrents) this.chkCurrents.checked = this.currentsEnabled;
    this._renderLegend();
    this._syncAllLayers();
  }

  setMonsoonEnabled(enabled) {
    this.monsoonEnabled = Boolean(enabled);
    if (this.chkMonsoon) this.chkMonsoon.checked = this.monsoonEnabled;
    if (this.geo && typeof this.geo.syncSeasonBarVisibility === "function") {
      this.geo.syncSeasonBarVisibility();
    }
    this._updateStatusBadges();
    this._renderLegend();
    this._syncAllLayers();
  }

  setWindBeltsEnabled(enabled) {
    this.windBeltsEnabled = Boolean(enabled);
    if (this.chkWindBelts) this.chkWindBelts.checked = this.windBeltsEnabled;
    if (this.geo && typeof this.geo.syncSeasonBarVisibility === "function") {
      this.geo.syncSeasonBarVisibility();
    }
    this._updateStatusBadges();
    this._renderLegend();
    this._syncAllLayers();
  }

  _syncAllLayers() {
    if (!this.layersReady) return;
    const setVis = (id, show) => {
      if (this.map.getLayer(id)) {
        this.map.setLayoutProperty(id, "visibility", show ? "visible" : "none");
      }
    };

    const showCurrents = this.isVisible && this.currentsEnabled;
    setVis("geo-dyn-currents-glow", showCurrents);
    setVis("geo-dyn-currents-base", showCurrents);
    setVis("geo-dyn-currents-dash", showCurrents);
    setVis("geo-dyn-currents-arrows", showCurrents);
    setVis("geo-dyn-currents-hit", showCurrents);

    const showMonsoon = this.isVisible && this.monsoonEnabled;
    setVis("geo-dyn-monsoon-glow", showMonsoon);
    setVis("geo-dyn-monsoon-dash", showMonsoon);
    setVis("geo-dyn-monsoon-arrows", showMonsoon);
    setVis("geo-dyn-monsoon-hit", showMonsoon);

    const showTyphoons = showMonsoon && this.geo.activeSeason === "summer";
    setVis("geo-dyn-typhoon-glow", showTyphoons);
    setVis("geo-dyn-typhoon-dash", showTyphoons);
    setVis("geo-dyn-typhoon-arrows", showTyphoons);
    setVis("geo-dyn-typhoon-hit", showTyphoons);
    setVis("geo-dyn-typhoon-icons", showTyphoons);

    const showBelts = this.isVisible && this.windBeltsEnabled;
    setVis("geo-dyn-belts-fill", showBelts);
    setVis("geo-dyn-belts-border", showBelts);
    setVis("geo-dyn-belts-wind-line", showBelts);
    setVis("geo-dyn-belts-wind-arrows", showBelts);
    this._setBeltMarkersVisible(showBelts);

    if (showCurrents || showMonsoon) {
      this._startAnimation();
    } else {
      this._stopAnimation();
    }
  }

  _hideAllLayers() {
    for (const id of ALL_DYNAMIC_LAYER_IDS) {
      if (this.map.getLayer(id)) {
        this.map.setLayoutProperty(id, "visibility", "none");
      }
    }
  }

  // =========================================================================
  // Animation Loop (Dash Flow + Typhoon Icon Glide/Spin)
  // =========================================================================
  _startAnimation() {
    if (this.animFrameId !== null) return;
    this.lastFrameTime = performance.now();
    this.lastDashTime = this.lastFrameTime;

    const tick = (now) => {
      if (!this.isVisible || (!this.currentsEnabled && !this.monsoonEnabled)) {
        this.animFrameId = null;
        return;
      }

      const dt = Math.min(0.1, (now - this.lastFrameTime) / 1000);
      this.lastFrameTime = now;

      // Update flowing dasharray (~12 fps)
      if (now - this.lastDashTime >= 85) {
        this.lastDashTime = now;
        this.animStep = (this.animStep + 1) % DASH_ARRAY_SEQUENCE.length;
        const dash = DASH_ARRAY_SEQUENCE[this.animStep];
        if (this.currentsEnabled && this.map.getLayer("geo-dyn-currents-dash")) {
          this.map.setPaintProperty("geo-dyn-currents-dash", "line-dasharray", dash);
        }
        if (this.monsoonEnabled && this.map.getLayer("geo-dyn-monsoon-dash")) {
          this.map.setPaintProperty("geo-dyn-monsoon-dash", "line-dasharray", dash);
        }
        if (this.monsoonEnabled && this.geo.activeSeason === "summer" && this.map.getLayer("geo-dyn-typhoon-dash")) {
          this.map.setPaintProperty("geo-dyn-typhoon-dash", "line-dasharray", dash);
        }
      }

      // Smoothly move & spin typhoon spiral icons along the 3 WNP tracks in summer
      if (this.monsoonEnabled && this.geo.activeSeason === "summer") {
        this.typhoonPhase = (this.typhoonPhase + dt * 0.14) % 1;
        const iconSrc = this.map.getSource("geo-dyn-typhoon-icons-src");
        if (iconSrc) {
          iconSrc.setData(this._buildTyphoonIconsGeoJSON(this.typhoonPhase));
        }
      }

      this.animFrameId = requestAnimationFrame(tick);
    };

    this.animFrameId = requestAnimationFrame(tick);
  }

  _stopAnimation() {
    if (this.animFrameId !== null) {
      cancelAnimationFrame(this.animFrameId);
      this.animFrameId = null;
    }
  }

  // =========================================================================
  // Hover Inspection & Click Cards
  // =========================================================================
  inspectHover(e) {
    if (!this.isVisible || !this.layersReady) return null;

    const bbox = [
      [e.point.x - 6, e.point.y - 6],
      [e.point.x + 6, e.point.y + 6],
    ];

    // Priority 1: Ocean Currents
    if (this.currentsEnabled && this.map.getLayer("geo-dyn-currents-hit")) {
      const hits = this.map.queryRenderedFeatures(bbox, { layers: ["geo-dyn-currents-hit"] });
      if (hits.length > 0) {
        const p = hits[0].properties;
        this.map.getCanvas().style.cursor = "pointer";
        return {
          color: p.color,
          title: `${p.nameZh}（${p.typeZh}）`,
          metaLines: [`${p.nameEn} ｜ ${p.ocean}`, p.impactZh],
          readoutMeta: `${p.typeZh} ｜ ${p.nameEn} ｜ ${p.ocean}`,
          readoutDesc: p.impactZh,
        };
      }
    }

    // Priority 2: Typhoon Tracks (Summer)
    if (this.monsoonEnabled && this.geo.activeSeason === "summer" && this.map.getLayer("geo-dyn-typhoon-hit")) {
      const hits = this.map.queryRenderedFeatures(bbox, { layers: ["geo-dyn-typhoon-hit"] });
      if (hits.length > 0) {
        const p = hits[0].properties;
        this.map.getCanvas().style.cursor = "pointer";
        return {
          color: p.color,
          title: p.nameZh,
          metaLines: [p.descZh, `※ ${p.disclaimer}`],
          readoutMeta: "西北太平洋夏季典型颱風路徑",
          readoutDesc: `${p.descZh}（${p.disclaimer}）`,
        };
      }
    }

    // Priority 3: Monsoon Arrows
    if (this.monsoonEnabled && this.map.getLayer("geo-dyn-monsoon-hit")) {
      const hits = this.map.queryRenderedFeatures(bbox, { layers: ["geo-dyn-monsoon-hit"] });
      if (hits.length > 0) {
        const p = hits[0].properties;
        this.map.getCanvas().style.cursor = "pointer";
        return {
          color: p.color,
          title: `${p.region}（${p.seasonLabel}）`,
          metaLines: [p.descZh],
          readoutMeta: `${p.seasonLabel} ｜ 季風風向示意`,
          readoutDesc: p.descZh,
        };
      }
    }

    this.map.getCanvas().style.cursor = "";
    return null;
  }

  _bindMapClickEvents() {
    this.map.on("click", (e) => {
      if (!this.isVisible || !this.layersReady) return;
      const bbox = [
        [e.point.x - 7, e.point.y - 7],
        [e.point.x + 7, e.point.y + 7],
      ];

      if (this.currentsEnabled && this.map.getLayer("geo-dyn-currents-hit")) {
        const hits = this.map.queryRenderedFeatures(bbox, { layers: ["geo-dyn-currents-hit"] });
        if (hits.length > 0) {
          const p = hits[0].properties;
          this._openInfoPopup(e.lngLat, {
            badge: p.typeZh,
            badgeColor: p.color,
            sub: p.ocean,
            title: `${p.nameZh} (${p.nameEn})`,
            rows: [
              { label: "性質", text: p.type === "warm" ? "由低緯流向高緯的暖流（增溫增濕）" : "由高緯流向低緯或湧升的寒流（降溫減濕）" },
              { label: "沿岸氣候影響", text: p.impactZh },
            ],
            disclaimer: "※ 全球主要表層洋流教學示意。",
          });
          return;
        }
      }

      if (this.monsoonEnabled && this.geo.activeSeason === "summer" && this.map.getLayer("geo-dyn-typhoon-hit")) {
        const hits = this.map.queryRenderedFeatures(bbox, { layers: ["geo-dyn-typhoon-hit"] });
        if (hits.length > 0) {
          const p = hits[0].properties;
          this._openInfoPopup(e.lngLat, {
            badge: "夏季典型颱風路徑",
            badgeColor: p.color,
            sub: "西北太平洋",
            title: p.nameZh,
            rows: [{ label: "路徑特徵", text: p.descZh }],
            disclaimer: `※ ${p.disclaimer}`,
          });
          return;
        }
      }

      if (this.monsoonEnabled && this.map.getLayer("geo-dyn-monsoon-hit")) {
        const hits = this.map.queryRenderedFeatures(bbox, { layers: ["geo-dyn-monsoon-hit"] });
        if (hits.length > 0) {
          const p = hits[0].properties;
          this._openInfoPopup(e.lngLat, {
            badge: p.seasonLabel,
            badgeColor: p.color,
            sub: "東亞／南亞季風",
            title: p.region,
            rows: [{ label: "成因與影響", text: p.descZh }],
            disclaimer: "※ 季節風向教學簡化示意，可切換 1／4／7／10 月比較反轉。",
          });
        }
      }
    });
  }

  _openInfoPopup(lngLat, { badge, badgeColor, sub, title, rows, disclaimer }) {
    this._closePopup();
    const html = `
      <div class="atlas-card-head">
        <span class="atlas-card-badge" style="border-color:${escapeHtml(badgeColor)};color:${escapeHtml(badgeColor)};background:rgba(15,23,42,0.75)">${escapeHtml(badge)}</span>
        <span class="atlas-card-loc">${escapeHtml(sub || "")}</span>
      </div>
      <h3 class="atlas-card-title">${escapeHtml(title)}</h3>
      <div class="atlas-card-rows">
        ${rows
          .map(
            (r) =>
              `<div class="atlas-card-row"><strong>${escapeHtml(r.label)}：</strong>${escapeHtml(r.text)}</div>`
          )
          .join("")}
      </div>
      ${disclaimer ? `<div class="atlas-card-disclaimer">${escapeHtml(disclaimer)}</div>` : ""}
    `;
    this.activePopup = new maplibregl.Popup({
      className: "atlas-popup geo-dyn-popup",
      closeButton: true,
      closeOnClick: true,
      maxWidth: "320px",
    })
      .setLngLat(lngLat)
      .setHTML(html)
      .addTo(this.map);
  }

  /**
   * 「看地中海夏乾冬雨原理」：開啟行星風帶、平滑飛越至地中海（30°N–45°N）並彈出 2 行對照卡
   */
  showMediterraneanGuide() {
    if (!this.data?.windBelts?.mediterraneanGuide) return;
    const guide = this.data.windBelts.mediterraneanGuide;

    if (!this.windBeltsEnabled) {
      this.setWindBeltsEnabled(true);
    }

    this.map.flyTo({
      center: guide.center,
      zoom: guide.zoom,
      padding: { left: 260, top: 80, right: 40, bottom: 40 },
      duration: 950,
      essential: true,
    });

    this._closePopup();
    const html = `
      <div class="atlas-card-head">
        <span class="atlas-card-badge" style="border-color:#f59e0b;color:#fcd34d;background:rgba(245,158,11,0.16)">教學簡化示意</span>
        <span class="atlas-card-loc">地中海區域（30°N–45°N）</span>
      </div>
      <h3 class="atlas-card-title">${escapeHtml(guide.titleZh)}</h3>
      <div class="atlas-card-rows">
        <div class="atlas-card-row"><strong>☀ 夏至（7 月）：</strong>受北移副熱帶高壓籠罩 → <strong>乾熱少雨</strong></div>
        <div class="atlas-card-row"><strong>🌧 冬至（1 月）：</strong>受南移盛行西風帶影響 → <strong>濕潤多雨</strong></div>
      </div>
      <div class="med-quick-actions">
        <button type="button" class="med-quick-btn" data-med-season="summer">切換夏（7月）看高壓北移</button>
        <button type="button" class="med-quick-btn" data-med-season="winter">切換冬（1月）看西風南移</button>
      </div>
    `;

    this.activePopup = new maplibregl.Popup({
      className: "atlas-popup geo-dyn-popup med-guide-popup",
      closeButton: true,
      closeOnClick: false,
      maxWidth: "340px",
    })
      .setLngLat(guide.popupCoord)
      .setHTML(html)
      .addTo(this.map);

    const popupEl = this.activePopup.getElement();
    if (popupEl) {
      popupEl.querySelectorAll("[data-med-season]").forEach((btn) => {
        btn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          const s = btn.getAttribute("data-med-season");
          if (s && this.geo) this.geo.setSeason(s);
        });
      });
    }
  }

  _closePopup() {
    if (this.activePopup) {
      this.activePopup.remove();
      this.activePopup = null;
    }
  }

  // =========================================================================
  // Dynamic Status Notes & Legends
  // =========================================================================
  _updateStatusBadges() {
    if (!this.data) return;
    const season = this.geo.activeSeason || "summer";

    if (this.monsoonStatusEl) {
      if (!this.monsoonEnabled) {
        this.monsoonStatusEl.classList.add("hidden");
      } else {
        const m = this.data.monsoons?.[season];
        const extra =
          season === "summer"
            ? `<div class="geo-dyn-warn">🌀 已同步顯示西北太平洋 3 條典型颱風路徑（${escapeHtml(
                this.data.typhoons.disclaimerZh
              )}）</div>`
            : season === "spring" || season === "autumn"
            ? `<div class="geo-dyn-muted">※ 換季過渡期，箭頭已淡化示意；切換至「夏（7月）」或「冬（1月）」可觀察明顯季風反轉。</div>`
            : "";
        this.monsoonStatusEl.innerHTML = `
          <div><strong>${escapeHtml(m?.labelZh || "")}：</strong>${escapeHtml(m?.summaryZh || "")}</div>
          ${extra}
        `;
        this.monsoonStatusEl.classList.remove("hidden");
      }
    }

    if (this.windBeltsStatusEl) {
      if (!this.windBeltsEnabled) {
        this.windBeltsStatusEl.classList.add("hidden");
      } else {
        const note = this.data.windBelts?.seasonNoteZh?.[season] || "";
        this.windBeltsStatusEl.innerHTML = `
          <div>${escapeHtml(note)}</div>
          <div class="geo-dyn-muted">※ ${escapeHtml(this.data.windBelts?.disclaimerZh || "教學簡化示意")}</div>
        `;
        this.windBeltsStatusEl.classList.remove("hidden");
      }
    }
  }

  _renderLegend() {
    if (!this.legendContainer) return;
    const hasAny = this.currentsEnabled || this.monsoonEnabled || this.windBeltsEnabled;
    this.legendContainer.classList.toggle("hidden", !hasAny);
    if (!hasAny) {
      this.legendContainer.innerHTML = "";
      return;
    }

    const season = this.geo.activeSeason || "summer";
    const blocks = [];

    if (this.currentsEnabled) {
      blocks.push(`
        <div class="geo-dyn-legend-group">
          <div class="geo-dyn-legend-title">冷暖洋流圖例</div>
          <div class="geo-legend-row"><span class="dyn-line-sample dyn-warm"></span><span>暖流（紅虛線箭頭）：黑潮、墨西哥灣、北大西洋、東澳、巴西、南北赤道暖流</span></div>
          <div class="geo-legend-row"><span class="dyn-line-sample dyn-cold"></span><span>寒流（藍虛線箭頭）：親潮、祕魯／洪堡、加州、加那利、本格拉、西澳寒流</span></div>
        </div>
      `);
    }

    if (this.monsoonEnabled) {
      const mLabel =
        season === "summer"
          ? "夏季季風（7月，海→陸，暖濕）"
          : season === "winter"
          ? "冬季季風（1月，陸→海，乾冷）"
          : "春／秋過渡季風（淡化箭頭示意）";
      const mClass =
        season === "summer" ? "dyn-monsoon-summer" : season === "winter" ? "dyn-monsoon-winter" : "dyn-monsoon-trans";
      blocks.push(`
        <div class="geo-dyn-legend-group">
          <div class="geo-dyn-legend-title">季風與典型颱風路徑</div>
          <div class="geo-legend-row"><span class="dyn-line-sample ${mClass}"></span><span>${mLabel}</span></div>
          ${
            season === "summer"
              ? `
                <div class="geo-legend-row"><span class="dyn-line-sample dyn-typhoon-1"></span><span>颱風典型路徑：北轉日本／台灣華南／西進南海</span></div>
                <div class="geo-source-note">※ 氣候統計典型路徑示意，非即時氣象預報</div>
              `
              : ""
          }
        </div>
      `);
    }

    if (this.windBeltsEnabled) {
      const shift = this.data?.windBelts?.seasonShiftDeg?.[season] ?? 0;
      const shiftText = shift > 0 ? `北移 +${shift}°` : shift < 0 ? `南移 ${shift}°` : "居中 0°";
      blocks.push(`
        <div class="geo-dyn-legend-group">
          <div class="geo-dyn-legend-title">行星風帶與氣壓帶（${shiftText}，教學簡化示意）</div>
          <div class="geo-legend-row"><span class="swatch" style="background:rgba(239,68,68,0.65)"></span><span>赤道低壓帶（ITCZ）：氣流輻合上升、多雨</span></div>
          <div class="geo-legend-row"><span class="swatch" style="background:rgba(245,158,11,0.65)"></span><span>副熱帶高壓帶（南北）：下沉氣流、晴朗乾燥</span></div>
          <div class="geo-legend-row"><span class="swatch" style="background:rgba(56,189,248,0.55)"></span><span>盛行西風帶（藍箭頭）與信風帶（黃箭頭）</span></div>
        </div>
      `);
    }

    this.legendContainer.innerHTML = `
      <div class="section-label">動態機制圖例</div>
      <div class="geo-legend-box">
        ${blocks.join("")}
      </div>
    `;
  }
}
