// Constellation: the graph as a night sky (dark) or ink on parchment (light).
// Stars are pre-rendered sprites (glow, core, sparkle) cached by color + theme + size bucket.
(() => {
  "use strict";
  window.DESIGNS = window.DESIGNS || {};

  // ---------- Palette / CSS overrides ----------
  const style = document.createElement("style");
  style.textContent = `
:root[data-design="constellation"] {
  --bg: #04060d;
  --bg-glow: #0e1834;
  --panel: rgba(9, 13, 26, 0.8);
  --panel-solid: #0a0f1e;
  --line: rgba(200, 212, 255, 0.1);
  --link-edge: rgba(190, 205, 255, 0.13);
  --link-dim: rgba(190, 205, 255, 0.025);
  --link-hi: rgba(244, 200, 120, 0.72);
  --c-books: #f2c46d;
  --c-people: #82b4ff;
  --c-places: #6ed8a8;
  --c-events: #ff9b7d;
  --c-themes: #c4a0ff;
  --c-quotes: #ff7382;
  --c-source: #9ba6bd;
  --c-timelines: #67e3e8;
  --c-home: #ffffff;
}
:root[data-design="constellation"] body {
  background:
    radial-gradient(ellipse 55% 32% at 28% 30%, rgba(96, 74, 170, 0.10), transparent 70%),
    radial-gradient(ellipse 48% 30% at 76% 68%, rgba(40, 112, 168, 0.08), transparent 70%),
    radial-gradient(ellipse 120% 95% at 50% 45%, #0e1834 0%, #070b18 48%, #020308 100%) #04060d;
}
:root[data-design="constellation"][data-theme="light"] {
  --bg: #f3ecdd;
  --bg-glow: #fbf7ee;
  --panel: rgba(253, 250, 243, 0.9);
  --panel-solid: #fdfaf3;
  --text: #2a241b;
  --muted: #6d6252;
  --faint: #a0947f;
  --line: rgba(70, 55, 30, 0.14);
  --accent: #96690c;
  --link-edge: rgba(92, 72, 40, 0.14);
  --link-dim: rgba(92, 72, 40, 0.04);
  --link-hi: rgba(150, 105, 12, 0.8);
  --c-books: #a8790f;
  --c-people: #2d5aa8;
  --c-places: #2c7d62;
  --c-events: #b5502f;
  --c-themes: #6f4aa8;
  --c-quotes: #b3262f;
  --c-source: #6b6f7a;
  --c-timelines: #1d7c84;
  --c-home: #2a241b;
}
:root[data-design="constellation"][data-theme="light"] body {
  background:
    radial-gradient(ellipse 70% 60% at 50% 45%, #fdfaf3 0%, #f6efe1 55%, #ebe1cc 100%) #f3ecdd;
}`;
  document.head.appendChild(style);

  // ---------- Helpers ----------
  let S = null;            // app state (set in setup)
  let dMax = 183;          // highest degree (set in setup)
  let hubs = new Set();    // top ~25 by degree get a diffraction sparkle
  let sky = [];            // background star field (normalized tile coords)
  const cache = new Map();
  const DPR = () => window.devicePixelRatio || 1;
  const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
  const bright = (n) => clamp(Math.log1p(n.d || 0) / Math.log1p(dMax), 0, 1);

  const rgbCache = new Map();
  function rgb(c) {
    let v = rgbCache.get(c);
    if (v) return v;
    const s = String(c || "").trim();
    let m;
    if ((m = s.match(/^#([0-9a-f]{3})$/i))) v = [...m[1]].map((h) => parseInt(h + h, 16));
    else if ((m = s.match(/^#([0-9a-f]{6})/i))) v = [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16));
    else if ((m = s.match(/rgba?\(([^)]+)\)/i))) v = m[1].split(/[\s,\/]+/).slice(0, 3).map(Number);
    else v = [200, 205, 220];
    rgbCache.set(c, v);
    return v;
  }
  const mix = (a, b, t) => a.map((x, i) => Math.round(x + (b[i] - x) * t));
  const rgba = (c, a) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;
  const WHITE = [255, 255, 255];

  // Sprite sizes snap to half-octave buckets of device pixels so the cache stays small
  function bucket(px) {
    px = clamp(px, 4, 384);
    return Math.round(2 ** (Math.ceil(Math.log2(px) * 2) / 2));
  }
  function sprite(key, px, paint) {
    const id = key + "|" + px;
    let cv = cache.get(id);
    if (!cv) {
      cv = document.createElement("canvas");
      cv.width = cv.height = px;
      paint(cv.getContext("2d"), px);
      cache.set(id, cv);
    }
    return cv;
  }
  function blit(ctx, cv, x, y, half) {
    ctx.drawImage(cv, x - half, y - half, half * 2, half * 2);
  }

  // Soft halo in the group color
  function glowSprite(color, dark, px) {
    return sprite("g" + color + dark, px, (c, s) => {
      const col = rgb(color), h = s / 2;
      const g = c.createRadialGradient(h, h, 0, h, h, h);
      if (dark) {
        const hot = mix(col, WHITE, 0.35);
        g.addColorStop(0, rgba(hot, 0.62));
        g.addColorStop(0.12, rgba(col, 0.42));
        g.addColorStop(0.32, rgba(col, 0.14));
        g.addColorStop(0.6, rgba(col, 0.045));
        g.addColorStop(1, rgba(col, 0));
      } else {
        g.addColorStop(0, rgba(col, 0.22));
        g.addColorStop(0.35, rgba(col, 0.08));
        g.addColorStop(0.7, rgba(col, 0.02));
        g.addColorStop(1, rgba(col, 0));
      }
      c.fillStyle = g;
      c.fillRect(0, 0, s, s);
    });
  }

  // Bright core: near-white tinted with the group color (dark), solid colored dot (light).
  // The sprite spans CORE_EXT x the core radius so the edge can feather.
  const CORE_EXT = 1.5;
  function coreSprite(color, dark, px) {
    return sprite("c" + color + dark, px, (c, s) => {
      const col = rgb(color), h = s / 2, e = 1 / CORE_EXT;
      const g = c.createRadialGradient(h, h, 0, h, h, h);
      if (dark) {
        g.addColorStop(0, "rgba(255,255,255,1)");
        g.addColorStop(0.42 * e, rgba(mix(col, WHITE, 0.82), 1));
        g.addColorStop(0.85 * e, rgba(mix(col, WHITE, 0.45), 0.9));
        g.addColorStop(1, rgba(col, 0));
      } else {
        const ink = mix(col, [30, 22, 12], 0.25);
        g.addColorStop(0, rgba(mix(col, WHITE, 0.18), 1));
        g.addColorStop(0.55 * e, rgba(col, 1));
        g.addColorStop(0.9 * e, rgba(ink, 1));
        g.addColorStop(1, rgba(ink, 0));
      }
      c.fillStyle = g;
      c.fillRect(0, 0, s, s);
    });
  }

  // Faint 4-point diffraction spikes for the brightest hubs
  function sparkleSprite(color, dark, px) {
    return sprite("s" + color + dark, px, (c, s) => {
      const col = dark ? mix(rgb(color), WHITE, 0.6) : rgb(color), h = s / 2;
      const w = Math.max(1, s / 110);
      for (const vertical of [false, true]) {
        const g = vertical ? c.createLinearGradient(h, 0, h, s) : c.createLinearGradient(0, h, s, h);
        g.addColorStop(0, rgba(col, 0));
        g.addColorStop(0.36, rgba(col, 0.12));
        g.addColorStop(0.5, rgba(col, 0.9));
        g.addColorStop(0.64, rgba(col, 0.12));
        g.addColorStop(1, rgba(col, 0));
        c.fillStyle = g;
        if (vertical) c.fillRect(h - w / 2, 0, w, s);
        else c.fillRect(0, h - w / 2, s, w);
      }
    });
  }

  // Background star field, tiled in screen space
  const TILE = 1024; // CSS px
  function skyTile(dark, dpr) {
    const px = Math.round(TILE * dpr);
    return sprite("sky" + dark, px, (c, s) => {
      for (const st of sky) {
        if (!dark && st.a < 0.25) continue; // parchment: a few faint flecks
        const x = st.x * s, y = st.y * s, r = st.r * dpr;
        const col = dark ? st.tint : [140, 110, 70];
        const a = dark ? st.a : st.a * 0.3;
        if (dark && st.r > 0.95) {
          const g = c.createRadialGradient(x, y, 0, x, y, r * 5);
          g.addColorStop(0, rgba(col, a * 0.35));
          g.addColorStop(1, rgba(col, 0));
          c.fillStyle = g;
          c.fillRect(x - r * 5, y - r * 5, r * 10, r * 10);
        }
        c.fillStyle = rgba(col, a);
        c.beginPath();
        c.arc(x, y, r, 0, Math.PI * 2);
        c.fill();
      }
    });
  }

  // ---------- Design ----------
  window.DESIGNS.constellation = {
    label: "Constellation",
    theme: "dark",
    clusterLabels: false,

    radius(n) {
      return 1 + Math.pow(n.d || 0, 0.6) * 0.45;
    },

    setup(api) {
      const { G, nodes, adj, rand } = api;
      S = api.state;

      const real = nodes.filter((n) => n.g !== "Home");
      dMax = Math.max(1, ...real.map((n) => n.d || 0));
      hubs = new Set([...real].sort((a, b) => b.d - a.d).slice(0, 25).map((n) => n.id));

      // Background stars (deterministic)
      sky = [];
      for (let i = 0; i < 130; i++) {
        const t = rand();
        sky.push({
          x: rand(), y: rand(),
          r: 0.32 + Math.pow(rand(), 3) * 0.9,
          a: 0.1 + Math.pow(rand(), 2) * 0.5,
          tint: t < 0.14 ? [255, 222, 186] : t < 0.36 ? [182, 202, 255] : [228, 234, 255],
        });
      }

      // The overview already has coordinates. Only the local graph runs these forces.
      G.d3Force("charge").theta(1.2).strength(() => -120 * S.spread);
      G.d3Force("link")
        .distance(l => (l.source.g === l.target.g ? 40 : 70) * Math.sqrt(S.spread))
        .strength(() => 0.4 / Math.sqrt(S.spread));
    },

    drawNode(n, ctx, k, s) {
      const dark = s.theme !== "light";
      const r = s.r, b = bright(n), dpr = DPR();
      // On paper there is no glow to carry a star, so the ink dot itself runs larger
      const core = dark
        ? Math.max(r * (0.5 + 0.2 * b), (0.55 + 0.65 * S.dotScale) / k)
        : Math.max(r * (0.6 + 0.25 * b), (0.7 + 0.7 * S.dotScale) / k);
      const coreHalf = core * CORE_EXT;
      const coreCv = coreSprite(s.color, dark, bucket(coreHalf * 2 * k * dpr));

      if (!s.lit && !s.focal) {
        ctx.globalAlpha = 0.18;
        blit(ctx, coreCv, n.x, n.y, coreHalf);
        return;
      }

      // Halo: leaves get a whisper, hubs a generous bloom
      const glow = Math.max(r * (1.9 + 2.4 * b), core * 2.6);
      ctx.globalAlpha = Math.min(1, (dark ? 0.3 + 0.7 * b : 0.35 + 0.55 * b) * (s.focal ? 1.35 : 1));
      blit(ctx, glowSprite(s.color, dark, bucket(glow * 2 * k * dpr)), n.x, n.y, glow);

      if (dark && hubs.has(n.id)) {
        const len = Math.max(r * 4.6, 16 / k);
        ctx.globalAlpha = dark ? 0.5 : 0.32;
        blit(ctx, sparkleSprite(s.color, dark, bucket(len * 2 * k * dpr)), n.x, n.y, len);
      }

      ctx.globalAlpha = dark ? 0.72 + 0.28 * b : 0.85 + 0.15 * b;
      if (s.focal) ctx.globalAlpha = 1;
      blit(ctx, coreCv, n.x, n.y, coreHalf);

      if (s.focal) {
        ctx.globalAlpha = 0.9;
        ctx.beginPath();
        ctx.arc(n.x, n.y, Math.max(r, core) + 4 / k, 0, 2 * Math.PI);
        ctx.lineWidth = 1 / k;
        ctx.strokeStyle = dark ? rgba(mix(rgb(s.color), [255, 236, 200], 0.6), 1) : s.color;
        ctx.stroke();
      }
    },

    // Skip the faint web during gestures. Keep the active connections visible.
    drawLinks(ctx, k, s) {
      const {left, right, top, bottom} = s.bounds;
      const outside = n => n.x < left || n.x > right || n.y < top || n.y > bottom;
      const stroke = (links, style, width, opacity) => {
        ctx.beginPath();
        for (const l of links) {
          const a = l.source, b = l.target;
          if (!s.dim && outside(a) && outside(b)) continue;
          if ((a.x < left && b.x < left) || (a.x > right && b.x > right) ||
              (a.y < top && b.y < top) || (a.y > bottom && b.y > bottom)) continue;
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
        }
        ctx.globalAlpha = opacity;
        ctx.strokeStyle = style;
        ctx.lineWidth = width / k;
        ctx.stroke();
      };
      if (!s.moving && !s.dim) stroke(s.links, s.edge, 0.65, Math.min(1, 0.48 + k * 0.25));
      if (s.hiLinks.size) {
        const opacity = Math.min(1, Math.sqrt(32 / s.hiLinks.size));
        stroke(s.hiLinks, s.edgeHi, 1.25, opacity);
      }
    },

    drawBackground(ctx, k, api) {
      if (!sky.length) return;
      const dark = api.theme !== "light", dpr = DPR();
      const t = ctx.getTransform();
      const cv = ctx.canvas, T = Math.round(TILE * dpr);
      const tile = skyTile(dark, dpr);
      // A whisper of parallax so the sky feels deep while panning
      const ox = (((t.e * 0.04) % T) + T) % T - T;
      const oy = (((t.f * 0.04) % T) + T) % T - T;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = dark ? 1 : 0.8;
      for (let x = ox; x < cv.width; x += T)
        for (let y = oy; y < cv.height; y += T) ctx.drawImage(tile, x, y);
    },
  };
})();
