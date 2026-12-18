(() => {
  "use strict";

  const GROUPS = [
    ["Books", "--c-books"],
    ["People", "--c-people"],
    ["Places", "--c-places"],
    ["Events", "--c-events"],
    ["Themes", "--c-themes"],
    ["Timelines", "--c-timelines"],
    ["Quotes", "--c-quotes"],
    ["Source Text", "--c-source"],
    ["Home", "--c-home"],
  ];
  // Where each category settles in the overview layout (graph units)
  const CLUSTERS = {
    Books: [0, 0],
    People: [-560, 10],
    Events: [560, 40],
    Places: [40, -500],
    Themes: [-300, 440],
    "Source Text": [190, 430],
    Timelines: [-330, -400],
    Quotes: [-230, -440],
    Home: [0, 0],
  };

  // Visual designs register themselves on window.DESIGNS (see designs/*.js); pick with ?design=
  const DESIGNS = window.DESIGNS || {};
  const designName = new URLSearchParams(location.search).get("design") || store0("design") || "constellation";
  const D = DESIGNS[designName] || Object.values(DESIGNS)[0] || {};
  function store0(k) { try { return localStorage.getItem(k); } catch { return null; } }

  const $ = (s) => document.querySelector(s);
  const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
  const store = {
    get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
    set: (k, v) => { try { localStorage.setItem(k, v); } catch {} },
  };

  const state = {
    nodes: [], links: [], byId: new Map(), adj: new Map(),
    selected: null, hover: null, hiNodes: new Set(), hiLinks: new Set(),
    hidden: new Set(["Source Text"]), local: false, labels: store.get("labels") !== "0",
    colors: {}, edge: "", edgeDim: "", edgeHi: "", text: "", bg: "", muted: "", theme: "dark",
    linksOf: new Map(),
    noteCache: new Map(), search: null,
  };

  // ---------- Theme ----------
  function applyTheme(t) {
    document.documentElement.dataset.theme = t;
    state.theme = t;
    for (const [g, v] of GROUPS) state.colors[g] = css(v);
    state.edge = css("--link-edge");
    state.edgeDim = css("--link-dim");
    state.muted = css("--muted");
    state.edgeHi = css("--link-hi");
    state.text = css("--text");
    state.bg = css("--bg");
    renderLegend();
    refresh();
  }

  // ---------- Graph ----------
  // Phones report 3x pixel density; drawing the canvas at 2x looks the same on a star field
  // and cuts the pixels to fill by more than half
  if (window.devicePixelRatio > 2) {
    try { Object.defineProperty(window, "devicePixelRatio", { get: () => 2, configurable: true }); } catch {}
  }
  let G;
  const spread = $("#spread"), dotSize = $("#dot-size");
  const radius = (n) => n.baseRadius * state.dotScale;
  let bounds, fitFrame, userMoved = false, moving = false, motionTimer;
  const labelHits = [], labelCandidates = [];
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");

  function readSpacing() {
    let saved;
    try { saved = JSON.parse(store.get("bible-spacing")); } catch {}
    for (const input of [spread, dotSize]) {
      const v = saved?.[input.id];
      if (Number.isFinite(v) && v >= +input.min && v <= +input.max) input.value = v;
    }
    state.spread = +spread.value;
    state.dotScale = +dotSize.value;
  }
  const sid = (x) => (typeof x === "object" ? x.id : x);

  // Same starting layout on every visit
  let seed = 7;
  const rand = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  // Keeps dots from overlapping (grid-bucketed, so it stays cheap)
  function collideForce() {
    let nodes = [];
    const f = (_alpha, clearance = 1) => {
      const scale = Math.sqrt(state.spread / 3);
      // A linear gap overwhelms the fitted overview at the high end of Spread.
      const gap = Math.min(3 * state.spread, (7.5 + state.spread * 0.5) * scale) * clearance;
      const C = Math.ceil(2 * (gap + 18 * state.dotScale)), grid = new Map();
      for (const n of nodes) {
        const key = Math.floor(n.x / C) * 65536 + Math.floor(n.y / C);
        (grid.get(key) || grid.set(key, []).get(key)).push(n);
      }
      for (const n of nodes) {
        const gx = Math.floor(n.x / C), gy = Math.floor(n.y / C), rn = radius(n) + gap;
        for (let i = -1; i <= 1; i++)
          for (let j = -1; j <= 1; j++)
            for (const m of grid.get((gx + i) * 65536 + gy + j) || []) {
              if (m.layoutIndex <= n.layoutIndex) continue;
              let dx = m.x - n.x, dy = m.y - n.y;
              const min = rn + radius(m) + gap;
              let d2 = dx * dx + dy * dy;
              if (d2 >= min * min) continue;
              if (!d2) { dx = rand() - 0.5; dy = rand() - 0.5; d2 = dx * dx + dy * dy; }
              const d = Math.sqrt(d2), push = ((min - d) / d) * 0.5;
              n.x -= dx * push; n.y -= dy * push;
              m.x += dx * push; m.y += dy * push;
            }
      }
    };
    f.initialize = (ns) => (nodes = ns);
    return f;
  }

  // Preserve the precomputed islands. Relax only crowded pairs, then use the
  // extra axis of wide and tall screens without stretching dots or lettering.
  function spaceOverview() {
    const nodes = state.nodes.filter(n => n.x0 != null);
    const scale = Math.sqrt(state.spread / 3);
    const aspect = Math.max(0.5, Math.min(G.height() <= 480 ? 2.2 : 1.42, G.width() / G.height() / 1.24));
    const sx = scale * Math.max(1, aspect), sy = scale * Math.max(1, 1 / aspect);
    for (const n of nodes) {
      n.x = n.x0 * sx;
      n.y = n.y0 * sy;
      n.vx = n.vy = 0;
    }
    // Ease off the clearance on the last passes to resolve tight pockets.
    const separate = collideForce();
    separate.initialize(nodes);
    for (let i = 0; i < 8; i++) separate();
    for (const clearance of [0.92, 0.83, 0.75]) separate(0, clearance);
  }

  function drawNode(n, ctx, k) {
    if (n.x < bounds.left || n.x > bounds.right || n.y < bounds.top || n.y > bounds.bottom) return;
    const r = radius(n);
    const sel = state.focal;
    const focus = state.hiNodes.size > 0;
    const lit = !focus || state.hiNodes.has(n.id);
    const color = state.colors[n.g] || "#999";

    const focal = n === sel || n === state.hover;
    if (D.drawNode) {
      // Designs only touch alpha and stroke style, and alpha is reset below, so skip save/restore per node
      D.drawNode(n, ctx, k, { r, color, lit, focal, focus, theme: state.theme });
    } else {
      ctx.globalAlpha = lit ? 1 : 0.18;
      if (focal) {
        ctx.beginPath();
        ctx.arc(n.x, n.y, r + 4 / k + 2, 0, 2 * Math.PI);
        ctx.fillStyle = color;
        ctx.globalAlpha = 0.22;
        ctx.fill();
        ctx.globalAlpha = 1;
      }
      ctx.beginPath();
      ctx.arc(n.x, n.y, r, 0, 2 * Math.PI);
      ctx.fillStyle = color;
      ctx.fill();
    }

    ctx.globalAlpha = 1;
    if (!focal && state.labels && lit && (state.localSet || n.landmark || n.baseRadius * k > (focus ? 2.4 : 5))) {
      labelCandidates.push(n);
    }
  }

  // Draw in screen space so labels and their hit boxes stay in sync at any zoom.
  function drawLabels(ctx, k) {
    const dpr = devicePixelRatio;
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    ctx.lineWidth = 3;
    ctx.strokeStyle = state.bg;
    ctx.fillStyle = state.text;
    labelHits.length = 0;
    const limit = Math.max(8, Math.min(50, Math.floor(G.width() * G.height() / 23500)));
    // The remaining candidates already come in descending degree order.
    const priority = new Set([state.hover, state.focal].filter(n => n && inGraph.has(n.id)));
    for (const n of [...priority, ...labelCandidates]) {
      if (labelHits.length >= limit) break;
      const focal = priority.has(n);
      const {x, y} = G.graph2ScreenCoords(n.x, n.y);
      const fs = focal ? 14 : Math.min(14, 11 + n.baseRadius * 0.22);
      ctx.font = (focal ? "600 " : "500 ") + fs + "px Inter, system-ui, sans-serif";
      const width = Math.min(G.width() - 16, ctx.measureText(n.t).width);
      const left = x - width / 2 - 5, right = x + width / 2 + 5;
      const top = y + Math.max(2, radius(n) * k) + 1, bottom = top + fs + 7;
      if (left < 0 || right > G.width() || top < 0 || bottom > G.height()) continue;
      if (!focal && labelHits.some(b => b.focal && top < b.top && bottom > b.top - 20 && left < b.right && right > b.left)) continue;
      if (labelHits.some(b => left < b.right && right > b.left && top < b.bottom && bottom > b.top)) continue;
      ctx.globalAlpha = focal ? 1 : 0.9;
      ctx.strokeText(n.t, x, top + 2, width);
      ctx.fillText(n.t, x, top + 2, width);
      labelHits.push({n, left, right, top, bottom, focal});
    }
    ctx.restore();
  }

  // Pick by distance, independent of draw order. Never use an old hover for a tap.
  function pickAt(x, y, touch) {
    const label = labelHits.find(b => x >= b.left && x <= b.right && y >= b.top && y <= b.bottom);
    if (label) return {node: label.n, label: true};
    const p = G.screen2GraphCoords(x, y), k = G.zoom();
    let node = null, best = Infinity, next = Infinity;
    for (const n of G.graphData().nodes) {
      const d2 = ((n.x - p.x) ** 2 + (n.y - p.y) ** 2) * k * k;
      if (d2 > (Math.max(1, radius(n) * k) + (touch ? 14 : 5)) ** 2) continue;
      if (d2 < best) { next = best; best = d2; node = n; }
      else if (d2 < next) next = d2;
    }
    return {node, ambiguous: touch && Math.sqrt(next) - Math.sqrt(best) < 4};
  }

  function hover(n) {
    if (state.hover === n) return;
    clearTimeout(state.prefetchTimer);
    if (n) state.prefetchTimer = setTimeout(() => loadNote(n.id).catch(() => {}), 120);
    state.hover = n;
    $("#graph").style.cursor = n ? "pointer" : "";
    highlight();
  }

  function bindPointer(el) {
    let press, hoverFrame;
    const cancel = () => {
      press = null;
      G.enablePanInteraction(true);
      cancelAnimationFrame(hoverFrame);
      hover(null);
    };
    el.addEventListener("wheel", () => { takeCamera(); cancel(); }, {capture: true, passive: true});
    el.addEventListener("pointerdown", e => {
      if (e.button !== 0) return;
      takeCamera();
      cancelAnimationFrame(hoverFrame);
      if (!e.isPrimary) { cancel(); return; }
      const touch = e.pointerType !== "mouse", x = e.clientX, y = e.clientY;
      const hit = pickAt(x, y, touch);
      const drag = !touch && !hit.label && hit.node;
      press = {x, y, touch, drag, hit, id: e.pointerId};
      if (drag) {
        G.enablePanInteraction(false);
        e.target.setPointerCapture(e.pointerId);
        press.x0 = drag.x;
        press.y0 = drag.y;
      }
    });
    el.addEventListener("pointermove", e => {
      if (!press) {
        if (!e.buttons && e.pointerType === "mouse") {
          cancelAnimationFrame(hoverFrame);
          hoverFrame = requestAnimationFrame(() => hover(pickAt(e.clientX, e.clientY, false).node));
        }
        return;
      }
      if (press.id !== e.pointerId) return;
      const dx = e.clientX - press.x, dy = e.clientY - press.y;
      if (!press.moved && Math.hypot(dx, dy) < (press.touch ? 8 : 3)) return;
      press.moved = true;
      hover(null);
      if (press.drag) {
        press.drag.x = press.x0 + dx / G.zoom();
        press.drag.y = press.y0 + dy / G.zoom();
        inMotion();
        refresh();
      }
    });
    el.addEventListener("pointercancel", cancel);
    el.addEventListener("pointerleave", () => { if (!press?.drag) cancel(); });
    el.addEventListener("pointerup", e => {
      if (!press || e.pointerId !== press.id) return;
      const {hit, moved} = press;
      cancel();
      if (moved) return;
      if (!hit.node) { if (state.selected) go(""); return; }
      if (hit.ambiguous && G.zoom() < 4) {
        centerInArea(hit.node, Math.min(6, G.zoom() * 3), 240);
      } else go(hit.node.id);
    });
  }

  function inMotion() {
    moving = true;
    clearTimeout(motionTimer);
    motionTimer = setTimeout(() => { moving = false; refresh(); }, 125);
  }

  function initGraph() {
    const el = $("#graph");
    G = new ForceGraph(el)
      .backgroundColor("rgba(0,0,0,0)")
      .nodeId("id")
      .nodeLabel(() => "")
      .nodeCanvasObject(drawNode)
      .enablePointerInteraction(false)
      .enableNodeDrag(false)
      .minZoom(0.02).maxZoom(8)
      .d3VelocityDecay(0.38)
      .warmupTicks(0).cooldownTicks(0)
      .onZoom(() => { inMotion(); wakeGraph(500); })
      .onRenderFramePre((ctx, k) => {
        const a = G.screen2GraphCoords(-48, -48), b = G.screen2GraphCoords(G.width() + 48, G.height() + 48);
        bounds = {left: a.x, right: b.x, top: a.y, bottom: b.y};
        labelCandidates.length = 0;
        state.focal = activeGraphNode(state.selected);
        if (D.drawBackground) { ctx.save(); D.drawBackground(ctx, k, designApi()); ctx.restore(); }
        if (D.drawLinks) {
          ctx.save();
          D.drawLinks(ctx, k, {
            bounds, moving, links: G.graphData().links, hiLinks: state.hiLinks, dim: state.hiNodes.size > 0,
            edge: state.edge, edgeDim: state.edgeDim, edgeHi: state.edgeHi, theme: state.theme,
          });
          ctx.restore();
        }
        if (D.clusterLabels !== false) drawClusterLabels(ctx, k);
      })
      .onRenderFramePost(drawLabels)
      .linkVisibility(false)
      .onEngineStop(() => {
        if (state.pendingFit && !userMoved) fitFocus(350);
        if (state.localSet) G.warmupTicks(0);
        state.pendingFit = false;
      });

    G.d3Force("collide", collideForce());
    bindPointer(el);
    const size = () => {
      const w = el.clientWidth || document.documentElement.clientWidth || innerWidth;
      const h = el.clientHeight || document.documentElement.clientHeight || innerHeight;
      if (w === G.width() && h === G.height() && state.ready) return;
      G.width(w).height(h);
      if (state.ready && !userMoved) {
        if (!state.localSet) spaceOverview();
        fitFocus(0, state.selected && state.hiNodes.size ? state.hiNodes : null);
      }
      wakeGraph(600);
    };
    if (typeof ResizeObserver !== "undefined") new ResizeObserver(size).observe(el);
    else addEventListener("resize", size);
    if (typeof ResizeObserver !== "undefined") new ResizeObserver(() => {
      document.body.style.setProperty("--legend-height", $("#legend").offsetHeight + "px");
    }).observe($("#legend"));
    size();
  }

  function designApi() {
    return {
      G, nodes: state.nodes, links: state.links, adj: state.adj, byId: state.byId,
      colors: state.colors, rand, radius, CLUSTERS, state,
      theme: state.theme,
      graphNodes: () => G.graphData().nodes,
    };
  }

  const inGraph = new Set();
  function syncData() {
    const keep = (n) => n.g !== "Home" && !state.hidden.has(n.g) && (!state.localSet || state.localSet.has(n.id));
    const nodes = state.nodes.filter(keep);
    inGraph.clear();
    for (const n of nodes) inGraph.add(n.id);
    const links = state.links.filter((l) => inGraph.has(sid(l.source)) && inGraph.has(sid(l.target)));
    // Resolve ends to node objects ourselves: designs with a static layout switch the link force off
    for (const l of links) { l.source = state.byId.get(sid(l.source)); l.target = state.byId.get(sid(l.target)); }
    labelHits.length = 0;
    if (state.hover && !inGraph.has(state.hover.id)) state.hover = null;
    G.graphData({ nodes, links });
  }

  // Faint category names over each island at overview zoom
  function drawClusterLabels(ctx, k) {
    if (state.local || !state.labels) return;
    const a = Math.max(0, Math.min(1, (1.25 - k) / 0.5));
    if (!a) return;
    const box = {};
    for (const n of G.graphData().nodes) {
      const b = box[n.g] || (box[n.g] = { x: 0, c: 0, y0: Infinity });
      b.x += n.x; b.c++; b.y0 = Math.min(b.y0, n.y);
    }
    ctx.save();
    ctx.textAlign = "center";
    ctx.textBaseline = "bottom";
    ctx.font = `600 ${12 / k}px Inter, system-ui, sans-serif`;
    if ("letterSpacing" in ctx) ctx.letterSpacing = `${2.4 / k}px`;
    for (const [g, b] of Object.entries(box)) {
      if (b.c < 4) continue;
      ctx.globalAlpha = 0.75 * a * (state.hiNodes.size ? 0.35 : 1);
      ctx.fillStyle = state.colors[g];
      ctx.fillText(g.toUpperCase(), b.x / b.c, b.y0 - 14 / k);
    }
    ctx.restore();
  }

  let idleTimer;
  function wakeGraph(ms = 1200) {
    if (!G) return;
    G.resumeAnimation();
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => G.pauseAnimation(), ms);
  }

  function activeGraphNode(n) {
    if (!n) return null;
    if (inGraph.has(n.id)) return n;
    if (n.g === "Source Text") {
      const book = [...(state.adj.get(n.id) || [])].map((id) => state.byId.get(id)).find((x) => x && x.g === "Books");
      if (book && inGraph.has(book.id)) return book;
    }
    return null;
  }

  function highlight() {
    state.hiNodes.clear();
    state.hiLinks.clear();
    const focal = activeGraphNode(state.hover) || activeGraphNode(state.selected);
    if (focal) {
      state.hiNodes.add(focal.id);
      for (const l of state.linksOf.get(focal.id) || []) {
        const a = sid(l.source), b = sid(l.target);
        if (!inGraph.has(a) || !inGraph.has(b)) continue;
        state.hiLinks.add(l);
        state.hiNodes.add(a);
        state.hiNodes.add(b);
      }
    }
    refresh();
  }

  function refresh() {
    if (G) {
      wakeGraph(800);
      G.linkWidth(G.linkWidth());
    }
  }

  // A single cancellable fit. Input always wins over an in-progress camera move.
  function takeCamera() {
    userMoved = true;
    state.pendingFit = false;
    cancelAnimationFrame(fitFrame);
  }

  function moveCamera(x, y, k, ms) {
    cancelAnimationFrame(fitFrame);
    const start = performance.now(), from = G.centerAt(), z = G.zoom();
    const step = now => {
      const t = !ms || reducedMotion.matches ? 1 : Math.max(0, Math.min(1, (now - start) / ms));
      const f = 1 - (1 - t) ** 3;
      G.zoom(z + (k - z) * f).centerAt(from.x + (x - from.x) * f, from.y + (y - from.y) * f);
      if (t < 1) fitFrame = requestAnimationFrame(step);
    };
    step(start);
    wakeGraph(ms + 300);
  }

  function graphArea() {
    const w = G.width(), h = G.height(), mobile = w <= 760;
    const reading = document.body.classList.contains("reading");
    const right = w - (reading && !mobile ? $("#reader").offsetWidth + 12 : 0);
    const bottom = reading && mobile ? h - $("#reader").offsetHeight : h;
    const top = mobile || reading || w < 1150 || h < 620 ? $(".hud-top").offsetTop + $(".hud-top").offsetHeight + 6 : 28;
    const legend = $("#legend").offsetHeight;
    const end = bottom - (legend ? legend + $(".spacing").offsetHeight + 42 : 10);
    const width = right - (mobile && !reading ? 24 : 84);
    return {x: (mobile && !reading ? w : right - 52) / 2, y: (top + end) / 2,
            width: Math.max(40, width), height: Math.max(40, end - top)};
  }

  function centerInArea(point, k, ms) {
    const area = graphArea();
    moveCamera(point.x + (G.width() / 2 - area.x) / k, point.y + (G.height() / 2 - area.y + 8) / k, k, ms);
  }

  function fitFocus(ms = 400, only) {
    const ns = only ? G.graphData().nodes.filter(n => only.has(n.id)) : G.graphData().nodes;
    if (!ns.length) return;
    userMoved = false;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const n of ns) {
      const r = radius(n);
      x0 = Math.min(x0, n.x - r); x1 = Math.max(x1, n.x + r);
      y0 = Math.min(y0, n.y - r); y1 = Math.max(y1, n.y + r);
    }
    const area = graphArea();
    const focus = only && activeGraphNode(state.selected);
    // A distant connection can shrink the whole map into a thumbnail above
    // the phone reader. Center the note instead. Fit still shows the full map.
    const detail = 0.7 / Math.sqrt(state.spread / 3);
    const k = Math.max(0.02, Math.min(2.4, area.width / (x1 - x0 || 1), (area.height - 18) / (y1 - y0 || 1)));
    if (focus && !state.localSet && k < detail) {
      centerInArea(focus, detail, ms);
    } else {
      centerInArea({x: (x0 + x1) / 2, y: (y0 + y1) / 2}, k, ms);
    }
  }

  function changeSpacing() {
    const oldSpread = state.spread;
    state.spread = +spread.value;
    state.dotScale = +dotSize.value;
    store.set("bible-spacing", JSON.stringify({spread: state.spread, "dot-size": state.dotScale}));
    const area = graphArea(), center = G.centerAt(), k = G.zoom();
    const target = G.screen2GraphCoords(area.x, area.y);
    const distance = n => (n.x - target.x) ** 2 + (n.y - target.y) ** 2;
    let anchor = activeGraphNode(state.selected);
    if (anchor) {
      const p = G.graph2ScreenCoords(anchor.x, anchor.y);
      if (Math.abs(p.x - area.x) > area.width / 2 || Math.abs(p.y - area.y) > area.height / 2) anchor = null;
    }
    if (!anchor && userMoved) {
      for (const n of G.graphData().nodes) if (!anchor || distance(n) < distance(anchor)) anchor = n;
    }
    const x = anchor?.x, y = anchor?.y;
    if (state.localSet) {
      const factor = Math.sqrt(state.spread / oldSpread);
      for (const id of state.localSet) {
        const n = state.byId.get(id);
        n.x *= factor;
        n.y *= factor;
      }
    } else spaceOverview();
    if (anchor) moveCamera(center.x + anchor.x - x, center.y + anchor.y - y, k, 0);
    else fitFocus(0);
    refresh();
  }

  function enterLocal(n) {
    if (!state.localSet) state.overviewHidden = new Set(state.hidden);
    state.localSet = new Set([n.id, ...(state.adj.get(n.id) || [])]);
    for (const id of state.localSet) state.hidden.delete(state.byId.get(id).g);
    renderLegend();
    userMoved = false;
    state.pendingFit = true;
    // Only simulate this neighborhood. Finish before fitting so late ticks can't
    // move the target once the reader is using the camera.
    G.d3Force("charge").distanceMax(360 * state.spread);
    G.warmupTicks(80).cooldownTicks(0);
    syncData();
    highlight();
    wakeGraph();
  }

  function exitLocal() {
    if (!state.localSet) return;
    state.localSet = null;
    state.hidden = state.overviewHidden;
    if (state.selected && state.selected.g !== "Source Text") state.hidden.delete(state.selected.g);
    renderLegend();
    state.pendingFit = false;
    spaceOverview();
    G.warmupTicks(0).cooldownTicks(0);
    syncData();
    highlight();
  }

  function setLocal(on) {
    state.local = on;
    $("#btn-local").setAttribute("aria-pressed", on);
    const target = activeGraphNode(state.selected);
    if (on && target) enterLocal(target);
    else if (!on && state.localSet) {
      exitLocal();
      fitFocus(400, state.hiNodes.size ? state.hiNodes : null);
    }
    refresh();
  }

  // ---------- Legend ----------
  function renderLegend() {
    const counts = {};
    for (const n of state.nodes) counts[n.g] = (counts[n.g] || 0) + 1;
    const el = $("#legend");
    el.innerHTML = "";
    for (const [g] of GROUPS) {
      if (!counts[g] || g === "Home") continue;
      const b = document.createElement("button");
      b.className = "chip";
      b.setAttribute("aria-pressed", !state.hidden.has(g));
      b.title = `Show / hide ${g}. Shift-click to show only ${g}.`;
      b.innerHTML = `<span class="dot" style="background:${state.colors[g]};color:${state.colors[g]}"></span>${g}<span class="n">${counts[g]}</span>`;
      b.onclick = (e) => {
        if (e.shiftKey || e.altKey) {
          const only = GROUPS.map(([x]) => x).filter((x) => x !== g && x !== "Home");
          const already = only.every((x) => state.hidden.has(x));
          state.hidden = already ? new Set() : new Set(only);
        } else if (state.hidden.has(g)) state.hidden.delete(g);
        else state.hidden.add(g);
        renderLegend();
        syncData();
        highlight();
        if (!userMoved) fitFocus();
        else if (!G.graphData().nodes.some(n => {
          const p = G.graph2ScreenCoords(n.x, n.y);
          return p.x >= 0 && p.x <= G.width() && p.y >= 0 && p.y <= G.height();
        })) fitFocus();
      };
      el.appendChild(b);
    }
  }

  // ---------- Notes ----------
  async function loadNote(id) {
    if (!state.noteCache.has(id)) {
      state.noteCache.set(id, fetch(`n/${encodeURIComponent(id)}.json`).then((r) => {
        if (!r.ok) throw new Error(r.status);
        return r.json();
      }).catch((e) => {
        state.noteCache.delete(id); // let the next attempt retry
        throw e;
      }));
    }
    return state.noteCache.get(id);
  }

  const escapeHtml = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  const META_LABELS = { testament: "Testament", category: "Category", role: "Role", first_appearance: "First appears", region: "Region", period: "Period", date: "Date", chapters: "Chapters", translation: "Translation" };

  async function openReader(n, ref) {
    const art = $("#article");
    if (state.rendered === n.id && art.querySelector(".meta, h2, p")) { jumpToRef(ref, false); return; }
    state.rendered = null;
    const color = state.colors[n.g];
    $("#crumbs").innerHTML = `<span class="dot" style="background:${color}"></span><b>${escapeHtml(n.g)}</b>${n.f ? " · " + escapeHtml(n.f) : ""}`;
    art.innerHTML = `<h1 class="title">${escapeHtml(n.t)}</h1><div class="loading">Loading…</div>`;
    $("#connections").innerHTML = "";
    document.body.classList.add("reading");
    $("#reader").hidden = false;
    $("#reader-scroll").scrollTop = 0;

    let note;
    try { note = await loadNote(n.id); } catch { art.querySelector(".loading").textContent = "Couldn't load this note."; return; }
    if (state.selected !== n) return;

    const meta = Object.entries(note.meta)
      .filter(([k]) => META_LABELS[k])
      .map(([k, v]) => `<span>${META_LABELS[k]} <b>${escapeHtml(v)}</b></span>`)
      .join("");
    art.innerHTML = `<h1 class="title">${escapeHtml(note.title)}</h1>${meta ? `<div class="meta">${meta}</div>` : ""}${marked.parse(note.md)}`;
    for (const a of art.querySelectorAll("a.wl")) {
      const t = state.byId.get(a.dataset.id);
      if (t) { a.dataset.g = t.g; a.style.setProperty("--g", state.colors[t.g]); }
    }
    for (const a of art.querySelectorAll('a[href^="http"]')) { a.target = "_blank"; a.rel = "noopener"; }
    state.rendered = n.id;

    const chips = (ids) =>
      ids
        .map((id) => state.byId.get(id))
        .filter(Boolean)
        .sort((a, b) => b.d - a.d)
        .map((x) => `<a href="#/${x.id}" class="wl" data-id="${x.id}" style="--g:${state.colors[x.g]}"><i></i>${escapeHtml(x.t)}</a>`)
        .join("");
    const outIds = [...new Set([...art.querySelectorAll("a.wl")].map((a) => a.dataset.id))].filter((id) => id !== n.id);
    const back = note.backlinks.filter((id) => id !== n.id);
    $("#connections").innerHTML =
      (back.length ? `<h3>Linked from · ${back.length}</h3><div class="list">${chips(back)}</div>` : "") +
      (outIds.length ? `<h3>Links to · ${outIds.length}</h3><div class="list">${chips(outIds)}</div>` : "") +
      (note.tags.length ? `<h3>Tags</h3><div class="list tags">${note.tags.map((t) => `<span>#${escapeHtml(t)}</span>`).join("")}</div>` : "");
    jumpToRef(ref, true);
  }

  // Scroll the reader to a verse ("24:46-49") or chapter ("22") and highlight it
  function jumpToRef(ref, instant = false) {
    const art = $("#article"), scroller = $("#reader-scroll");
    for (const el of art.querySelectorAll(".hl")) el.classList.remove("hl");
    if (!ref) return;
    const [, c, v1, rawV2] = ref.match(/^(\d+)(?::(\d+)(?:-(\d+))?)?$/) || [];
    if (!c) return;
    const v2 = rawV2 && Number(rawV2) >= Number(v1) ? rawV2 : null;
    const anchor = art.querySelector(v1 ? `#v-${c}-${v1}` : `#c-${c}`);
    if (!anchor) return;
    let first = v1 ? anchor.parentElement : anchor.nextElementSibling || anchor;
    if (v1) {
      const end = (v2 && art.querySelector(`#v-${c}-${v2}`)?.parentElement) || first;
      for (let p = first; p; p = p.nextElementSibling) {
        p.classList.add("hl");
        if (p === end || p.tagName === "H2") break;
      }
    } else first.classList.add("hl");
    const scroll = (behavior) => {
      const top = first.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
      const dist = Math.abs(top - 90 - scroller.scrollTop);
      scroller.scrollTo({ top: Math.max(0, top - 90), behavior: dist > 4000 ? "instant" : behavior });
    };
    scroll(instant ? "instant" : "smooth");
    if (instant && document.fonts?.ready) {
      const expected = state.rendered;
      document.fonts.ready.then(() => { if (state.rendered === expected && first.isConnected) scroll("instant"); });
    }
  }

  function closeReader() {
    document.body.classList.remove("reading");
    setTimeout(() => { if (!state.selected) $("#reader").hidden = true; }, 360);
  }

  // ---------- Routing ----------
  const currentId = () => decodeURIComponent(location.hash.replace(/^#\/?/, "")).split("/")[0];
  const currentRef = () => decodeURIComponent(location.hash.replace(/^#\/?/, "")).split("/")[1] || "";
  const go = (id) => { location.hash = id ? `/${id}` : "/"; };

  function route() {
    const id = currentId();
    const n = state.byId.get(id) || null;
    const prev = state.selected;
    state.hover = null;
    state.selected = n;
    hidePopover();
    if (n && prev && prev !== n) state.cameFrom = prev;
    $("#btn-back").hidden = !(n && state.cameFrom && state.cameFrom !== n);
    if (!n) {
      highlight();
      if (state.localSet) exitLocal();
      state.rendered = null;
      if (id) {
        $("#crumbs").innerHTML = `<b>Not found</b>`;
        $("#article").innerHTML = `<h1 class="title">Note not found</h1><p>No study note matches <code>${escapeHtml(id)}</code>. Try searching above or start from the <a href="#/index" class="wl" data-id="index">Study Guide Index</a>.</p>`;
        $("#connections").innerHTML = "";
        document.body.classList.add("reading");
        $("#reader").hidden = false;
        $("#reader-scroll").scrollTop = 0;
        document.title = "Not Found · Bible Study Graph";
        return;
      }
      closeReader();
      fitFocus();
      document.title = "Bible Study Graph";
      state.cameFrom = null;
      return;
    }
    const ref = currentRef();
    if (n === prev) { openReader(n, ref); return; }
    document.title = `${n.t} · Bible Study Graph`;
    // Source text stays out of the sky; light up its book instead
    if (n.g === "Source Text" && state.hidden.has(n.g)) {
      if (state.localSet && !activeGraphNode(n)) exitLocal();
      highlight();
      openReader(n, ref);
      const book = activeGraphNode(n);
      if (state.local && book && !state.localSet) enterLocal(book);
      else if (state.hiNodes.size) fitFocus(400, state.hiNodes);
      return;
    }
    if (state.localSet && !state.localSet.has(n.id)) exitLocal();
    if (state.hidden.has(n.g)) { state.hidden.delete(n.g); renderLegend(); syncData(); }
    highlight();
    openReader(n, ref);
    const target = activeGraphNode(n);
    if (state.local && target) enterLocal(target);
    else if (target) fitFocus(400, state.hiNodes);
  }

  // ---------- Search ----------
  let results = [], cursor = 0;
  const norm = (s) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");

  // Normalized titles, words, and aliases are computed once per node, not on every keystroke
  function keys(n) {
    if (!n._k) {
      const t = norm(n.t);
      n._k = { t, words: t.split(/[\s(-]+/), aliases: n.a.map(norm) };
    }
    return n._k;
  }

  function score(n, q) {
    const { t, words, aliases } = keys(n);
    if (t === q) return 1000 + n.d;
    if (t.startsWith(q)) return 600 + n.d;
    if (aliases.some((a) => a.startsWith(q))) return 450 + n.d;
    if (words.some((w) => w.startsWith(q))) return 350 + n.d;
    if (t.includes(q)) return 200 + n.d;
    return 0;
  }

  // Full-text index, normalized once when it arrives; fetched as soon as the search box gets focus
  function loadSearch() {
    if (!state.search) {
      state.search = fetch("search.json")
        .then((r) => r.json())
        .then((idx) => idx.map(([id, text]) => [id, text, norm(text)]))
        .catch(() => { state.search = null; return []; });
    }
    return state.search;
  }

  async function runSearch() {
    const raw = $("#q").value.trim();
    const q = norm(raw);
    const list = $("#results");
    if (!q) { list.hidden = true; results = []; return; }
    const titleHits = state.nodes
      .map((n) => [n, score(n, q)])
      .filter(([, s]) => s > 0)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8)
      .map(([n]) => ({ n }));

    let textHits = [];
    if (q.length >= 3) {
      const idx = await loadSearch();
      if ($("#q").value.trim() !== raw) return;
      const seen = new Set(titleHits.map((h) => h.n.id));
      for (const [id, text, lower] of idx) {
        if (seen.has(id)) continue;
        const i = lower.indexOf(q);
        if (i < 0) continue;
        const n = state.byId.get(id);
        if (!n) continue;
        const s = Math.max(0, i - 40);
        textHits.push({ n, snip: (s ? "…" : "") + text.slice(s, i + q.length + 70) + "…", i });
        if (textHits.length >= 8) break;
      }
    }
    results = [...titleHits, ...textHits];
    cursor = 0;
    const row = (h, i) =>
      `<li role="option" data-i="${i}" aria-selected="${i === cursor}"><span class="dot" style="background:${state.colors[h.n.g]}"></span><span class="r-body"><span class="r-title">${escapeHtml(h.n.t)}</span>${h.snip ? `<span class="r-snip">${escapeHtml(h.snip)}</span>` : ""}</span><span class="r-sub">${escapeHtml(h.n.g)}</span></li>`;
    list.innerHTML = results.length
      ? titleHits.map(row).join("") +
        (textHits.length ? `<li class="section">Mentioned in</li>` + textHits.map((h, j) => row(h, titleHits.length + j)).join("") : "")
      : `<li class="empty">No matches</li>`;
    list.hidden = false;
  }

  function moveCursor(d) {
    if (!results.length) return;
    cursor = (cursor + d + results.length) % results.length;
    for (const li of $("#results").querySelectorAll("li[data-i]")) li.setAttribute("aria-selected", +li.dataset.i === cursor);
    $(`#results li[data-i="${cursor}"]`)?.scrollIntoView({ block: "nearest" });
  }

  function pick(i) {
    const h = results[i];
    if (!h) return;
    $("#q").value = "";
    $("#results").hidden = true;
    $("#q").blur();
    go(h.n.id);
  }

  // ---------- Popover previews ----------
  let popTimer, hoverLink = null;
  function hidePopover() { clearTimeout(popTimer); $("#popover").hidden = true; }
  function placePopover(a) {
    const pop = $("#popover");
    pop.hidden = false;
    const r = a.getBoundingClientRect();
    const w = pop.offsetWidth, h = pop.offsetHeight;
    pop.style.left = Math.min(Math.max(12, r.left), innerWidth - w - 12) + "px";
    pop.style.top = (r.bottom + 8 + h > innerHeight - 12 ? r.top - h - 8 : r.bottom + 8) + "px";
  }

  function showVersePopover(a) {
    clearTimeout(popTimer);
    popTimer = setTimeout(async () => {
      let note;
      try { note = await loadNote(a.dataset.src); } catch { return; }
      if (hoverLink !== a) return;
      const [, c, v1, rawV2] = a.dataset.ref.match(/^(\d+)(?::(\d+)(?:-(\d+))?)?$/) || [];
      const v2 = rawV2 && Number(rawV2) >= Number(v1) ? rawV2 : null;
      const from = Number(v1 || 1), to = Math.min(v1 ? Number(v2 || v1) : 3, from + 5);
      const verses = [];
      for (let v = from; v <= to; v++) {
        const m = note.md.match(new RegExp(`<a id="v-${c}-${v}"></a>\\*\\*[^*]+\\*\\*\\s*([^\\n]*)`));
        if (m) verses.push(`<sup>${v}</sup>${m[1].replace(/<(?!\/?mark>)[^>]+>/g, "")}`);
      }
      if (!verses.length) return;
      const more = v1 && v2 && Number(v2) > to ? " …" : !v1 ? " …" : "";
      const bookName = state.byId.get(a.dataset.src)?.t.replace(/\s*\(KJV Source\)$/i, "");
      const label = /^\d/.test(a.textContent.trim()) && bookName ? `${bookName} ${a.textContent.trim()}` : a.textContent;
      $("#popover").innerHTML = `<div class="p-title">${escapeHtml(label)}</div><div class="p-sub">King James Version${v1 ? "" : " · opening verses"}</div><div class="p-body verse">${verses.join(" ")}${more}</div>`;
      placePopover(a);
    }, 220);
  }

  function showPopover(a) {
    clearTimeout(popTimer);
    popTimer = setTimeout(async () => {
      const id = a.dataset.id;
      const n = state.byId.get(id);
      if (!n || !a.isConnected) return;
      let note;
      try { note = await loadNote(id); } catch { return; }
      if (hoverLink !== a) return;
      const tmp = document.createElement("div");
      const cut = note.md.lastIndexOf("\n\n", 2500);
      tmp.innerHTML = marked.parse(note.md.slice(0, cut > 0 ? cut : 2500));
      const text = [...tmp.querySelectorAll("p, li")].map((p) => p.textContent).join(" ").slice(0, 420);
      const pop = $("#popover");
      pop.innerHTML = `<div class="p-title">${escapeHtml(note.title)}</div><div class="p-sub" style="color:${state.colors[n.g]}">${escapeHtml(n.g)}${n.f ? " · " + escapeHtml(n.f) : ""}</div><div class="p-body">${escapeHtml(text)}</div>`;
      pop.hidden = false;
      const r = a.getBoundingClientRect();
      const w = pop.offsetWidth, h = pop.offsetHeight;
      let x = Math.min(Math.max(12, r.left), innerWidth - w - 12);
      let y = r.bottom + 8;
      if (y + h > innerHeight - 12) y = r.top - h - 8;
      pop.style.left = x + "px";
      pop.style.top = y + "px";
    }, 280);
  }

  // ---------- Wire up ----------
  function bindUI() {
    const q = $("#q");
    q.addEventListener("input", runSearch);
    q.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown") { e.preventDefault(); moveCursor(1); }
      else if (e.key === "ArrowUp") { e.preventDefault(); moveCursor(-1); }
      else if (e.key === "Enter") { e.preventDefault(); pick(cursor); }
      else if (e.key === "Escape") { q.value = ""; $("#results").hidden = true; q.blur(); }
    });
    q.addEventListener("focus", () => { loadSearch(); if (q.value.trim()) runSearch(); });
    $("#results").addEventListener("mousedown", (e) => {
      const li = e.target.closest("li[data-i]");
      if (li) { e.preventDefault(); pick(+li.dataset.i); }
    });
    document.addEventListener("click", (e) => { if (!e.target.closest(".search")) $("#results").hidden = true; });

    document.addEventListener("keydown", (e) => {
      if (e.target.matches("input, textarea")) return;
      if ((e.key === "/" && !e.metaKey && !e.ctrlKey && !e.altKey) || (e.key === "k" && (e.metaKey || e.ctrlKey))) {
        e.preventDefault(); q.focus(); q.select();
      } else if (e.key === "Escape" && (state.selected || currentId())) go("");
      else if (e.key === "l" && !e.metaKey && !e.ctrlKey && !e.altKey) setLocal(!state.local);
    });

    $("#btn-close").onclick = () => go("");
    $("#btn-home").onclick = () => go("index");
    $("#btn-local").onclick = () => setLocal(!state.local);
    $("#btn-fit").onclick = () => fitFocus();
    let spacingFrame;
    const updateSpacing = () => {
      cancelAnimationFrame(spacingFrame);
      spacingFrame = requestAnimationFrame(changeSpacing);
    };
    spread.oninput = dotSize.oninput = updateSpacing;
    $("#spacing-reset").onclick = () => {
      spread.value = spread.defaultValue;
      dotSize.value = dotSize.defaultValue;
      updateSpacing();
    };
    $("#btn-labels").setAttribute("aria-pressed", state.labels);
    $("#btn-labels").onclick = () => {
      state.labels = !state.labels;
      store.set("labels", state.labels ? "1" : "0");
      $("#btn-labels").setAttribute("aria-pressed", state.labels);
      refresh();
    };
    $("#btn-theme").onclick = () => {
      applyTheme(document.documentElement.dataset.theme === "light" ? "dark" : "light");
    };

    const reader = $("#reader");
    reader.addEventListener("mouseover", (e) => {
      hoverLink = e.target.closest("a.wl, a.vref");
      const v = e.target.closest("a.vref");
      if (v && matchMedia("(hover: hover)").matches) return showVersePopover(v);
      const a = e.target.closest("a.wl");
      if (a && matchMedia("(hover: hover)").matches) showPopover(a);
    });
    reader.addEventListener("mouseout", (e) => { if (e.target.closest("a.wl, a.vref")) { hoverLink = null; hidePopover(); } });
    reader.addEventListener("click", (e) => { if (e.target.closest("a.wl, a.vref")) hidePopover(); });
    $("#btn-back").onclick = () => history.back();

    addEventListener("hashchange", route);
  }

  async function main() {
    const data = await fetch("graph.json").then((r) => r.json());
    const order = data.nodes.map((n) => n.id);
    state.nodes = data.nodes.sort((a, b) => b.d - a.d);
    // The build ships settled positions; with them the graph draws at once, no simulation
    state.prelaid = state.nodes.some((n) => n.x != null);
    for (const n of state.nodes) {
      state.byId.set(n.id, n);
      state.adj.set(n.id, new Set());
      if (state.prelaid && n.x != null) { n.x0 = n.x; n.y0 = n.y; continue; }
      const c = CLUSTERS[n.g] || [0, 0];
      const a = rand() * 2 * Math.PI, d = Math.sqrt(rand()) * 160;
      n.x = c[0] + Math.cos(a) * d;
      n.y = c[1] + Math.sin(a) * d;
    }
    state.links = data.links.map(([a, b]) => {
      const s = order[a], t = order[b];
      state.adj.get(s).add(t);
      state.adj.get(t).add(s);
      const l = { source: s, target: t };
      for (const id of [s, t]) (state.linksOf.get(id) || state.linksOf.set(id, []).get(id)).push(l);
      return l;
    });
    $("#stat-notes").textContent = state.nodes.length.toLocaleString();
    $("#stat-links").textContent = state.links.length.toLocaleString();

    readSpacing();
    const groups = new Set();
    for (const [i, n] of state.nodes.entries()) {
      n.layoutIndex = i;
      n.baseRadius = D.radius ? D.radius(n) : 1.8 + Math.sqrt(n.d) * 1.05;
      n.landmark = i < 32 || !groups.has(n.g);
      groups.add(n.g);
      if (n.x0 == null && n.g !== "Home") { n.x0 = n.x; n.y0 = n.y; }
    }
    initGraph();
    document.documentElement.dataset.design = designName;
    if (new URLSearchParams(location.search).has("embed")) document.documentElement.dataset.embed = "";
    // Always open on the night sky; the toggle only changes the current visit
    applyTheme(D.theme || "dark");
    if (D.setup) D.setup(designApi());
    bindUI();
    spaceOverview();
    syncData();
    state.ready = true;
    fitFocus(0);
    wakeGraph(1500);
    if (currentId()) route();
    showLanding();
  }

  // Quick tour: a pulsing ring and tip point at "Start here", press it once, then get out of the way.
  // Add entries to step through more toolbar buttons (click anywhere to advance).
  const TOUR = [
    ["#btn-home", "Start here", "Opens the index note, the best place to begin reading."],
  ];
  function startTour() {
    store.set("tour-start-here", "1");
    const tour = document.createElement("div");
    tour.className = "tour";
    tour.innerHTML =
      '<div class="tour-ring"></div>' +
      '<div class="tour-tip" role="status" aria-live="polite"><div class="tour-step"></div>' +
      '<div class="tour-title"></div><p class="tour-text"></p>' +
      '<div class="tour-actions"><button type="button" class="tour-skip">Skip</button>' +
      '<span class="tour-dots">' + TOUR.map(() => "<i></i>").join("") + "</span>" +
      '<button type="button" class="tour-next">Next</button></div></div>';
    document.body.appendChild(tour);
    const ring = tour.querySelector(".tour-ring"), tip = tour.querySelector(".tour-tip");
    let i = -1, lit = null, raf = 0, timers = [], demoOpen = false;

    const place = () => {
      const r = $(TOUR[i][0]).getBoundingClientRect();
      ring.style.cssText = `left:${r.left - 4}px;top:${r.top - 4}px;width:${r.width + 8}px;height:${r.height + 8}px`;
      const h = tip.offsetHeight, mid = r.top + r.height / 2;
      const top = Math.max(10, Math.min(innerHeight - h - 10, mid - h / 2));
      tip.style.right = `${innerWidth - r.left + 16}px`;
      tip.style.top = `${top}px`;
      tip.style.setProperty("--arrow", `${mid - top}px`);
    };
    // On "Start here", press the button for real: the notes panel slides in, then away again
    const closeDemo = () => { if (demoOpen) { demoOpen = false; go(""); } };
    const demo = () => {
      timers.push(setTimeout(() => {
        $("#btn-home").classList.add("tour-press");
        setTimeout(() => $("#btn-home").classList.remove("tour-press"), 220);
        demoOpen = true;
        go("index");
      }, 650));
      timers.push(setTimeout(closeDemo, 2500));
      if (TOUR.length === 1) timers.push(setTimeout(end, 2900));
    };
    const show = (n) => {
      if (n >= TOUR.length) return end();
      timers.forEach(clearTimeout);
      timers = [];
      closeDemo();
      i = Math.max(0, n);
      const [sel, title, text] = TOUR[i];
      if (lit) lit.classList.remove("tour-lit");
      lit = $(sel);
      lit.classList.add("tour-lit");
      tour.querySelector(".tour-step").textContent = `${i + 1} / ${TOUR.length}`;
      tour.querySelector(".tour-title").textContent = title;
      tour.querySelector(".tour-text").textContent = text;
      tour.querySelector(".tour-next").textContent = i === TOUR.length - 1 ? "Got it" : "Next";
      tour.classList.toggle("single", TOUR.length === 1);
      tour.querySelectorAll(".tour-dots i").forEach((d, j) => d.classList.toggle("on", j === i));
      tip.classList.remove("swap");
      void tip.offsetWidth;
      tip.classList.add("swap");
      place();
      if (i === 0) demo();
    };
    // Follow the toolbar while it slides aside for the notes panel
    const track = () => { place(); raf = requestAnimationFrame(track); };
    const end = () => {
      timers.forEach(clearTimeout);
      closeDemo();
      cancelAnimationFrame(raf);
      if (lit) lit.classList.remove("tour-lit");
      tour.classList.add("is-gone");
      setTimeout(() => tour.remove(), 400);
      document.removeEventListener("keydown", onKey, true);
      removeEventListener("resize", place);
    };
    const onKey = (e) => {
      if (e.key === "Enter" || e.key === "ArrowRight" || e.key === "ArrowDown" || e.key === " ") { e.preventDefault(); show(i + 1); }
      else if (e.key === "ArrowLeft" || e.key === "ArrowUp") { e.preventDefault(); show(i - 1); }
      else if (e.key === "Escape") { e.preventDefault(); end(); }
      if (e.key !== "Tab") e.stopImmediatePropagation();
    };
    tour.addEventListener("click", (e) => {
      if (e.target.closest(".tour-skip")) end();
      else show(i + 1);
    });
    document.addEventListener("keydown", onKey, true);
    addEventListener("resize", place);
    show(0);
    track();
    tour.querySelector(".tour-next").focus();
  }

  // Landing window: shown on arrival at the overview, skipped for deep links and embeds
  function showLanding() {
    const landing = $("#landing");
    if (!landing) return;
    if (currentId() || "embed" in document.documentElement.dataset) { landing.remove(); return; }
    $("#landing-notes").textContent = state.nodes.length.toLocaleString();
    $("#landing-links").textContent = state.links.length.toLocaleString();
    landing.hidden = false;
    const enter = () => {
      landing.classList.add("is-gone");
      setTimeout(() => landing.remove(), 600);
      document.removeEventListener("keydown", onKey, true);
      if (!store.get("tour-start-here")) setTimeout(startTour, 650);
    };
    // Capture keys while open so the graph's own shortcuts don't fire underneath
    const onKey = (e) => {
      if (e.key === "Enter" || e.key === "Escape") { e.preventDefault(); enter(); }
      if (e.key !== "Tab") e.stopImmediatePropagation();
    };
    $("#landing-enter").addEventListener("click", enter);
    document.addEventListener("keydown", onKey, true);
    $("#landing-enter").focus();
  }

  main();
})();
