/**
 * js/geography.js
 * 階段三：自然地理模式基礎圖層控制器（並整合階段四地理動態機制）
 * 支援：
 *  1. 彩色地形圖（Natural Earth 1:50m Cross-blended Hypsometric Tints）
 *  2. 柯本氣候分類（Beck et al. 2023, 1991-2020, 30 類＋即時 WGS84 懸停查詢）
 *  3. 季節溫度色帶（CHELSA v2.1 1981–2010 1/4/7/10 月均溫＋四季切換與懸停查詢）
 *  4. 板塊邊界與火山地震帶疊加（fraxen/tectonicplates PB2002＋重點地形區標籤）
 *  5. 地理動態機制（由 js/geo_dynamics.js 負責：冷暖洋流、季節季風與颱風路徑、行星風帶）
 */

import { GeoDynamicsController } from "./geo_dynamics.js";

const MERC_COORDS = [
  [-180, 85.051129],
  [180, 85.051129],
  [180, -85.051129],
  [-180, -85.051129],
];

// 從貼圖南北邊緣（±85.05°）實測取樣的極區代表色，用於填補 >85.05° 極帽
const POLAR_CAP_COLORS = {
  terrainNorth: "#7dabd0",
  terrainSouth: "#e0e4f3",
  koppenSouth: "#666666",
  tempSouth: {
    spring: "#182d8c",
    summer: "#182d8c",
    autumn: "#182d8c",
    winter: "#1e46b8",
  },
};

function buildPolarCapGeoJSON(hemisphere, latEdge = 84.8) {
  const step = 10;
  const ring = [];
  if (hemisphere === "north") {
    for (let lon = -180; lon <= 180; lon += step) ring.push([lon, latEdge]);
    for (let lon = 180; lon >= -180; lon -= step) ring.push([lon, 90]);
    ring.push([-180, latEdge]);
  } else {
    for (let lon = -180; lon <= 180; lon += step) ring.push([lon, -90]);
    for (let lon = 180; lon >= -180; lon -= step) ring.push([lon, -latEdge]);
    ring.push([-180, -90]);
  }
  return {
    type: "FeatureCollection",
    features: [
      {
        type: "Feature",
        properties: { hemisphere },
        geometry: {
          type: "Polygon",
          coordinates: [ring],
        },
      },
    ],
  };
}

const SEASON_LIST = [
  { key: "spring", label: "春（4月）", fullLabel: "春季（4 月均溫）" },
  { key: "summer", label: "夏（7月）", fullLabel: "夏季（7 月均溫）" },
  { key: "autumn", label: "秋（10月）", fullLabel: "秋季（10 月均溫）" },
  { key: "winter", label: "冬（1月）", fullLabel: "冬季（1 月均溫）" },
];

const TEMP_COLOR_STOPS = [
  [-35, [24, 45, 140]],
  [-20, [37, 99, 235]],
  [-5, [56, 189, 248]],
  [5, [34, 211, 238]],
  [15, [250, 224, 90]],
  [25, [249, 115, 22]],
  [36, [185, 28, 28]],
];

const LAYER_TITLES = {
  terrain: "彩色地形圖（Terrain）",
  climate: "柯本氣候分類（1991–2020）",
  temperature: "季節溫度色帶（°C）",
};

const LAYER_DESCS = {
  terrain:
    "以 Natural Earth 1:50m 暈渲地形色帶呈現全球山地、高原、平原與海洋深淺，可搭配板塊構造開關觀察造山帶。",
  climate:
    "採用 Beck et al. (2023) 1991–2020 基準期柯本氣候 30 類分區。將滑鼠移至地球任何陸地，即時顯示氣候代碼、中文名稱與特徵說明。",
  temperature:
    "以 CHELSA v2.1（1981–2010，CC0 1.0）全球月均溫資料繪製四季等溫分布。切換春／夏／秋／冬並將滑鼠移至陸地，可查詢約略平均氣溫（°C）。",
};

function normalizeLon(lon) {
  let x = ((lon + 180) % 360 + 360) % 360 - 180;
  if (x === -180 && lon > 0) x = 180;
  return x;
}

function formatCoord(lat, lon) {
  const ns = lat >= 0 ? "N" : "S";
  const ew = lon >= 0 ? "E" : "W";
  return `${Math.abs(lat).toFixed(2)}°${ns}, ${Math.abs(lon).toFixed(2)}°${ew}`;
}

function tempToHex(tempC) {
  const stops = TEMP_COLOR_STOPS;
  if (tempC <= stops[0][0]) {
    const [r, g, b] = stops[0][1];
    return `rgb(${r},${g},${b})`;
  }
  const last = stops[stops.length - 1];
  if (tempC >= last[0]) {
    const [r, g, b] = last[1];
    return `rgb(${r},${g},${b})`;
  }
  for (let i = 0; i < stops.length - 1; i++) {
    const [t0, c0] = stops[i];
    const [t1, c1] = stops[i + 1];
    if (tempC >= t0 && tempC <= t1) {
      const f = (tempC - t0) / (t1 - t0);
      const r = Math.round(c0[0] + (c1[0] - c0[0]) * f);
      const g = Math.round(c0[1] + (c1[1] - c0[1]) * f);
      const b = Math.round(c0[2] + (c1[2] - c0[2]) * f);
      return `rgb(${r},${g},${b})`;
    }
  }
  return "#38bdf8";
}

function escapeHtml(str) {
  return String(str)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export class GeographyController {
  constructor(map) {
    this.map = map;
    this.isVisible = false;
    this.initialized = false;
    this.activeLayer = "terrain"; // 'terrain' | 'climate' | 'temperature'
    this.activeSeason = "summer"; // 'spring' | 'summer' | 'autumn' | 'winter'
    this.tectonicEnabled = false;

    // Loaded grid data
    this.koppenMeta = null;
    this.koppenGrid = null; // Uint8Array
    this.tempMeta = null;
    this.tempGrid = null; // Int16Array
    this.tectonicLoaded = false;
    this.landmarkMarkers = [];
    this.lastHoverCoord = null;

    // DOM elements
    this.panelEl = document.getElementById("panel-geography-content");
    this.panelTitleEl = document.getElementById("panel-era-title");
    this.geoBarEl = document.getElementById("geo-layer-bar");
    this.seasonBarEl = document.getElementById("geo-season-bar");
    this.tooltipEl = document.getElementById("hover-tooltip");
    this.tooltipSwatchEl = document.getElementById("tooltip-swatch");
    this.tooltipNameEl = document.getElementById("tooltip-name");
    this.tooltipMetaEl = document.getElementById("tooltip-meta");
    this.loadingEl = document.getElementById("loading-indicator");
    this.loadingTextEl = document.getElementById("loading-text");

    // Bound handlers
    this._onMouseMove = this._handleMouseMove.bind(this);
    this._onMouseLeave = this._handleMouseLeave.bind(this);

    // 階段四：地理動態機制子控制器
    this.dynamicsController = new GeoDynamicsController(map, this);
  }

  async init() {
    if (this.initialized) return;
    this.initialized = true;

    this._renderPanelUI();
    this._bindControls();
    this._bindMapEvents();

    const dynControlsEl = document.getElementById("geo-dynamics-controls");
    const dynLegendEl = document.getElementById("geo-dynamics-legend-container");
    await this.dynamicsController.init(dynControlsEl, dynLegendEl);
  }

  _setLoading(show, text = "載入自然地理圖層…") {
    if (!this.loadingEl || !this.loadingTextEl) return;
    this.loadingTextEl.textContent = text;
    this.loadingEl.classList.toggle("hidden", !show);
  }

  _renderPanelUI() {
    if (!this.panelEl) return;
    this.panelEl.innerHTML = `
      <p class="era-desc" id="geo-layer-desc">${LAYER_DESCS[this.activeLayer]}</p>

      <div class="geo-section">
        <div class="section-label">基礎地理圖層</div>
        <div class="geo-layer-grid" id="geo-panel-layer-btns">
          <button class="geo-choice-btn active" data-geo-layer="terrain">
            <span class="geo-choice-icon">⛰</span>
            <span>彩色地形</span>
          </button>
          <button class="geo-choice-btn" data-geo-layer="climate">
            <span class="geo-choice-icon">🌍</span>
            <span>柯本氣候</span>
          </button>
          <button class="geo-choice-btn" data-geo-layer="temperature">
            <span class="geo-choice-icon">🌡</span>
            <span>季節溫度</span>
          </button>
        </div>
      </div>

      <div class="geo-section hidden" id="geo-panel-season-wrap">
        <div class="section-label">季節選擇（4／7／10／1 月）</div>
        <div class="geo-season-grid" id="geo-panel-season-btns">
          ${SEASON_LIST.map(
            (s) =>
              `<button class="geo-season-btn ${s.key === this.activeSeason ? "active" : ""}" data-geo-season="${s.key}">${s.label}</button>`
          ).join("")}
        </div>
      </div>

      <div class="geo-section">
        <label class="geo-switch-row" for="toggle-geo-tectonic">
          <span class="geo-switch-text">疊加板塊邊界與火山地震帶</span>
          <span class="geo-switch">
            <input type="checkbox" id="toggle-geo-tectonic" class="geo-switch-input" />
            <span class="geo-switch-slider" aria-hidden="true"></span>
          </span>
        </label>
      </div>

      <div class="geo-section" id="geo-dynamics-controls"></div>

      <div class="selected-section">
        <div class="section-label">即時游標查詢（WGS84 經緯度）</div>
        <div id="geo-hover-readout" class="focused-polity empty">
          將滑鼠移至地圖陸地、洋流或板塊邊界查看資訊
        </div>
      </div>

      <div class="geo-section" id="geo-legend-container"></div>
      <div class="geo-section hidden" id="geo-tectonic-legend-container"></div>
      <div class="geo-section hidden" id="geo-dynamics-legend-container"></div>
    `;

    this.descEl = document.getElementById("geo-layer-desc");
    this.panelSeasonWrap = document.getElementById("geo-panel-season-wrap");
    this.tectonicCheckbox = document.getElementById("toggle-geo-tectonic");
    this.hoverReadoutEl = document.getElementById("geo-hover-readout");
    this.legendContainer = document.getElementById("geo-legend-container");
    this.tectonicLegendContainer = document.getElementById("geo-tectonic-legend-container");

    this._renderLegend();
    this._renderTectonicLegend();
  }

  _bindControls() {
    // Panel + floating bar layer buttons
    document.querySelectorAll("[data-geo-layer]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const layer = btn.getAttribute("data-geo-layer");
        if (layer) this.setBaseLayer(layer);
      });
    });

    // Panel + floating bar season buttons
    document.querySelectorAll("[data-geo-season]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const season = btn.getAttribute("data-geo-season");
        if (season) this.setSeason(season);
      });
    });

    // Panel tectonic checkbox
    if (this.tectonicCheckbox) {
      this.tectonicCheckbox.addEventListener("change", () => {
        this.setTectonicEnabled(this.tectonicCheckbox.checked);
      });
    }

    // Floating bar tectonic toggle button
    const barTectBtn = document.getElementById("btn-bar-tectonic");
    if (barTectBtn) {
      barTectBtn.addEventListener("click", () => {
        this.setTectonicEnabled(!this.tectonicEnabled);
      });
    }
  }

  _bindMapEvents() {
    this.map.on("mousemove", this._onMouseMove);
    this.map.getCanvas().addEventListener("mouseleave", this._onMouseLeave);
  }

  async setVisible(visible) {
    this.isVisible = visible;
    if (this.geoBarEl) {
      this.geoBarEl.classList.toggle("hidden", !visible);
    }

    if (!visible) {
      this._hideAllMapLayers();
      this._setLandmarkMarkersVisible(false);
      if (this.dynamicsController) this.dynamicsController.setVisible(false);
      this._hideTooltip();
      return;
    }

    if (this.panelTitleEl) {
      this.panelTitleEl.textContent = LAYER_TITLES[this.activeLayer] || "自然地理圖層";
    }

    this.syncSeasonBarVisibility();
    await this._activateCurrentLayers();
    if (this.dynamicsController) this.dynamicsController.setVisible(true);
    this._refreshReadoutForLastHover();
  }

  syncSeasonBarVisibility() {
    const needSeason =
      this.activeLayer === "temperature" ||
      Boolean(this.dynamicsController && this.dynamicsController.needsSeasonSelector());
    if (this.panelSeasonWrap) this.panelSeasonWrap.classList.toggle("hidden", !needSeason);
    if (this.seasonBarEl) this.seasonBarEl.classList.toggle("hidden", !needSeason);
  }

  async setBaseLayer(layerKey) {
    if (!["terrain", "climate", "temperature"].includes(layerKey)) return;
    this.activeLayer = layerKey;

    // Sync active state on all layer buttons (panel + floating bar)
    document.querySelectorAll("[data-geo-layer]").forEach((btn) => {
      const active = btn.getAttribute("data-geo-layer") === layerKey;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-pressed", String(active));
    });

    this.syncSeasonBarVisibility();

    if (this.descEl) this.descEl.textContent = LAYER_DESCS[layerKey];
    if (this.isVisible && this.panelTitleEl) {
      this.panelTitleEl.textContent = LAYER_TITLES[layerKey];
    }

    this._renderLegend();
    this._hideTooltip();

    if (this.isVisible) {
      await this._activateCurrentLayers();
      this._refreshReadoutForLastHover();
    }
  }

  async setSeason(seasonKey) {
    if (!SEASON_LIST.some((s) => s.key === seasonKey)) return;
    this.activeSeason = seasonKey;

    document.querySelectorAll("[data-geo-season]").forEach((btn) => {
      const active = btn.getAttribute("data-geo-season") === seasonKey;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-pressed", String(active));
    });

    this._renderLegend();
    if (this.dynamicsController) {
      this.dynamicsController.onSeasonChange();
    }
    if (this.isVisible && this.activeLayer === "temperature") {
      await this._ensureTempLayer(seasonKey);
      this._updateLayerVisibility();
      this._refreshReadoutForLastHover();
    }
  }

  async setTectonicEnabled(enabled) {
    this.tectonicEnabled = Boolean(enabled);

    if (this.tectonicCheckbox) {
      this.tectonicCheckbox.checked = this.tectonicEnabled;
    }
    const barTectBtn = document.getElementById("btn-bar-tectonic");
    if (barTectBtn) {
      barTectBtn.classList.toggle("active", this.tectonicEnabled);
      barTectBtn.setAttribute("aria-pressed", String(this.tectonicEnabled));
    }
    if (this.tectonicLegendContainer) {
      this.tectonicLegendContainer.classList.toggle("hidden", !this.tectonicEnabled);
    }

    if (this.isVisible) {
      if (this.tectonicEnabled) {
        await this._ensureTectonicLayers();
      }
      this._updateLayerVisibility();
      this._setLandmarkMarkersVisible(this.tectonicEnabled);
    }
  }

  async _activateCurrentLayers() {
    this._setLoading(true, `載入${LAYER_TITLES[this.activeLayer]}…`);
    try {
      if (this.activeLayer === "terrain") {
        await this._ensureTerrainLayer();
      } else if (this.activeLayer === "climate") {
        await this._ensureKoppenLayer();
      } else if (this.activeLayer === "temperature") {
        await this._ensureTempLayer(this.activeSeason);
      }
      if (this.tectonicEnabled) {
        await this._ensureTectonicLayers();
      }
      this._updateLayerVisibility();
      this._setLandmarkMarkersVisible(this.tectonicEnabled);
    } catch (err) {
      console.error("GeographyController load error:", err);
    } finally {
      this._setLoading(false);
    }
  }

  _beforeCoastlineId() {
    return this.map.getLayer("modern-coastline") ? "modern-coastline" : undefined;
  }

  _ensurePolarCapSources() {
    if (!this.map.getSource("geo-polar-north-src")) {
      this.map.addSource("geo-polar-north-src", {
        type: "geojson",
        data: buildPolarCapGeoJSON("north", 84.8),
      });
    }
    if (!this.map.getSource("geo-polar-south-src")) {
      this.map.addSource("geo-polar-south-src", {
        type: "geojson",
        data: buildPolarCapGeoJSON("south", 84.8),
      });
    }
  }

  async _ensureTerrainLayer() {
    if (this.map.getSource("geo-terrain-src")) return;
    this._ensurePolarCapSources();
    const beforeId = this._beforeCoastlineId();

    if (!this.map.getLayer("geo-terrain-polar-north")) {
      this.map.addLayer(
        {
          id: "geo-terrain-polar-north",
          type: "fill",
          source: "geo-polar-north-src",
          paint: {
            "fill-color": POLAR_CAP_COLORS.terrainNorth,
            "fill-opacity": 0.96,
            "fill-antialias": false,
          },
        },
        beforeId
      );
    }
    if (!this.map.getLayer("geo-terrain-polar-south")) {
      this.map.addLayer(
        {
          id: "geo-terrain-polar-south",
          type: "fill",
          source: "geo-polar-south-src",
          paint: {
            "fill-color": POLAR_CAP_COLORS.terrainSouth,
            "fill-opacity": 0.96,
            "fill-antialias": false,
          },
        },
        beforeId
      );
    }

    this.map.addSource("geo-terrain-src", {
      type: "image",
      url: "./data/geo/terrain_mercator.webp",
      coordinates: MERC_COORDS,
    });
    this.map.addLayer(
      {
        id: "geo-terrain-layer",
        type: "raster",
        source: "geo-terrain-src",
        paint: {
          "raster-opacity": 0.96,
          "raster-fade-duration": 180,
        },
      },
      beforeId
    );
  }

  async _ensureKoppenLayer() {
    if (!this.map.getSource("geo-koppen-src")) {
      this._ensurePolarCapSources();
      const beforeId = this._beforeCoastlineId();

      if (!this.map.getLayer("geo-koppen-polar-south")) {
        this.map.addLayer(
          {
            id: "geo-koppen-polar-south",
            type: "fill",
            source: "geo-polar-south-src",
            paint: {
              "fill-color": POLAR_CAP_COLORS.koppenSouth,
              "fill-opacity": 0.88,
              "fill-antialias": false,
            },
          },
          beforeId
        );
      }

      this.map.addSource("geo-koppen-src", {
        type: "image",
        url: "./data/geo/koppen_mercator.png",
        coordinates: MERC_COORDS,
      });
      this.map.addLayer(
        {
          id: "geo-koppen-layer",
          type: "raster",
          source: "geo-koppen-src",
          paint: {
            "raster-opacity": 0.88,
            "raster-resampling": "nearest",
            "raster-fade-duration": 150,
          },
        },
        beforeId
      );
    }

    if (!this.koppenMeta || !this.koppenGrid) {
      const [metaResp, binResp] = await Promise.all([
        fetch("./data/geo/koppen_meta.json"),
        fetch("./data/geo/koppen_grid.bin"),
      ]);
      if (!metaResp.ok || !binResp.ok) {
        throw new Error(`Koppen grid load failed: ${metaResp.status} / ${binResp.status}`);
      }
      this.koppenMeta = await metaResp.json();
      const buf = await binResp.arrayBuffer();
      this.koppenGrid = new Uint8Array(buf);
    }
  }

  async _ensureTempLayer(seasonKey) {
    const srcId = `geo-temp-src-${seasonKey}`;
    const layerId = `geo-temp-layer-${seasonKey}`;
    if (!this.map.getSource(srcId)) {
      this._ensurePolarCapSources();
      const beforeId = this._beforeCoastlineId();

      if (!this.map.getLayer("geo-temp-polar-south")) {
        this.map.addLayer(
          {
            id: "geo-temp-polar-south",
            type: "fill",
            source: "geo-polar-south-src",
            paint: {
              "fill-color": POLAR_CAP_COLORS.tempSouth[seasonKey] || "#182d8c",
              "fill-opacity": 0.88,
              "fill-antialias": false,
            },
          },
          beforeId
        );
      }

      this.map.addSource(srcId, {
        type: "image",
        url: `./data/geo/temp_${seasonKey}.png`,
        coordinates: MERC_COORDS,
      });
      this.map.addLayer(
        {
          id: layerId,
          type: "raster",
          source: srcId,
          paint: {
            "raster-opacity": 0.88,
            "raster-fade-duration": 150,
          },
        },
        beforeId
      );
    }

    if (!this.tempMeta || !this.tempGrid) {
      const [metaResp, binResp] = await Promise.all([
        fetch("./data/geo/temp_meta.json"),
        fetch("./data/geo/temp_grid.bin"),
      ]);
      if (!metaResp.ok || !binResp.ok) {
        throw new Error(`Temp grid load failed: ${metaResp.status} / ${binResp.status}`);
      }
      this.tempMeta = await metaResp.json();
      const buf = await binResp.arrayBuffer();
      this.tempGrid = new Int16Array(buf);
    }
  }

  async _ensureTectonicLayers() {
    if (this.tectonicLoaded) return;
    this.tectonicLoaded = true;

    const [boundResp, lmResp] = await Promise.all([
      fetch("./data/geo/tectonic_boundaries.geojson"),
      fetch("./data/geo/tectonic_landmarks.geojson"),
    ]);
    if (!boundResp.ok || !lmResp.ok) {
      throw new Error(`Tectonic data load failed: ${boundResp.status} / ${lmResp.status}`);
    }
    const boundaries = await boundResp.json();
    const landmarks = await lmResp.json();

    if (!this.map.getSource("geo-tectonic-src")) {
      this.map.addSource("geo-tectonic-src", {
        type: "geojson",
        data: boundaries,
      });
    }

    // Convergent (red solid)
    if (!this.map.getLayer("geo-tectonic-convergent")) {
      this.map.addLayer({
        id: "geo-tectonic-convergent",
        type: "line",
        source: "geo-tectonic-src",
        filter: ["==", ["get", "btype"], "convergent"],
        paint: {
          "line-color": "#ef4444",
          "line-width": ["interpolate", ["linear"], ["zoom"], 1, 2.0, 5, 3.2],
          "line-opacity": 0.92,
        },
      });
    }

    // Divergent (sky blue)
    if (!this.map.getLayer("geo-tectonic-divergent")) {
      this.map.addLayer({
        id: "geo-tectonic-divergent",
        type: "line",
        source: "geo-tectonic-src",
        filter: ["==", ["get", "btype"], "divergent"],
        paint: {
          "line-color": "#38bdf8",
          "line-width": ["interpolate", ["linear"], ["zoom"], 1, 1.7, 5, 2.8],
          "line-opacity": 0.88,
        },
      });
    }

    // Transform (amber dashed)
    if (!this.map.getLayer("geo-tectonic-transform")) {
      this.map.addLayer({
        id: "geo-tectonic-transform",
        type: "line",
        source: "geo-tectonic-src",
        filter: ["==", ["get", "btype"], "transform"],
        paint: {
          "line-color": "#facc15",
          "line-width": ["interpolate", ["linear"], ["zoom"], 1, 1.5, 5, 2.4],
          "line-dasharray": [3, 2],
          "line-opacity": 0.88,
        },
      });
    }

    // Landmark pill markers (DOM markers so no external glyph font is required)
    for (const feat of landmarks.features || []) {
      const props = feat.properties || {};
      const coords = feat.geometry?.coordinates;
      if (!coords) continue;

      const el = document.createElement("button");
      el.type = "button";
      el.className = `tectonic-landmark-pin btype-${props.btype || "convergent"}`;
      el.innerHTML = `<span class="tectonic-pin-dot"></span><span>${escapeHtml(props.name || "")}</span>`;
      el.title = `${props.name || ""}：${props.sub || ""}`;

      el.addEventListener("click", (ev) => {
        ev.stopPropagation();
        this.map.flyTo({ center: coords, zoom: Math.max(this.map.getZoom(), 3.6), duration: 750 });
        this._updateReadoutCard({
          color: props.btype === "divergent" ? "#38bdf8" : props.btype === "transform" ? "#facc15" : "#ef4444",
          title: props.name || "板塊地形區",
          meta: props.sub || "",
          desc: props.desc || "",
        });
      });

      const marker = new maplibregl.Marker({ element: el, anchor: "bottom" })
        .setLngLat(coords)
        .addTo(this.map);
      this.landmarkMarkers.push(marker);
    }
  }

  _setLandmarkMarkersVisible(visible) {
    const show = this.isVisible && visible;
    for (const m of this.landmarkMarkers) {
      m.getElement().style.display = show ? "" : "none";
    }
  }

  _updateLayerVisibility() {
    const setVis = (id, show) => {
      if (this.map.getLayer(id)) {
        this.map.setLayoutProperty(id, "visibility", show ? "visible" : "none");
      }
    };

    const showTerrain = this.isVisible && this.activeLayer === "terrain";
    const showClimate = this.isVisible && this.activeLayer === "climate";
    const showTemp = this.isVisible && this.activeLayer === "temperature";

    setVis("geo-terrain-polar-north", showTerrain);
    setVis("geo-terrain-polar-south", showTerrain);
    setVis("geo-terrain-layer", showTerrain);

    setVis("geo-koppen-polar-south", showClimate);
    setVis("geo-koppen-layer", showClimate);

    setVis("geo-temp-polar-south", showTemp);
    if (showTemp && this.map.getLayer("geo-temp-polar-south")) {
      const southColor = POLAR_CAP_COLORS.tempSouth[this.activeSeason] || "#182d8c";
      this.map.setPaintProperty("geo-temp-polar-south", "fill-color", southColor);
    }

    for (const s of SEASON_LIST) {
      setVis(`geo-temp-layer-${s.key}`, showTemp && this.activeSeason === s.key);
    }

    const showTect = this.isVisible && this.tectonicEnabled;
    setVis("geo-tectonic-convergent", showTect);
    setVis("geo-tectonic-divergent", showTect);
    setVis("geo-tectonic-transform", showTect);
  }

  _hideAllMapLayers() {
    const ids = [
      "geo-terrain-polar-north",
      "geo-terrain-polar-south",
      "geo-terrain-layer",
      "geo-koppen-polar-south",
      "geo-koppen-layer",
      "geo-temp-polar-south",
      ...SEASON_LIST.map((s) => `geo-temp-layer-${s.key}`),
      "geo-tectonic-convergent",
      "geo-tectonic-divergent",
      "geo-tectonic-transform",
    ];
    for (const id of ids) {
      if (this.map.getLayer(id)) {
        this.map.setLayoutProperty(id, "visibility", "none");
      }
    }
  }

  // =========================================================================
  // Exact WGS84 Lookup Helpers (independent of Web Mercator visual PNG!)
  // =========================================================================
  queryKoppenAt(lat, lon) {
    if (!this.koppenMeta || !this.koppenGrid) return null;
    if (lat > 90 || lat < -90) return null;
    const normLon = normalizeLon(lon);
    const { width, height, latMax, latMin, lonMin, lonMax, classes } = this.koppenMeta;
    const r = Math.min(height - 1, Math.max(0, Math.floor(((latMax - lat) / (latMax - latMin)) * height)));
    const c = Math.min(width - 1, Math.max(0, Math.floor(((normLon - lonMin) / (lonMax - lonMin)) * width)));
    const cid = this.koppenGrid[r * width + c];
    if (!cid) return null;
    return classes[String(cid)] || null;
  }

  queryTempAt(lat, lon, seasonKey = this.activeSeason) {
    if (!this.tempMeta || !this.tempGrid) return null;
    if (lat > 90 || lat < -90) return null;
    const sIdx = this.tempMeta.seasons.indexOf(seasonKey);
    if (sIdx < 0) return null;
    const normLon = normalizeLon(lon);
    const { width, height, latMax, latMin, lonMin, lonMax, scale, nodata } = this.tempMeta;
    const r = Math.min(height - 1, Math.max(0, Math.floor(((latMax - lat) / (latMax - latMin)) * height)));
    const c = Math.min(width - 1, Math.max(0, Math.floor(((normLon - lonMin) / (lonMax - lonMin)) * width)));
    const raw = this.tempGrid[sIdx * width * height + r * width + c];
    if (raw === nodata) return null;
    return raw / scale;
  }

  // =========================================================================
  // Hover Inspection
  // =========================================================================
  _handleMouseMove(e) {
    if (!this.isVisible) return;
    const { lat, lng } = e.lngLat;
    const normLon = normalizeLon(lng);
    this.lastHoverCoord = { lat, lon: normLon };
    const isPolar = Math.abs(lat) > 85.0511;
    const coordStr = formatCoord(lat, normLon);

    // 階段四：優先檢查洋流、颱風路徑與季風箭頭懸停
    const dynHit = this.dynamicsController ? this.dynamicsController.inspectHover(e) : null;
    if (dynHit) {
      this._showTooltip(dynHit.color, dynHit.title, [...dynHit.metaLines, `座標：${coordStr}`], e.originalEvent);
      this._updateReadoutCard({
        color: dynHit.color,
        title: dynHit.title,
        meta: `${dynHit.readoutMeta} ｜ ${coordStr}`,
        desc: dynHit.readoutDesc,
      });
      return;
    }

    // Check tectonic boundary hit first when enabled (on Terrain, or as secondary note)
    let tectFeature = null;
    if (this.tectonicEnabled) {
      const tectLayers = ["geo-tectonic-convergent", "geo-tectonic-divergent", "geo-tectonic-transform"].filter(
        (id) => this.map.getLayer(id)
      );
      if (tectLayers.length > 0) {
        const bbox = [
          [e.point.x - 5, e.point.y - 5],
          [e.point.x + 5, e.point.y + 5],
        ];
        const hits = this.map.queryRenderedFeatures(bbox, { layers: tectLayers });
        if (hits.length > 0) tectFeature = hits[0];
      }
    }

    if (this.activeLayer === "climate") {
      const info = this.queryKoppenAt(lat, normLon);
      if (info) {
        const metaLines = [info.descZh, `座標：${coordStr}`];
        if (isPolar) metaLines.push("※ 極區（>85°）超出 Web Mercator 貼圖範圍，此為 WGS84 網格值");
        if (tectFeature) metaLines.push(`板塊邊界：${tectFeature.properties.btypeZh} (${tectFeature.properties.plate})`);
        this._showTooltip(info.color, `${info.code} ${info.nameZh}`, metaLines, e.originalEvent);
        this._updateReadoutCard({
          color: info.color,
          title: `${info.code} ${info.nameZh}`,
          meta: `${info.nameEn} ｜ ${coordStr}`,
          desc: info.descZh,
        });
      } else if (tectFeature) {
        const p = tectFeature.properties;
        const col = p.btype === "divergent" ? "#38bdf8" : p.btype === "transform" ? "#facc15" : "#ef4444";
        this._showTooltip(col, p.btypeZh, [`板塊代號：${p.plate} (${p.stepclass})`, `座標：${coordStr}`], e.originalEvent);
      } else if (isPolar) {
        this._showTooltip("#334155", "極區海域（>85°）", ["超出 Web Mercator 貼圖範圍", `座標：${coordStr}`], e.originalEvent);
      } else {
        this._hideTooltip();
      }
      return;
    }

    if (this.activeLayer === "temperature") {
      const tempC = this.queryTempAt(lat, normLon, this.activeSeason);
      const seasonObj = SEASON_LIST.find((s) => s.key === this.activeSeason);
      if (tempC !== null) {
        const col = tempToHex(tempC);
        const tempText = `${tempC >= 0 ? "+" : ""}${tempC.toFixed(1)} °C`;
        const metaLines = [`${seasonObj ? seasonObj.fullLabel : ""}（1981–2010 月均溫）`, `座標：${coordStr}`];
        if (isPolar) metaLines.push("※ 極區（>85°）超出 Web Mercator 貼圖範圍，此為 WGS84 網格值");
        if (tectFeature) metaLines.push(`板塊邊界：${tectFeature.properties.btypeZh}`);
        this._showTooltip(col, `約 ${tempText}`, metaLines, e.originalEvent);
        this._updateReadoutCard({
          color: col,
          title: `${seasonObj ? seasonObj.fullLabel : ""}：${tempText}`,
          meta: `WGS84 座標：${coordStr}`,
          desc: "數值取自 CHELSA v2.1 1981–2010（CC0 1.0）全球陸地月均溫氣候網格。",
        });
      } else if (tectFeature) {
        const p = tectFeature.properties;
        const col = p.btype === "divergent" ? "#38bdf8" : p.btype === "transform" ? "#facc15" : "#ef4444";
        this._showTooltip(col, p.btypeZh, [`板塊代號：${p.plate} (${p.stepclass})`, `座標：${coordStr}`], e.originalEvent);
      } else if (isPolar) {
        this._showTooltip("#334155", "極區海域（>85°）", ["超出 Web Mercator 貼圖範圍", `座標：${coordStr}`], e.originalEvent);
      } else {
        this._hideTooltip();
      }
      return;
    }

    // Terrain mode
    if (tectFeature) {
      const p = tectFeature.properties;
      const col = p.btype === "divergent" ? "#38bdf8" : p.btype === "transform" ? "#facc15" : "#ef4444";
      this._showTooltip(col, p.btypeZh, [`板塊界線：${p.plate} (${p.stepclass})`, `座標：${coordStr}`], e.originalEvent);
      this._updateReadoutCard({
        color: col,
        title: p.btypeZh,
        meta: `板塊代號：${p.plate} ｜ ${coordStr}`,
        desc: "PB2002 全球板塊構造邊界模型。",
      });
    } else if (isPolar) {
      this._showTooltip("#334155", "極區（>85°）", ["超出 Web Mercator 地形貼圖範圍", `座標：${coordStr}`], e.originalEvent);
    } else {
      this._hideTooltip();
      this._updateReadoutCard({
        color: "#6b9c6e",
        title: "彩色地形模式",
        meta: `目前游標：${coordStr}`,
        desc: "可切換「柯本氣候」或「季節溫度」即時查詢陸地數值，或開啟「板塊邊界」檢視構造線。",
      });
    }
  }

  _handleMouseLeave() {
    if (this.isVisible) this._hideTooltip();
  }

  _showTooltip(color, title, metaLines, mouseEvent) {
    if (!this.tooltipEl) return;
    this.tooltipSwatchEl.style.background = color;
    this.tooltipNameEl.textContent = title;
    this.tooltipMetaEl.innerHTML = metaLines
      .map((line) => `<div>${escapeHtml(line)}</div>`)
      .join("");

    const pad = 16;
    let x = mouseEvent ? mouseEvent.clientX : 200;
    let y = mouseEvent ? mouseEvent.clientY : 200;
    if (x + 280 > window.innerWidth) x = Math.max(pad, x - 275);
    if (y + 130 > window.innerHeight) y = Math.max(pad, y - 120);

    this.tooltipEl.style.left = `${x}px`;
    this.tooltipEl.style.top = `${y}px`;
    this.tooltipEl.classList.remove("hidden");
  }

  _hideTooltip() {
    if (this.tooltipEl) this.tooltipEl.classList.add("hidden");
  }

  _resetReadoutCard(message) {
    if (!this.hoverReadoutEl) return;
    this.hoverReadoutEl.classList.add("empty");
    this.hoverReadoutEl.textContent = message;
  }

  _refreshReadoutForLastHover() {
    if (!this.isVisible || !this.hoverReadoutEl) return;

    if (!this.lastHoverCoord) {
      if (this.activeLayer === "climate") {
        this._resetReadoutCard("將滑鼠移至地圖陸地，即時查看柯本氣候分類與特徵");
      } else if (this.activeLayer === "temperature") {
        const seasonObj = SEASON_LIST.find((s) => s.key === this.activeSeason);
        this._resetReadoutCard(`將滑鼠移至地圖陸地，即時查詢${seasonObj ? seasonObj.fullLabel : "季節平均氣溫"}`);
      } else {
        this._resetReadoutCard("將滑鼠移至地圖查看經緯度，或開啟板塊邊界檢視構造線");
      }
      return;
    }

    const { lat, lon } = this.lastHoverCoord;
    const coordStr = formatCoord(lat, lon);

    if (this.activeLayer === "terrain") {
      this._updateReadoutCard({
        color: "#6b9c6e",
        title: "彩色地形模式",
        meta: `目前游標：${coordStr}`,
        desc: "可切換「柯本氣候」或「季節溫度」即時查詢陸地數值，或開啟「板塊邊界」檢視構造線。",
      });
      return;
    }

    if (this.activeLayer === "climate") {
      const info = this.queryKoppenAt(lat, lon);
      if (info) {
        this._updateReadoutCard({
          color: info.color,
          title: `${info.code} ${info.nameZh}`,
          meta: `${info.nameEn} ｜ ${coordStr}`,
          desc: info.descZh,
        });
      } else {
        this._updateReadoutCard({
          color: "#334155",
          title: "海域／無陸地氣候資料",
          meta: `WGS84 座標：${coordStr}`,
          desc: "上次懸停座標位於海域或超出陸地網格範圍，請將游標移至陸地查詢柯本氣候。",
        });
      }
      return;
    }

    if (this.activeLayer === "temperature") {
      const tempC = this.queryTempAt(lat, lon, this.activeSeason);
      const seasonObj = SEASON_LIST.find((s) => s.key === this.activeSeason);
      if (tempC !== null) {
        const col = tempToHex(tempC);
        const tempText = `${tempC >= 0 ? "+" : ""}${tempC.toFixed(1)} °C`;
        this._updateReadoutCard({
          color: col,
          title: `${seasonObj ? seasonObj.fullLabel : ""}：${tempText}`,
          meta: `WGS84 座標：${coordStr}`,
          desc: "數值取自 CHELSA v2.1 1981–2010（CC0 1.0）全球陸地月均溫氣候網格。",
        });
      } else {
        this._updateReadoutCard({
          color: "#334155",
          title: `${seasonObj ? seasonObj.fullLabel : "季節溫度"}：無陸地資料`,
          meta: `WGS84 座標：${coordStr}`,
          desc: "上次懸停座標位於海域或超出陸地網格範圍，請將游標移至陸地查詢氣溫。",
        });
      }
    }
  }

  _updateReadoutCard({ color, title, meta, desc }) {
    if (!this.hoverReadoutEl) return;
    this.hoverReadoutEl.classList.remove("empty");
    this.hoverReadoutEl.innerHTML = `
      <div class="focused-polity-title">
        <span class="swatch" style="background:${escapeHtml(color)}"></span>
        <span>${escapeHtml(title)}</span>
      </div>
      <div class="focused-polity-meta">${escapeHtml(meta)}</div>
      ${desc ? `<div class="geo-readout-desc">${escapeHtml(desc)}</div>` : ""}
    `;
  }

  // =========================================================================
  // Legends
  // =========================================================================
  _renderLegend() {
    if (!this.legendContainer) return;

    if (this.activeLayer === "terrain") {
      this.legendContainer.innerHTML = `
        <div class="section-label">地形高程與水深圖例</div>
        <div class="geo-legend-box">
          <div class="geo-ramp-bar geo-ramp-terrain"></div>
          <div class="geo-terrain-items">
            <div class="geo-legend-row"><span class="swatch" style="background:#8b3a2b"></span><span>深紅／棕：高山山地（如喜馬拉雅、安第斯）</span></div>
            <div class="geo-legend-row"><span class="swatch" style="background:#c8a76e"></span><span>黃褐：高原與丘陵（如青藏、伊朗高原）</span></div>
            <div class="geo-legend-row"><span class="swatch" style="background:#7aa874"></span><span>綠：低地平原與盆地</span></div>
            <div class="geo-legend-row"><span class="swatch" style="background:#4f81a8"></span><span>淺藍 → 深藍：大陸棚至深海洋盆</span></div>
          </div>
          <div class="geo-source-note">資料來源：Natural Earth 1:50m Cross-blended Hypsometric Tints (Public Domain)</div>
        </div>
      `;
      return;
    }

    if (this.activeLayer === "climate") {
      const items = [
        ["#0000ff", "Af 熱帶雨林"],
        ["#46aafa", "Aw 熱帶莽原"],
        ["#ff0000", "BWh 熱帶沙漠"],
        ["#f5a500", "BSh 熱帶草原"],
        ["#ffff00", "Csa 地中海型"],
        ["#96ff96", "Cwa 副熱帶季風"],
        ["#c8ff50", "Cfa 副熱帶濕潤"],
        ["#64ff50", "Cfb 溫帶海洋性"],
        ["#aaafff", "Dwa 溫帶季風"],
        ["#00ffff", "Dfa 濕潤大陸性"],
        ["#007d7d", "Dfc 副極地針葉林"],
        ["#b2b2b2", "ET/EF 極地苔原與冰原"],
      ];
      this.legendContainer.innerHTML = `
        <div class="section-label">柯本氣候主要分區（共 30 類）</div>
        <div class="geo-legend-box">
          <div class="geo-koppen-grid">
            ${items
              .map(
                ([col, txt]) =>
                  `<div class="geo-legend-row"><span class="swatch" style="background:${col}"></span><span>${txt}</span></div>`
              )
              .join("")}
          </div>
          <div class="geo-source-note">資料來源：Beck et al. (2023) 1991–2020 Köppen-Geiger (CC BY 4.0)</div>
        </div>
      `;
      return;
    }

    if (this.activeLayer === "temperature") {
      const seasonObj = SEASON_LIST.find((s) => s.key === this.activeSeason);
      this.legendContainer.innerHTML = `
        <div class="section-label">陸地平均氣溫圖例（${seasonObj ? seasonObj.fullLabel : ""}）</div>
        <div class="geo-legend-box">
          <div class="geo-ramp-bar geo-ramp-temp"></div>
          <div class="geo-ramp-ticks" aria-label="氣溫刻度">
            <span class="geo-ramp-tick">-35°C</span>
            <span class="geo-ramp-tick">-15°C</span>
            <span class="geo-ramp-tick">+5°C</span>
            <span class="geo-ramp-tick">+20°C</span>
            <span class="geo-ramp-tick">+36°C</span>
          </div>
          <div class="geo-ramp-caption">藍（嚴寒）→ 青（涼冷）→ 黃（溫和）→ 橘（炎熱）→ 紅（酷熱）</div>
          <div class="geo-source-note">資料來源：CHELSA v2.1 1981–2010（CC0 1.0，Karger et al. / WSL）</div>
        </div>
      `;
    }
  }

  _renderTectonicLegend() {
    if (!this.tectonicLegendContainer) return;
    this.tectonicLegendContainer.innerHTML = `
      <div class="section-label">板塊邊界與火山地震帶圖例</div>
      <div class="geo-legend-box">
        <div class="geo-legend-row">
          <span class="tectonic-line-sample line-convergent"></span>
          <span>聚合型邊界（隱沒帶／大陸碰撞造山）</span>
        </div>
        <div class="geo-legend-row">
          <span class="tectonic-line-sample line-divergent"></span>
          <span>張裂型邊界（中洋脊擴張／大陸裂谷）</span>
        </div>
        <div class="geo-legend-row">
          <span class="tectonic-line-sample line-transform"></span>
          <span>錯動型邊界（轉形斷層，如聖安德烈亞斯）</span>
        </div>
        <div class="geo-source-note">資料來源：fraxen/tectonicplates PB2002 (ODC-BY 1.0, Peter Bird / Hugo Ahlenius)</div>
      </div>
    `;
  }
}
