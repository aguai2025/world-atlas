/**
 * js/history.js
 * 歷史版圖載入、穩定雜湊配色、年代滑桿與懸停提示邏輯
 */

import { HistoryExtrasController } from "./history_extras.js";

const BORDER_PRECISION_LABELS = {
  1: "等級 1（低精度／學界粗略示意）",
  2: "等級 2（中精度／文獻推估疆界）",
  3: "等級 3（較高精度／近代測繪紀錄）",
};

const UNCLAIMED_NAMES = new Set(["Unclaimed / Unknown", "unclaimed", "unknown", ""]);

/**
 * 依據政權名稱產生穩定且具歷史地圖質感的 HSL 顏色
 */
function hashPolityColor(name) {
  if (!name || UNCLAIMED_NAMES.has(name)) {
    return "#323f52";
  }
  // FNV-1a 32-bit hash
  let hash = 0x811c9dc5;
  for (let i = 0; i < name.length; i++) {
    hash ^= name.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  const unsigned = hash >>> 0;
  // Golden-angle distribution across hue wheel for good separation
  const hue = (unsigned * 137.508) % 360;
  const sat = 46 + (unsigned % 22); // 46% - 67%
  const light = 42 + ((unsigned >>> 8) % 15); // 42% - 56%
  return `hsl(${hue.toFixed(1)}, ${sat}%, ${light}%)`;
}

/**
 * 計算幾何的粗略中心點（供點擊側欄政權時定位）
 */
function getFeatureCenter(feature) {
  const geom = feature.geometry;
  if (!geom || !geom.coordinates) return null;
  let minLon = 180, maxLon = -180, minLat = 90, maxLat = -90;
  let count = 0;

  const visitRing = (ring) => {
    for (let i = 0; i < ring.length; i++) {
      const [lon, lat] = ring[i];
      if (lon < minLon) minLon = lon;
      if (lon > maxLon) maxLon = lon;
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
      count++;
    }
  };

  if (geom.type === "Polygon" && geom.coordinates[0]) {
    visitRing(geom.coordinates[0]);
  } else if (geom.type === "MultiPolygon") {
    // Pick largest outer ring by vertex count for representative center
    let bestRing = null;
    for (const poly of geom.coordinates) {
      if (poly[0] && (!bestRing || poly[0].length > bestRing.length)) {
        bestRing = poly[0];
      }
    }
    if (bestRing) visitRing(bestRing);
  }

  if (count === 0) return null;
  return [(minLon + maxLon) / 2, (minLat + maxLat) / 2];
}

/**
 * 計算單一環線的簡易球面面積（處理 ±180° 國際換日線跨界與高緯度收斂）
 */
function computeSphericalRingArea(ring) {
  if (!Array.isArray(ring) || ring.length < 3) return 0;
  const DEG2RAD = Math.PI / 180;
  let sum = 0;
  const n = ring.length;
  for (let i = 0; i < n; i++) {
    const p1 = ring[i];
    const p2 = ring[(i + 1) % n];
    let dLon = (p2[0] - p1[0]) * DEG2RAD;
    if (dLon > Math.PI) dLon -= 2 * Math.PI;
    else if (dLon < -Math.PI) dLon += 2 * Math.PI;
    const lat1 = p1[1] * DEG2RAD;
    const lat2 = p2[1] * DEG2RAD;
    sum += dLon * (2 + Math.sin(lat1) + Math.sin(lat2));
  }
  return Math.abs(sum) * 0.5;
}

/**
 * 估算多邊形球面面積權重（僅用於側欄排序主要勢力）
 */
function estimateFeatureWeight(feature) {
  const geom = feature.geometry;
  if (!geom || !geom.coordinates) return 0;
  const calcPolyArea = (rings) => {
    if (!Array.isArray(rings) || rings.length === 0) return 0;
    let area = computeSphericalRingArea(rings[0]);
    for (let i = 1; i < rings.length; i++) {
      area -= computeSphericalRingArea(rings[i]);
    }
    return Math.max(0, area);
  };
  if (geom.type === "Polygon") {
    return calcPolyArea(geom.coordinates);
  }
  if (geom.type === "MultiPolygon") {
    let total = 0;
    for (const poly of geom.coordinates) {
      total += calcPolyArea(poly);
    }
    return total;
  }
  return 0;
}

export class HistoryController {
  constructor(map) {
    this.map = map;
    this.eras = [];
    this.currentIndex = 5; // 預設 1492 年
    this.cache = new Map();
    this.hoveredFeatureId = null;
    this.isVisible = true;
    this.loadToken = 0;
    this.nameZhMap = {};
    this.nameOverrides = {};
    this.dimLowPrecision = false;
    this.extras = null;

    // DOM elements
    this.slider = document.getElementById("era-slider");
    this.ticksEl = document.getElementById("era-ticks");
    this.prevBtn = document.getElementById("btn-prev-era");
    this.nextBtn = document.getElementById("btn-next-era");
    this.yearLabelEl = document.getElementById("timeline-year-label");
    this.eraNameEl = document.getElementById("timeline-era-name");
    this.panelTitleEl = document.getElementById("panel-era-title");
    this.panelDescEl = document.getElementById("panel-era-desc");
    this.statYearEl = document.getElementById("stat-year");
    this.statPolitiesEl = document.getElementById("stat-polities");
    this.focusedPolityEl = document.getElementById("focused-polity");
    this.polityListEl = document.getElementById("polity-list");
    this.tooltipEl = document.getElementById("hover-tooltip");
    this.tooltipSwatchEl = document.getElementById("tooltip-swatch");
    this.tooltipNameEl = document.getElementById("tooltip-name");
    this.tooltipMetaEl = document.getElementById("tooltip-meta");
    this.loadingEl = document.getElementById("loading-indicator");
    this.loadingTextEl = document.getElementById("loading-text");
    this.dimLowPrecisionCheckbox = document.getElementById("toggle-dim-low-precision");
  }

  async init() {
    this.setupLayers();
    this.bindMapEvents();

    // 並行載入歷史清單與繁體中文名稱對照表（對照表載入失敗不影響主流程）
    const [manifestResp, zhResult] = await Promise.all([
      fetch("./data/history/manifest.json"),
      fetch("./data/history/name_zh.json")
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
    ]);

    if (!manifestResp.ok) {
      throw new Error(`無法載入歷史清單 (${manifestResp.status})`);
    }
    const manifest = await manifestResp.json();
    this.eras = manifest.eras || [];

    if (zhResult && typeof zhResult === "object") {
      if (zhResult.names && typeof zhResult.names === "object") {
        this.nameZhMap = zhResult.names;
        this.nameOverrides =
          zhResult.overrides && typeof zhResult.overrides === "object"
            ? zhResult.overrides
            : {};
      } else {
        this.nameZhMap = zhResult;
      }
    }

    if (this.eras.length === 0) {
      throw new Error("歷史清單為空");
    }

    // 預設選中 1492（若存在），否則中間項
    const idx1492 = this.eras.findIndex((e) => e.year === 1492);
    this.currentIndex = idx1492 >= 0 ? idx1492 : Math.floor(this.eras.length / 2);

    this.slider.min = "0";
    this.slider.max = String(this.eras.length - 1);
    this.slider.value = String(this.currentIndex);

    this.renderTicks();
    this.bindUIEvents();

    // 初始化階段二歷史深度學習模組（事件圖釘、東西方對照、歷史路線動畫）
    this.extras = new HistoryExtrasController(this.map, this);
    await this.extras.init();

    await this.loadEra(this.currentIndex);
  }

  getPolityOverride(rawName) {
    if (!rawName || typeof rawName !== "string") return null;
    const entry = this.nameOverrides[rawName];
    return entry && typeof entry === "object" ? entry : null;
  }

  formatPolityName(rawName, props = null) {
    if (props && props._isAntarctica) {
      const yr = Number(props._eraYear);
      if (yr >= 1960) {
        return "Antarctica — Unclaimed（南極洲・無主權歸屬／受南極條約規範）";
      }
      if (yr >= 1900) {
        return "Antarctica — Unclaimed（南極洲・近代未定主權區）";
      }
    }
    if (rawName === null || rawName === undefined || String(rawName).trim() === "") {
      return "未命名區域";
    }
    const key = String(rawName);
    const override = this.getPolityOverride(key);
    if (override && override.display) {
      return override.display;
    }
    const zh = this.nameZhMap[key];
    if (typeof zh === "string" && zh.trim() !== "") {
      return `${key}（${zh}）`;
    }
    return key;
  }

  setupLayers() {
    this.map.addSource("history-polities", {
      type: "geojson",
      data: { type: "FeatureCollection", features: [] },
    });

    this.map.addLayer(
      {
        id: "history-fill",
        type: "fill",
        source: "history-polities",
        paint: {
          "fill-color": ["get", "_fillColor"],
          "fill-opacity": this.buildFillOpacityExpression(),
        },
      },
      "modern-coastline"
    );

    this.map.addLayer(
      {
        id: "history-outline",
        type: "line",
        source: "history-polities",
        paint: {
          "line-color": this.buildOutlineColorExpression(),
          "line-width": [
            "case",
            ["boolean", ["feature-state", "hover"], false],
            2.2,
            0.6,
          ],
        },
      },
      "modern-coastline"
    );
  }

  buildFillOpacityExpression() {
    if (this.dimLowPrecision) {
      return [
        "case",
        ["boolean", ["feature-state", "hover"], false],
        0.86,
        ["boolean", ["get", "_isUnclaimed"], false],
        0.16,
        ["boolean", ["get", "_isAnomalous"], false],
        0.16,
        ["==", ["get", "_borderPrecision"], 1],
        0.18,
        0.62,
      ];
    }
    return [
      "case",
      ["boolean", ["feature-state", "hover"], false],
      0.86,
      ["boolean", ["get", "_isUnclaimed"], false],
      0.2,
      ["boolean", ["get", "_isAnomalous"], false],
      0.2,
      0.58,
    ];
  }

  buildOutlineColorExpression() {
    if (this.dimLowPrecision) {
      return [
        "case",
        ["boolean", ["feature-state", "hover"], false],
        "#f7d78c",
        ["==", ["get", "_borderPrecision"], 1],
        "rgba(230, 238, 248, 0.12)",
        "rgba(230, 238, 248, 0.34)",
      ];
    }
    return [
      "case",
      ["boolean", ["feature-state", "hover"], false],
      "#f7d78c",
      "rgba(230, 238, 248, 0.28)",
    ];
  }

  applyPrecisionStyle() {
    if (this.map.getLayer("history-fill")) {
      this.map.setPaintProperty("history-fill", "fill-opacity", this.buildFillOpacityExpression());
    }
    if (this.map.getLayer("history-outline")) {
      this.map.setPaintProperty("history-outline", "line-color", this.buildOutlineColorExpression());
    }
  }

  renderTicks() {
    this.ticksEl.innerHTML = "";
    this.eras.forEach((era, idx) => {
      const span = document.createElement("span");
      span.className = "era-tick";
      span.textContent = era.short;
      span.dataset.index = String(idx);
      span.title = `${era.label} — ${era.eraName}`;
      span.addEventListener("click", () => {
        this.selectEra(idx);
      });
      this.ticksEl.appendChild(span);
    });
  }

  bindUIEvents() {
    this.slider.addEventListener("input", (e) => {
      const idx = Number(e.target.value);
      this.selectEra(idx);
    });

    this.prevBtn.addEventListener("click", () => {
      if (this.currentIndex > 0) {
        this.selectEra(this.currentIndex - 1);
      }
    });

    this.nextBtn.addEventListener("click", () => {
      if (this.currentIndex < this.eras.length - 1) {
        this.selectEra(this.currentIndex + 1);
      }
    });

    if (this.dimLowPrecisionCheckbox) {
      this.dimLowPrecisionCheckbox.addEventListener("change", (e) => {
        this.dimLowPrecision = Boolean(e.target.checked);
        this.applyPrecisionStyle();
      });
    }

    window.addEventListener("keydown", (e) => {
      if (!this.isVisible) return;
      if (e.target.tagName === "INPUT" && e.target !== this.slider) return;
      if (e.key === "ArrowLeft" && this.currentIndex > 0) {
        e.preventDefault();
        this.selectEra(this.currentIndex - 1);
      } else if (e.key === "ArrowRight" && this.currentIndex < this.eras.length - 1) {
        e.preventDefault();
        this.selectEra(this.currentIndex + 1);
      }
    });
  }

  bindMapEvents() {
    this.map.on("mousemove", "history-fill", (e) => {
      if (!this.isVisible) return;
      const feature = e.features && e.features[0];
      if (!feature) return;

      this.map.getCanvas().style.cursor = "pointer";

      if (this.hoveredFeatureId !== null && this.hoveredFeatureId !== feature.id) {
        this.map.setFeatureState(
          { source: "history-polities", id: this.hoveredFeatureId },
          { hover: false }
        );
      }

      if (feature.id !== undefined) {
        this.hoveredFeatureId = feature.id;
        this.map.setFeatureState(
          { source: "history-polities", id: feature.id },
          { hover: true }
        );
      }

      this.showTooltip(feature.properties, e.originalEvent);
      this.updateFocusedPolity(feature.properties);
    });

    this.map.on("mouseleave", "history-fill", () => {
      this.map.getCanvas().style.cursor = "";
      if (this.hoveredFeatureId !== null) {
        this.map.setFeatureState(
          { source: "history-polities", id: this.hoveredFeatureId },
          { hover: false }
        );
        this.hoveredFeatureId = null;
      }
      this.hideTooltip();
    });

    this.map.on("click", "history-fill", (e) => {
      if (!this.isVisible) return;
      const feature = e.features && e.features[0];
      if (feature) {
        this.updateFocusedPolity(feature.properties);
      }
    });
  }

  selectEra(index) {
    const clamped = Math.max(0, Math.min(this.eras.length - 1, index));
    if (clamped === this.currentIndex && this.cache.has(this.eras[clamped].file)) {
      return;
    }
    this.currentIndex = clamped;
    this.slider.value = String(clamped);
    this.loadEra(clamped);
  }

  async loadEra(index) {
    const era = this.eras[index];
    if (!era) return;

    const token = ++this.loadToken;
    this.updateTimelineUI(era, index);

    let geojson = this.cache.get(era.file);
    if (!geojson) {
      this.setLoading(true, `載入 ${era.label} 版圖…`);
      try {
        const resp = await fetch(`./data/history/${era.file}`);
        if (!resp.ok) {
          throw new Error(`HTTP ${resp.status}`);
        }
        const raw = await resp.json();
        geojson = this.enrichGeoJSON(raw, era);
        this.cache.set(era.file, geojson);
      } catch (err) {
        console.error("Failed to load era:", era.file, err);
        this.setLoading(false);
        return;
      }
      this.setLoading(false);
    }

    // 避免快速切換滑桿時舊請求覆蓋新狀態
    if (token !== this.loadToken) return;

    // 清除先前的 hover 狀態
    if (this.hoveredFeatureId !== null) {
      this.map.setFeatureState(
        { source: "history-polities", id: this.hoveredFeatureId },
        { hover: false }
      );
      this.hoveredFeatureId = null;
    }
    this.hideTooltip();

    const source = this.map.getSource("history-polities");
    if (source) {
      source.setData(geojson);
    }

    this.updateSidePanel(era, geojson);
    if (this.extras) {
      this.extras.onEraChange(era);
    }
  }

  enrichGeoJSON(raw, era = null) {
    const eraYear = era ? Number(era.year) : null;
    const features = (raw.features || []).map((feat, idx) => {
      const props = feat.properties || {};
      const name = props.NAME || "Unclaimed / Unknown";
      const isUnclaimed = UNCLAIMED_NAMES.has(name);
      const override = this.getPolityOverride(name);
      const isAnomalous = Boolean(override && override.treatAsUnclaimed);
      let isAntarctica = false;
      if (isUnclaimed && eraYear !== null && eraYear >= 1900) {
        const center = getFeatureCenter(feat);
        if (center && center[1] <= -60) {
          isAntarctica = true;
        }
      }
      return {
        ...feat,
        id: idx + 1,
        properties: {
          ...props,
          NAME: name,
          _fillColor: isAnomalous ? "#323f52" : hashPolityColor(name),
          _isUnclaimed: isUnclaimed,
          _isAnomalous: isAnomalous,
          _isAntarctica: isAntarctica,
          _eraYear: eraYear,
          _borderPrecision: Number(props.BORDERPRECISION || 0),
        },
      };
    });
    return {
      type: "FeatureCollection",
      features,
    };
  }

  updateTimelineUI(era, index) {
    this.yearLabelEl.textContent = era.label;
    this.eraNameEl.textContent = era.eraName;
    this.prevBtn.disabled = index <= 0;
    this.nextBtn.disabled = index >= this.eras.length - 1;

    const ticks = this.ticksEl.querySelectorAll(".era-tick");
    ticks.forEach((el, i) => {
      el.classList.toggle("active", i === index);
    });
  }

  updateSidePanel(era, geojson) {
    this.panelTitleEl.textContent = `${era.label}`;
    this.panelDescEl.textContent = `${era.eraName}。資料切片對應檔案：${era.file}。滑鼠移入版圖可檢視政權與疆界精度資訊。`;
    this.statYearEl.textContent = era.short;
    this.statPolitiesEl.textContent = String(era.polityCount);

    this.focusedPolityEl.className = "focused-polity empty";
    this.focusedPolityEl.textContent = "將滑鼠移至任意歷史版圖上查看詳情";

    // 聚合並排序主要命名勢力（取前 10；排除未歸屬與上游異常標記區塊）
    const polityMap = new Map();
    for (const feat of geojson.features) {
      const props = feat.properties;
      if (props._isUnclaimed || props._isAnomalous) continue;
      const key = props.NAME;
      const weight = estimateFeatureWeight(feat);
      const existing = polityMap.get(key);
      if (!existing) {
        polityMap.set(key, {
          name: key,
          color: props._fillColor,
          weight,
          sampleFeature: feat,
        });
      } else {
        existing.weight += weight;
        if (weight > estimateFeatureWeight(existing.sampleFeature)) {
          existing.sampleFeature = feat;
        }
      }
    }

    const topPolities = Array.from(polityMap.values())
      .sort((a, b) => b.weight - a.weight)
      .slice(0, 10);

    this.polityListEl.innerHTML = "";
    for (const item of topPolities) {
      const displayName = this.formatPolityName(item.name);
      const li = document.createElement("li");
      li.className = "polity-item";
      li.title = displayName;
      li.innerHTML = `<span class="swatch" style="background:${item.color}"></span><span class="polity-item-name"></span>`;
      li.querySelector(".polity-item-name").textContent = displayName;
      li.addEventListener("click", () => {
        this.updateFocusedPolity(item.sampleFeature.properties);
        const center = getFeatureCenter(item.sampleFeature);
        if (center) {
          this.map.flyTo({
            center,
            zoom: Math.max(this.map.getZoom(), 2.6),
            duration: 900,
          });
        }
      });
      this.polityListEl.appendChild(li);
    }
  }

  updateFocusedPolity(props) {
    const era = this.eras[this.currentIndex];
    const rawName = props.NAME || "";
    const displayName = this.formatPolityName(rawName, props);
    const override = this.getPolityOverride(rawName);
    const color = props._fillColor || "#888";
    const subjecto = props.SUBJECTO && props.SUBJECTO !== rawName ? props.SUBJECTO : null;
    const precision = props.BORDERPRECISION
      ? BORDER_PRECISION_LABELS[props.BORDERPRECISION] || `等級 ${props.BORDERPRECISION}`
      : null;

    this.focusedPolityEl.className = "focused-polity";
    this.focusedPolityEl.innerHTML = "";

    const titleRow = document.createElement("div");
    titleRow.className = "focused-polity-name";
    const swatch = document.createElement("span");
    swatch.className = "swatch";
    swatch.style.background = color;
    const nameSpan = document.createElement("span");
    nameSpan.textContent = displayName;
    titleRow.append(swatch, nameSpan);

    const metaDiv = document.createElement("div");
    metaDiv.className = "focused-polity-meta";
    const lines = [`時期：${era ? era.label : "--"}`];
    if (subjecto) lines.push(`隸屬／宗主：${this.formatPolityName(subjecto)}`);
    if (precision) lines.push(`疆界精度：${precision}`);
    metaDiv.textContent = lines.join(" ｜ ");

    this.focusedPolityEl.append(titleRow, metaDiv);

    if (override && override.note) {
      const noteDiv = document.createElement("div");
      noteDiv.className = "focused-polity-note";
      noteDiv.textContent = `資料異常說明：${override.note}`;
      this.focusedPolityEl.append(noteDiv);
    }
  }

  showTooltip(props, mouseEvent) {
    const era = this.eras[this.currentIndex];
    const rawName = props.NAME || "";
    const override = this.getPolityOverride(rawName);
    this.tooltipSwatchEl.style.background = props._fillColor || "#888";
    this.tooltipNameEl.textContent = this.formatPolityName(rawName, props);

    const metaLines = [];
    if (era) metaLines.push(`年份：${era.label}`);
    if (props.SUBJECTO && props.SUBJECTO !== rawName) {
      metaLines.push(`宗主／勢力圈：${this.formatPolityName(props.SUBJECTO)}`);
    }
    if (props.BORDERPRECISION !== undefined && props.BORDERPRECISION !== null) {
      const label = BORDER_PRECISION_LABELS[props.BORDERPRECISION] || `等級 ${props.BORDERPRECISION}`;
      metaLines.push(`精度：${label}`);
    }
    if (override && override.note) {
      metaLines.push(`備註：${override.note}`);
    }
    this.tooltipMetaEl.innerHTML = metaLines
      .map((line) => `<div>${escapeHtml(line)}</div>`)
      .join("");

    // 避免提示卡超出視窗邊界
    const pad = 16;
    let x = mouseEvent.clientX;
    let y = mouseEvent.clientY;
    if (x + 280 > window.innerWidth) {
      x = Math.max(pad, x - 275);
    }
    if (y + 110 > window.innerHeight) {
      y = Math.max(pad, y - 105);
    }

    this.tooltipEl.style.left = `${x}px`;
    this.tooltipEl.style.top = `${y}px`;
    this.tooltipEl.classList.remove("hidden");
  }

  hideTooltip() {
    this.tooltipEl.classList.add("hidden");
  }

  setLoading(show, text = "載入中…") {
    this.loadingTextEl.textContent = text;
    this.loadingEl.classList.toggle("hidden", !show);
  }

  setVisible(visible) {
    this.isVisible = visible;
    const vis = visible ? "visible" : "none";
    if (this.map.getLayer("history-fill")) {
      this.map.setLayoutProperty("history-fill", "visibility", vis);
    }
    if (this.map.getLayer("history-outline")) {
      this.map.setLayoutProperty("history-outline", "visibility", vis);
    }
    if (!visible) {
      this.hideTooltip();
    }
    if (this.extras) {
      this.extras.setVisible(visible);
    }
  }

  getCurrentEra() {
    return this.eras[this.currentIndex] || null;
  }
}

function escapeHtml(str) {
  return String(str)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}
