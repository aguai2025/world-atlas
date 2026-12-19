/**
 * js/main.js
 * 地圖引擎初始化（MapLibre GL JS v5）、3D/2D 投影切換、歷史/地理模式切換
 */

import { HistoryController } from "./history.js";
import { GeographyController } from "./geography.js";

/**
 * 檢查是否直接以 file:// 雙擊開啟 index.html，若是則顯示中文防呆提示並中止地圖載入
 */
function showFileProtocolWarning() {
  const overlay = document.getElementById("file-protocol-overlay");
  if (overlay) {
    overlay.classList.remove("hidden");
  }
  const titleEl = document.getElementById("panel-era-title");
  if (titleEl) {
    titleEl.textContent = "需以本機伺服器開啟";
  }
}

if (window.location.protocol === "file:") {
  showFileProtocolWarning();
} else {
  initWorldAtlas();
}

function initWorldAtlas() {
const INITIAL_CENTER = [25, 24];
const INITIAL_ZOOM = 1.85;

let currentMode = "history";
let currentProjection = "globe";
let historyController = null;
let geographyController = null;

// UI Elements
const btnModeHistory = document.getElementById("btn-mode-history");
const btnModeGeography = document.getElementById("btn-mode-geography");
const btnProjGlobe = document.getElementById("btn-proj-globe");
const btnProjMercator = document.getElementById("btn-proj-mercator");
const btnTogglePanel = document.getElementById("btn-toggle-panel");
const btnBackToHistory = document.getElementById("btn-back-to-history");

const sidePanel = document.getElementById("side-panel");
const panelEyebrow = document.getElementById("panel-eyebrow");
const panelTitle = document.getElementById("panel-era-title");
const panelHistoryContent = document.getElementById("panel-history-content");
const panelGeographyContent = document.getElementById("panel-geography-content");
const historyDock = document.getElementById("history-dock");
const historyAttributionText = document.getElementById("history-attribution-text");
const geoAttributionText = document.getElementById("geo-attribution-text");
const footerDisclaimer = document.getElementById("footer-disclaimer");

/**
 * 建立純離線向量底圖 Style（Natural Earth 110m 陸地＋海岸線＋30° 經緯網格）
 */
function buildOfflineMapStyle() {
  return {
    version: 8,
    projection: {
      type: "globe",
    },
    sky: {
      "sky-color": "#060e1c",
      "sky-horizon-blend": 0.45,
      "horizon-color": "#173459",
      "horizon-fog-blend": 0.5,
      "fog-color": "#0b1a30",
      "fog-ground-blend": 0.25,
      "atmosphere-blend": [
        "interpolate",
        ["linear"],
        ["zoom"],
        0,
        0.95,
        5,
        0.25,
        7,
        0,
      ],
    },
    sources: {
      graticule: {
        type: "geojson",
        data: "./data/graticule.geojson",
      },
      "modern-land": {
        type: "geojson",
        data: "./data/ne_110m_land.geojson",
      },
      "modern-coastline": {
        type: "geojson",
        data: "./data/ne_110m_coastline.geojson",
      },
    },
    layers: [
      {
        id: "ocean-background",
        type: "background",
        paint: {
          "background-color": "#0a192e",
        },
      },
      {
        id: "graticule-lines",
        type: "line",
        source: "graticule",
        paint: {
          "line-color": "rgba(130, 170, 215, 0.14)",
          "line-width": 0.8,
        },
      },
      {
        id: "modern-land-fill",
        type: "fill",
        source: "modern-land",
        paint: {
          "fill-color": "#1a2636",
          "fill-opacity": 0.96,
        },
      },
      {
        id: "modern-coastline",
        type: "line",
        source: "modern-coastline",
        paint: {
          "line-color": "#4f7296",
          "line-width": [
            "interpolate",
            ["linear"],
            ["zoom"],
            1,
            0.7,
            5,
            1.4,
          ],
          "line-opacity": 0.82,
        },
      },
    ],
  };
}

const map = new maplibregl.Map({
  container: "map",
  style: buildOfflineMapStyle(),
  center: INITIAL_CENTER,
  zoom: INITIAL_ZOOM,
  minZoom: 0.8,
  maxZoom: 8,
  attributionControl: false,
});

// 內建縮放／指北針與 GlobeControl
map.addControl(new maplibregl.NavigationControl({ showCompass: true }), "top-right");
if (typeof maplibregl.GlobeControl === "function") {
  map.addControl(new maplibregl.GlobeControl(), "top-right");
}

function setProjectionMode(projType) {
  currentProjection = projType === "mercator" ? "mercator" : "globe";
  if (typeof map.setProjection === "function") {
    map.setProjection({ type: currentProjection });
  }
  syncProjectionButtons();
}

function syncProjectionButtons() {
  const isGlobe = currentProjection === "globe";
  btnProjGlobe.classList.toggle("active", isGlobe);
  btnProjGlobe.setAttribute("aria-pressed", String(isGlobe));
  btnProjMercator.classList.toggle("active", !isGlobe);
  btnProjMercator.setAttribute("aria-pressed", String(!isGlobe));
}

function setAppMode(mode) {
  currentMode = mode === "geography" ? "geography" : "history";
  const isHistory = currentMode === "history";

  btnModeHistory.classList.toggle("active", isHistory);
  btnModeHistory.setAttribute("aria-selected", String(isHistory));
  btnModeGeography.classList.toggle("active", !isHistory);
  btnModeGeography.setAttribute("aria-selected", String(!isHistory));

  document.body.classList.toggle("mode-geography", !isHistory);
  panelHistoryContent.classList.toggle("hidden", !isHistory);
  panelGeographyContent.classList.toggle("hidden", isHistory);
  historyDock.classList.toggle("geo-compact", !isHistory);
  historyDock.classList.remove("dimmed");
  if (historyAttributionText) historyAttributionText.classList.toggle("hidden", !isHistory);
  if (geoAttributionText) geoAttributionText.classList.toggle("hidden", isHistory);
  if (footerDisclaimer) {
    footerDisclaimer.textContent = isHistory
      ? "※ 古代疆界多為學界推估示意，不代表精確國界。"
      : "※ 極區（>85.05°）以貼圖邊緣代表色填補；懸停數值由 WGS84 網格即時查詢。";
  }

  if (isHistory) {
    panelEyebrow.textContent = "歷史切片";
    const era = historyController ? historyController.getCurrentEra() : null;
    if (era) panelTitle.textContent = era.label;
  } else {
    panelEyebrow.textContent = "自然地理";
  }

  if (historyController) {
    historyController.setVisible(isHistory);
  }
  if (geographyController) {
    geographyController.setVisible(!isHistory);
  }
}

// 綁定頂部與側欄按鈕事件
btnProjGlobe.addEventListener("click", () => setProjectionMode("globe"));
btnProjMercator.addEventListener("click", () => setProjectionMode("mercator"));

btnModeHistory.addEventListener("click", () => setAppMode("history"));
btnModeGeography.addEventListener("click", () => setAppMode("geography"));
if (btnBackToHistory) {
  btnBackToHistory.addEventListener("click", () => setAppMode("history"));
}

btnTogglePanel.addEventListener("click", () => {
  sidePanel.classList.toggle("collapsed");
});

// 若使用者點擊 MapLibre 右上角內建 GlobeControl，也同步更新頂部切換鈕狀態
map.on("projectiontransition", () => {
  const proj = typeof map.getProjection === "function" ? map.getProjection() : null;
  if (proj && proj.type) {
    currentProjection = proj.type === "globe" ? "globe" : "mercator";
    syncProjectionButtons();
  }
});

map.on("load", async () => {
  // 確保初始為 3D globe 投影
  setProjectionMode("globe");

  historyController = new HistoryController(map);
  try {
    await historyController.init();
  } catch (err) {
    console.error("HistoryController init error:", err);
  }

  geographyController = new GeographyController(map);
  try {
    await geographyController.init();
  } catch (err) {
    console.error("GeographyController init error:", err);
  }
});

// 提供唯讀狀態存取供測試驗證
window.__worldAtlas = {
  getMap: () => map,
  getMode: () => currentMode,
  setMode: (mode) => setAppMode(mode),
  getProjection: () => currentProjection,
  setProjection: (p) => setProjectionMode(p),
  getCurrentEra: () => (historyController ? historyController.getCurrentEra() : null),
  selectEra: (idx) => (historyController ? historyController.selectEra(idx) : undefined),
  getHistoryController: () => historyController,
  getGeographyController: () => geographyController,
  getGeoDynamicsController: () => (geographyController ? geographyController.dynamicsController : null),
};
}
