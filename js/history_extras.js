/**
 * js/history_extras.js
 * 階段二：歷史深度學習模組
 * - 關鍵事件圖釘（Event Pins）與 3 行重點卡片（時間／起因／影響）
 * - 同時期「東西方對照欄」（可收合，隨年代滑桿同步更新）
 * - 4 條經典歷史路線動態虛線（line-dasharray 動畫）、方向箭頭與點擊簡介卡片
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

const ROUTE_IDS_ORDER = ["silk_road", "zheng_he", "magellan", "mongol_westward"];

export class HistoryExtrasController {
  constructor(map, historyController) {
    this.map = map;
    this.historyController = historyController;

    this.eventsData = [];
    this.comparisonData = null;
    this.routesGeoJSON = null;
    this.routeMap = new Map();

    this.currentEra = null;
    this.isVisible = true;
    this.showEventPins = true;
    this.autoRoutesByEra = true;
    this.activeRouteIds = new Set();

    this.activePopup = null;
    this.animFrameId = null;
    this.animStep = 0;
    this.lastAnimTime = 0;

    // DOM containers (minimal hooks in index.html)
    this.eventsMount = document.getElementById("extras-events-section");
    this.comparisonMount = document.getElementById("extras-comparison-section");
    this.routesMount = document.getElementById("extras-routes-section");
  }

  async init() {
    const [eventsRes, compRes, routesRes] = await Promise.all([
      fetch("./data/history_events.json")
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
      fetch("./data/era_comparison.json")
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
      fetch("./data/history_routes.geojson")
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null),
    ]);

    if (eventsRes && Array.isArray(eventsRes.events)) {
      this.eventsData = eventsRes.events;
    }
    if (compRes && compRes.eras) {
      this.comparisonData = compRes;
    }
    if (routesRes && Array.isArray(routesRes.features)) {
      this.routesGeoJSON = routesRes;
      for (const feat of routesRes.features) {
        const id = feat.properties && feat.properties.id;
        if (id) this.routeMap.set(id, feat);
      }
    }

    this.registerArrowIcon();
    this.setupMapLayers();
    this.bindMapEvents();
    this.renderPanelControls();
  }

  /**
   * 透過離屏 Canvas 繪製 SDF 方向箭頭圖示，避免依賴外部字型 glyphs
   */
  registerArrowIcon() {
    if (this.map.hasImage("route-arrow")) return;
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
      "route-arrow",
      { width: size, height: size, data: new Uint8Array(imgData.data.buffer) },
      { sdf: true }
    );
  }

  setupMapLayers() {
    // 1. 歷史路線 Source 與 Layers
    this.map.addSource("history-routes", {
      type: "geojson",
      data: { type: "FeatureCollection", features: [] },
    });

    this.map.addLayer({
      id: "history-routes-glow",
      type: "line",
      source: "history-routes",
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": ["get", "color"],
        "line-width": 6,
        "line-opacity": 0.22,
      },
    });

    this.map.addLayer({
      id: "history-routes-base",
      type: "line",
      source: "history-routes",
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": ["get", "color"],
        "line-width": 2.2,
        "line-opacity": 0.38,
      },
    });

    this.map.addLayer({
      id: "history-routes-dash",
      type: "line",
      source: "history-routes",
      layout: { "line-cap": "butt", "line-join": "round" },
      paint: {
        "line-color": ["get", "color"],
        "line-width": 3,
        "line-opacity": 0.96,
        "line-dasharray": DASH_ARRAY_SEQUENCE[0],
      },
    });

    this.map.addLayer({
      id: "history-routes-arrows",
      type: "symbol",
      source: "history-routes",
      layout: {
        "symbol-placement": "line",
        "symbol-spacing": 90,
        "icon-image": "route-arrow",
        "icon-size": 0.58,
        "icon-rotation-alignment": "map",
        "icon-allow-overlap": true,
        "icon-ignore-placement": true,
      },
      paint: {
        "icon-color": ["get", "color"],
        "icon-halo-color": "#060b14",
        "icon-halo-width": 1.2,
        "icon-opacity": 0.95,
      },
    });

    // 透明加寬點擊感應層，方便點擊路線查看簡介
    this.map.addLayer({
      id: "history-routes-hit",
      type: "line",
      source: "history-routes",
      layout: { "line-cap": "round", "line-join": "round" },
      paint: {
        "line-color": "#ffffff",
        "line-width": 14,
        "line-opacity": 0,
      },
    });

    // 2. 關鍵事件圖釘 Source 與 Layers（原生 circle 圖層確保 3D/2D 零錯位與自動背面遮蔽）
    this.map.addSource("history-events", {
      type: "geojson",
      data: { type: "FeatureCollection", features: [] },
    });

    this.map.addLayer({
      id: "history-events-halo",
      type: "circle",
      source: "history-events",
      paint: {
        "circle-radius": 13,
        "circle-color": "#f59e0b",
        "circle-opacity": 0.24,
        "circle-stroke-width": 1.2,
        "circle-stroke-color": "rgba(253, 224, 71, 0.55)",
      },
    });

    this.map.addLayer({
      id: "history-events-pin",
      type: "circle",
      source: "history-events",
      paint: {
        "circle-radius": 7,
        "circle-color": "#f59e0b",
        "circle-stroke-width": 2.2,
        "circle-stroke-color": "#0b121e",
      },
    });

    this.map.addLayer({
      id: "history-events-core",
      type: "circle",
      source: "history-events",
      paint: {
        "circle-radius": 2.6,
        "circle-color": "#fffbeb",
      },
    });
  }

  bindMapEvents() {
    // 事件圖釘點擊：開啟 3 行重點卡片
    this.map.on("click", "history-events-pin", (e) => {
      if (!this.isVisible || !this.showEventPins) return;
      const feat = e.features && e.features[0];
      if (!feat) return;
      if (e.originalEvent) e.originalEvent.stopPropagation();
      this.openEventCard(feat.properties, feat.geometry.coordinates);
    });

    this.map.on("mouseenter", "history-events-pin", () => {
      if (!this.isVisible) return;
      this.map.getCanvas().style.cursor = "pointer";
    });

    this.map.on("mouseleave", "history-events-pin", () => {
      this.map.getCanvas().style.cursor = "";
    });

    // 歷史路線點擊：開啟路線簡介卡片（若同一點點到事件圖釘則由事件優先）
    this.map.on("click", "history-routes-hit", (e) => {
      if (!this.isVisible) return;
      const pinHits = this.map.queryRenderedFeatures(e.point, {
        layers: ["history-events-pin"],
      });
      if (pinHits && pinHits.length > 0) return;

      const feat = e.features && e.features[0];
      if (!feat) return;
      if (e.originalEvent) e.originalEvent.stopPropagation();
      this.openRouteCard(feat.properties, [e.lngLat.lng, e.lngLat.lat]);
    });

    this.map.on("mouseenter", "history-routes-hit", () => {
      if (!this.isVisible) return;
      this.map.getCanvas().style.cursor = "pointer";
    });

    this.map.on("mouseleave", "history-routes-hit", () => {
      this.map.getCanvas().style.cursor = "";
    });
  }

  renderPanelControls() {
    // 1. 關鍵事件圖釘區塊
    if (this.eventsMount) {
      this.eventsMount.innerHTML = `
        <details class="extras-accordion" id="event-pins-panel" open>
          <summary class="extras-summary">
            <span>關鍵事件圖釘</span>
            <span class="extras-badge" id="event-pins-count">0</span>
          </summary>
          <div class="extras-body">
            <label class="filter-toggle extras-compact-toggle" for="toggle-event-pins">
              <input type="checkbox" id="toggle-event-pins" checked />
              <span>在地圖顯示本時期事件圖釘</span>
            </label>
            <ul id="era-event-list" class="era-event-list"></ul>
          </div>
        </details>
      `;
      const togglePins = document.getElementById("toggle-event-pins");
      if (togglePins) {
        togglePins.addEventListener("change", (e) => {
          this.setEventPinsVisible(Boolean(e.target.checked));
        });
      }
    }

    // 2. 東西方對照欄（可收合）
    if (this.comparisonMount) {
      this.comparisonMount.innerHTML = `
        <details class="extras-accordion" id="era-comparison-panel" open>
          <summary class="extras-summary">
            <span>同時期東西方對照</span>
            <span class="extras-badge" id="comparison-year-badge">--</span>
          </summary>
          <div class="extras-body">
            <div id="era-comparison-list" class="comparison-list"></div>
          </div>
        </details>
      `;
    }

    // 3. 歷史路線動畫區塊（可收合）
    if (this.routesMount) {
      const routeItemsHtml = ROUTE_IDS_ORDER.map((id) => {
        const feat = this.routeMap.get(id);
        if (!feat) return "";
        const p = feat.properties;
        return `
          <div class="route-row" data-route-id="${escapeHtml(id)}">
            <label class="route-check-label">
              <input type="checkbox" class="route-checkbox" data-route-id="${escapeHtml(id)}" />
              <span class="route-swatch" style="--route-color:${escapeHtml(p.color)}"></span>
              <span class="route-label-text">
                <span class="route-name">${escapeHtml(p.shortName || p.name)}</span>
                <span class="route-period">${escapeHtml(p.period)}</span>
              </span>
            </label>
            <button type="button" class="route-info-btn" data-route-focus="${escapeHtml(id)}" title="定位並查看路線簡介">簡介</button>
          </div>
        `;
      }).join("");

      this.routesMount.innerHTML = `
        <details class="extras-accordion" id="history-routes-panel" open>
          <summary class="extras-summary">
            <span>歷史路線動畫</span>
            <span class="extras-badge" id="routes-active-count">0</span>
          </summary>
          <div class="extras-body">
            <label class="filter-toggle extras-compact-toggle" for="toggle-routes-auto">
              <input type="checkbox" id="toggle-routes-auto" checked />
              <span>依年代自動顯示對應路線</span>
            </label>
            <div class="route-list" id="route-controls-list">
              ${routeItemsHtml}
            </div>
            <div class="routes-disclaimer">※ 採動態虛線與方向箭頭標示歷史路線示意，點擊地圖路線可查看簡介。</div>
          </div>
        </details>
      `;

      const autoToggle = document.getElementById("toggle-routes-auto");
      if (autoToggle) {
        autoToggle.addEventListener("change", (e) => {
          this.autoRoutesByEra = Boolean(e.target.checked);
          if (this.autoRoutesByEra && this.currentEra) {
            this.syncRoutesToEra(this.currentEra.year);
          }
        });
      }

      const checkboxes = this.routesMount.querySelectorAll(".route-checkbox");
      checkboxes.forEach((cb) => {
        cb.addEventListener("change", (e) => {
          const rid = e.target.dataset.routeId;
          // 手動切換任一路線時，關閉「依年代自動顯示」以避免覆蓋使用者選擇
          if (this.autoRoutesByEra) {
            this.autoRoutesByEra = false;
            if (autoToggle) autoToggle.checked = false;
          }
          if (e.target.checked) {
            this.activeRouteIds.add(rid);
          } else {
            this.activeRouteIds.delete(rid);
          }
          this.updateRoutesLayer();
        });
      });

      const infoBtns = this.routesMount.querySelectorAll(".route-info-btn");
      infoBtns.forEach((btn) => {
        btn.addEventListener("click", () => {
          const rid = btn.dataset.routeFocus;
          this.focusRoute(rid);
        });
      });
    }
  }

  /**
   * 當主歷史控制器切換年代時呼叫
   */
  onEraChange(era) {
    if (!era) return;
    this.currentEra = era;
    this.closePopup();

    this.updateEventsForEra(era.year);
    this.updateComparisonForEra(era);

    if (this.autoRoutesByEra) {
      this.syncRoutesToEra(era.year);
    }
  }

  updateEventsForEra(year) {
    const matched = this.eventsData.filter((ev) => Number(ev.eraYear) === Number(year));
    const fc = {
      type: "FeatureCollection",
      features: matched.map((ev) => ({
        type: "Feature",
        geometry: {
          type: "Point",
          coordinates: ev.coordinates,
        },
        properties: {
          id: ev.id,
          title: ev.title,
          date: ev.date,
          location: ev.location,
          category: ev.category,
          cause: ev.cause,
          impact: ev.impact,
          eraYear: ev.eraYear,
        },
      })),
    };

    const src = this.map.getSource("history-events");
    if (src) src.setData(fc);

    const countEl = document.getElementById("event-pins-count");
    if (countEl) countEl.textContent = String(matched.length);

    const listEl = document.getElementById("era-event-list");
    if (listEl) {
      listEl.innerHTML = "";
      if (matched.length === 0) {
        listEl.innerHTML = `<li class="era-event-empty">本時期無額外事件圖釘</li>`;
      } else {
        for (const ev of matched) {
          const li = document.createElement("li");
          li.className = "era-event-item";
          li.dataset.eventId = ev.id;
          li.innerHTML = `
            <span class="event-pin-dot"></span>
            <span class="event-item-body">
              <span class="event-item-title">${escapeHtml(ev.title)}</span>
              <span class="event-item-date">${escapeHtml(ev.date)}</span>
            </span>
          `;
          li.addEventListener("click", () => {
            if (!this.showEventPins) {
              this.setEventPinsVisible(true);
              const cb = document.getElementById("toggle-event-pins");
              if (cb) cb.checked = true;
            }
            this.map.flyTo({
              center: ev.coordinates,
              zoom: Math.max(this.map.getZoom(), 3.2),
              duration: 850,
            });
            this.openEventCard(ev, ev.coordinates);
          });
          listEl.appendChild(li);
        }
      }
    }
  }

  updateComparisonForEra(era) {
    const badge = document.getElementById("comparison-year-badge");
    if (badge) badge.textContent = era.short;

    const container = document.getElementById("era-comparison-list");
    if (!container || !this.comparisonData) return;

    const eraRow = this.comparisonData.eras[String(era.year)];
    if (!eraRow) {
      container.innerHTML = `<div class="era-event-empty">尚無此年代東西方對照資料</div>`;
      return;
    }

    const regions = this.comparisonData.regions || [];
    container.innerHTML = regions
      .map((reg) => {
        const text = eraRow[reg.key] || "—";
        return `
          <div class="comparison-row" data-region="${escapeHtml(reg.key)}">
            <span class="comparison-region">${escapeHtml(reg.label)}</span>
            <span class="comparison-text">${escapeHtml(text)}</span>
          </div>
        `;
      })
      .join("");
  }

  syncRoutesToEra(year) {
    this.activeRouteIds.clear();
    if (this.routesGeoJSON && Array.isArray(this.routesGeoJSON.features)) {
      for (const feat of this.routesGeoJSON.features) {
        const p = feat.properties || {};
        if (Array.isArray(p.activeEras) && p.activeEras.includes(Number(year))) {
          this.activeRouteIds.add(p.id);
        }
      }
    }
    this.syncRouteCheckboxes();
    this.updateRoutesLayer();
  }

  syncRouteCheckboxes() {
    if (!this.routesMount) return;
    const checkboxes = this.routesMount.querySelectorAll(".route-checkbox");
    checkboxes.forEach((cb) => {
      cb.checked = this.activeRouteIds.has(cb.dataset.routeId);
    });
  }

  updateRoutesLayer() {
    const features = [];
    if (this.routesGeoJSON && Array.isArray(this.routesGeoJSON.features)) {
      for (const feat of this.routesGeoJSON.features) {
        if (this.activeRouteIds.has(feat.properties.id)) {
          features.push(feat);
        }
      }
    }

    const src = this.map.getSource("history-routes");
    if (src) {
      src.setData({ type: "FeatureCollection", features });
    }

    const countEl = document.getElementById("routes-active-count");
    if (countEl) countEl.textContent = String(features.length);

    if (this.isVisible && features.length > 0) {
      this.startDashAnimation();
    } else {
      this.stopDashAnimation();
    }
  }

  startDashAnimation() {
    if (this.animFrameId !== null) return;
    const step = (timestamp) => {
      if (!this.isVisible || this.activeRouteIds.size === 0) {
        this.animFrameId = null;
        return;
      }
      if (timestamp - this.lastAnimTime >= 110) {
        this.lastAnimTime = timestamp;
        this.animStep = (this.animStep + 1) % DASH_ARRAY_SEQUENCE.length;
        if (this.map.getLayer("history-routes-dash")) {
          this.map.setPaintProperty(
            "history-routes-dash",
            "line-dasharray",
            DASH_ARRAY_SEQUENCE[this.animStep]
          );
        }
      }
      this.animFrameId = requestAnimationFrame(step);
    };
    this.animFrameId = requestAnimationFrame(step);
  }

  stopDashAnimation() {
    if (this.animFrameId !== null) {
      cancelAnimationFrame(this.animFrameId);
      this.animFrameId = null;
    }
  }

  focusRoute(routeId) {
    const feat = this.routeMap.get(routeId);
    if (!feat) return;
    if (!this.activeRouteIds.has(routeId)) {
      this.autoRoutesByEra = false;
      const autoToggle = document.getElementById("toggle-routes-auto");
      if (autoToggle) autoToggle.checked = false;
      this.activeRouteIds.add(routeId);
      this.syncRouteCheckboxes();
      this.updateRoutesLayer();
    }

    const midpoint = getRouteMidpoint(feat.geometry);
    if (midpoint) {
      this.map.flyTo({
        center: midpoint,
        zoom: Math.max(this.map.getZoom(), 2.2),
        duration: 850,
      });
      this.openRouteCard(feat.properties, midpoint);
    }
  }

  /**
   * 顯示關鍵事件「3 行重點卡片」（時間／起因／影響）
   */
  openEventCard(props, coordinates) {
    this.closePopup();
    const html = `
      <div class="atlas-card atlas-event-card">
        <div class="atlas-card-head">
          <span class="atlas-card-badge">${escapeHtml(props.category || "關鍵事件")}</span>
          <span class="atlas-card-loc">${escapeHtml(props.location || "")}</span>
        </div>
        <h3 class="atlas-card-title">${escapeHtml(props.title || "")}</h3>
        <div class="atlas-card-rows">
          <div class="atlas-card-row"><strong>時間：</strong><span>${escapeHtml(props.date || "")}</span></div>
          <div class="atlas-card-row"><strong>起因：</strong><span>${escapeHtml(props.cause || "")}</span></div>
          <div class="atlas-card-row"><strong>影響：</strong><span>${escapeHtml(props.impact || "")}</span></div>
        </div>
      </div>
    `;

    this.activePopup = new maplibregl.Popup({
      className: "atlas-popup",
      closeButton: true,
      closeOnClick: true,
      maxWidth: "330px",
      offset: 12,
    })
      .setLngLat(coordinates)
      .setHTML(html)
      .addTo(this.map);
  }

  /**
   * 顯示歷史路線簡介卡片
   */
  openRouteCard(props, coordinates) {
    this.closePopup();
    const color = props.color || "#38bdf8";
    const html = `
      <div class="atlas-card atlas-route-card">
        <div class="atlas-card-head">
          <span class="atlas-card-badge" style="border-color:${escapeHtml(color)};color:${escapeHtml(color)}">歷史路線</span>
          <span class="atlas-card-loc">${escapeHtml(props.period || "")}</span>
        </div>
        <h3 class="atlas-card-title">${escapeHtml(props.name || "")}</h3>
        <div class="atlas-card-rows">
          <div class="atlas-card-row"><strong>走向：</strong><span>${escapeHtml(props.direction || "")}</span></div>
          <div class="atlas-card-row"><strong>簡介：</strong><span>${escapeHtml(props.summary || "")}</span></div>
        </div>
        <div class="atlas-card-disclaimer">※ ${escapeHtml(props.disclaimer || "歷史路線示意")}</div>
      </div>
    `;

    this.activePopup = new maplibregl.Popup({
      className: "atlas-popup",
      closeButton: true,
      closeOnClick: true,
      maxWidth: "340px",
      offset: 10,
    })
      .setLngLat(coordinates)
      .setHTML(html)
      .addTo(this.map);
  }

  closePopup() {
    if (this.activePopup) {
      this.activePopup.remove();
      this.activePopup = null;
    }
  }

  setEventPinsVisible(show) {
    this.showEventPins = show;
    this.applyLayerVisibilities();
    if (!show) this.closePopup();
  }

  setVisible(visible) {
    this.isVisible = visible;
    this.applyLayerVisibilities();
    if (!visible) {
      this.closePopup();
      this.stopDashAnimation();
    } else if (this.activeRouteIds.size > 0) {
      this.startDashAnimation();
    }
  }

  applyLayerVisibilities() {
    const pinVis = this.isVisible && this.showEventPins ? "visible" : "none";
    for (const id of ["history-events-halo", "history-events-pin", "history-events-core"]) {
      if (this.map.getLayer(id)) {
        this.map.setLayoutProperty(id, "visibility", pinVis);
      }
    }

    const routeVis = this.isVisible ? "visible" : "none";
    for (const id of [
      "history-routes-glow",
      "history-routes-base",
      "history-routes-dash",
      "history-routes-arrows",
      "history-routes-hit",
    ]) {
      if (this.map.getLayer(id)) {
        this.map.setLayoutProperty(id, "visibility", routeVis);
      }
    }
  }

  // 供測試或程式化操作查詢目前狀態
  getState() {
    return {
      showEventPins: this.showEventPins,
      autoRoutesByEra: this.autoRoutesByEra,
      activeRoutes: Array.from(this.activeRouteIds),
      currentEraYear: this.currentEra ? this.currentEra.year : null,
      visibleEventsCount: this.currentEra
        ? this.eventsData.filter((e) => Number(e.eraYear) === Number(this.currentEra.year)).length
        : 0,
    };
  }
}

function getRouteMidpoint(geometry) {
  if (!geometry || !geometry.coordinates) return null;
  let line = null;
  if (geometry.type === "LineString") {
    line = geometry.coordinates;
  } else if (geometry.type === "MultiLineString" && geometry.coordinates.length > 0) {
    line = geometry.coordinates[0];
  }
  if (!line || line.length === 0) return null;
  return line[Math.floor(line.length / 2)];
}

function escapeHtml(str) {
  return String(str)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}
