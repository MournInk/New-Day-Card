// The page: reads usage:day (the only read package.json declares) for the
// day picked, or the week, month or all time ending on it, draws it on a canvas as a receipt, and hands that canvas's
// PNG to magpie.image to copy or save.
(async () => {
  const V = globalThis.DayView;
  const B = globalThis.DayBackgrounds;
  const $ = (id) => document.getElementById(id);
  const theme = await magpie.ready;
  let lang = theme.lang;
  const zone = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ""; } catch { return ""; } })();
  const state = { date: "", span: "day", day: null, icons: new Map(), loading: 0, drawn: 0, bg: B.norm(null), opts: { creases: true, tone: 25 } };
  const normOpts = (o) => {
    const src = o && typeof o === "object" ? o : {};
    const creases = typeof src.creases === "boolean" ? src.creases : true;
    const toneNum = Math.round(Number(src.tone));
    const tone = Number.isFinite(toneNum) ? Math.min(100, Math.max(0, toneNum)) : 25;
    return { creases, tone };
  };
  const paperTint = (tone) => {
    // tone: 0 (cool crisp white) -> 100 (warm aged yellow-ivory)
    const t = Math.min(1, Math.max(0, Number(tone ?? 25) / 100));
    const mix = (a, b) => Math.round(a + (b - a) * t);
    const hex = (r, g, b) => `#${[r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("")}`;
    return {
      base: hex(mix(251, 244), mix(251, 236), mix(252, 214)),
      stops: [
        hex(mix(254, 249), mix(254, 243), mix(255, 224)),
        hex(mix(251, 245), mix(251, 237), mix(252, 215)),
        hex(mix(248, 240), mix(248, 231), mix(249, 206)),
        hex(mix(244, 235), mix(244, 224), mix(246, 196)),
      ],
      rgb: [mix(251, 244), mix(251, 236), mix(252, 214)],
      warmth: t,
    };
  };

  // ---- words ----
  function words() {
    const t = V.text(lang);
    document.querySelectorAll("[data-t]").forEach((e) => { e.textContent = t[e.dataset.t]; });
    document.querySelectorAll("[data-t-label]").forEach((e) => { e.setAttribute("aria-label", t[e.dataset.tLabel]); e.title = t[e.dataset.tLabel]; });
  }
  let statusTimer = 0;
  function status(msg, bad, keep) {
    clearTimeout(statusTimer);
    $("status").textContent = msg || "";
    $("status").classList.toggle("bad", !!bad);
    if (msg && !keep) statusTimer = setTimeout(() => status(""), 6000);
  }

  // ---- the receipt's look: fixed, as a printed thermal slip is, in either theme ----
  const INK_STRONG = "#171719";   // dense thermal ink: title, hero total, agent totals, key metrics
  const INK = "#2c2b2e";          // primary receipt ink: values, model costs, header values
  const INK_SOFT = "#555351";     // secondary ink: row labels, model names, footer prose
  const MUTED = "#817e79";        // faded ink: tagline, disclaimers, table head, metadata labels
  const PAPER = "#faf9f6";        // crisp off-white thermal paper base (very light, barely warm)
  const DASH = "#9d9a94";         // perforated / dotted thermal rule
  const MONO = '"Day Mono", "SF Mono", "Courier New", ui-monospace, SFMono-Regular, Menlo, Consolas, "PingFang SC", "Hiragino Sans", "Microsoft YaHei", "Noto Sans CJK SC", monospace';

  // JetBrains Mono from fonts.js's bytes: no fetch, which the frame can't make
  const fonts = (async () => {
    const F = globalThis.DayFonts || {};
    await Promise.all(Object.entries(F).map(async ([weight, b64]) => {
      try {
        const bin = atob(b64);
        const buf = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
        const face = new FontFace("Day Mono", buf.buffer, { weight });
        document.fonts.add(await face.load());
      } catch {
        // the system's monospace draws it instead
      }
    }));
  })();

  // ---- logos: data: pictures from the read, each drawn in the ink ----
  function picture(name) {
    const ic = globalThis.DayIcons?.[name] || state.day?.icons?.[name];
    if (!ic?.src) return Promise.resolve(null);
    if (!state.icons.has(ic.src)) {
      state.icons.set(ic.src, new Promise((ok) => {
        const img = new Image();
        img.onload = () => ok({ img, mono: !!ic.mono });
        img.onerror = () => ok(null);
        img.src = ic.src;
      }));
    }
    return state.icons.get(ic.src);
  }
  // A mark (a mono logo, or a colour one with no ground of its own) is
  // filled with the ink; a picture on a light ground of its own (an app's
  // tile, a drawing) prints in the ink, only its near-white parts left the
  // paper's, and what is clear around it stays clear. A tile with no light
  // ground (an app icon, an illustration like Cindy's) prints in greys from
  // its own darkest to its lightest, so it doesn't fill in as a block.
  function drawIcon(ctx, ic, x, y, size, scale) {
    if (!ic) {
      ctx.fillStyle = INK;
      ctx.beginPath();
      ctx.arc(x + size / 2, y + size / 2, size * 0.22, 0, Math.PI * 2);
      ctx.fill();
      return;
    }
    const px = Math.max(1, Math.ceil(size * scale));
    const off = document.createElement("canvas");
    off.width = off.height = px;
    const o = off.getContext("2d");
    const ratio = Math.min(px / ic.img.naturalWidth, px / ic.img.naturalHeight);
    const w = ic.img.naturalWidth * ratio, h = ic.img.naturalHeight * ratio;
    o.drawImage(ic.img, (px - w) / 2, (px - h) / 2, w, h);
    let clear = ic.mono;
    const paperRgb = paperTint(state.opts.tone).rgb;
    if (!clear) {
      try {
        const d = o.getImageData(0, 0, px, px);
        const p = d.data;
        const lum = (i) => (0.2126 * p[i] + 0.7152 * p[i + 1] + 0.0722 * p[i + 2]) / 255;
        let solid = 0, light = 0, dark = 0;
        let x0 = px, y0 = px, x1 = -1, y1 = -1;
        const tones = [];
        for (let i = 0; i < p.length; i += 4) {
          if (p[i + 3] < 128) continue;
          solid++;
          const v = lum(i);
          tones.push(v);
          if (v > 0.8) light++;
          else if (v < 0.5) dark++;
          const cx = (i / 4) % px, cy = Math.floor(i / 4 / px);
          if (cx < x0) x0 = cx;
          if (cx > x1) x1 = cx;
          if (cy < y0) y0 = cy;
          if (cy > y1) y1 = cy;
        }
        // a ground: mostly light, with something dark drawn on it
        const ground = solid && light / solid > 0.35 && dark / solid > 0.05;
        // a tile: it fills its own box (a square, rounded or not, or a disc), and the
        // box is most of the icon
        const box = (x1 - x0 + 1) * (y1 - y0 + 1);
        const tile = solid >= px * px * 0.8 || (x1 >= 0 && solid >= box * 0.75 && box >= px * px * 0.4);
        clear = !ground && !tile;
        if (!clear) {
          const ink = [0x24, 0x23, 0x26], paper = paperRgb;
          let tone = null;
          if (!ground) {
            tones.sort((a, b) => a - b);
            const lo = tones[Math.floor(tones.length * 0.03)];
            const hi = tones[Math.min(tones.length - 1, Math.floor(tones.length * 0.97))];
            if (hi - lo > 0.12) tone = (v) => Math.min(1, Math.max(0, (v - lo) / (hi - lo)));
          }
          for (let i = 0; i < p.length; i += 4) {
            let l;
            if (tone) l = tone(lum(i));
            else {
              // only what is near white stays light: a logo prints solid
              const t = Math.min(1, Math.max(0, (lum(i) - 0.65) / 0.2));
              l = t * t * (3 - 2 * t);
            }
            for (let k = 0; k < 3; k++) p[i + k] = ink[k] + (paper[k] - ink[k]) * l;
          }
          o.putImageData(d, 0, 0);
        }
      } catch {
        clear = true;
      }
    }
    if (clear) {
      o.globalCompositeOperation = "source-in";
      o.fillStyle = INK;
      o.fillRect(0, 0, px, px);
    }
    ctx.drawImage(off, x, y, size, size);
  }

  // ---- the receipt ----
  const PW = 440; // the paper
  const PAD = 30; // the paper's margin; the backdrop's is the reader's (state.bg.pad)
  const TOOTH = 5.5; // the torn edge's teeth

  // Deterministic PRNG for organic paper grain, creases, and torn edges so every
  // redraw of the same receipt stays crisp and consistent.
  function mulberry32(seed) {
    let a = seed >>> 0;
    return () => {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function seedOf(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  // Reusable tile of fine uncoated thermal-paper fibre, mottling, & grain (clean off-white stock).
  let grainTile = null;
  let grainScale = 0;
  function getPaperGrain(scale) {
    if (grainTile && grainScale === scale) return grainTile;
    const size = 220;
    const px = Math.ceil(size * scale);
    const cv = document.createElement("canvas");
    cv.width = cv.height = px;
    const g = cv.getContext("2d");
    const img = g.createImageData(px, px);
    const d = img.data;
    const rnd = mulberry32(0x51a7e91d);
    // Fine matte pulp grain: crisp neutral-cool / barely warm off-white stock
    for (let i = 0; i < d.length; i += 4) {
      const n = (rnd() + rnd() - 1); // triangular distribution centred at 0
      if (n > 0) {
        d[i] = 255; d[i + 1] = 255; d[i + 2] = 253;
        d[i + 3] = Math.round(n * 30);
      } else {
        d[i] = 112; d[i + 1] = 109; d[i + 2] = 104;
        d[i + 3] = Math.round(-n * 28);
      }
    }
    g.putImageData(img, 0, 0);

    g.scale(px / size, px / size);
    // Low-frequency organic pulp mottling (very pale neutral paper clouds)
    for (let i = 0; i < 24; i++) {
      const cx = rnd() * size;
      const cy = rnd() * size;
      const r = 18 + rnd() * 34;
      const shade = i % 2 === 0;
      const mg = g.createRadialGradient(cx, cy, 0, cx, cy, r);
      mg.addColorStop(0, shade ? "rgba(148, 144, 138, 0.032)" : "rgba(255, 255, 254, 0.055)");
      mg.addColorStop(1, "rgba(148, 144, 138, 0)");
      g.fillStyle = mg;
      for (const ox of [-size, 0, size]) {
        for (const oy of [-size, 0, size]) {
          if (cx + ox + r < 0 || cx + ox - r > size || cy + oy + r < 0 || cy + oy - r > size) continue;
          g.beginPath();
          g.arc(cx + ox, cy + oy, r, 0, Math.PI * 2);
          g.fill();
        }
      }
    }
    // Delicate cellulose fibres & faint specks
    g.lineCap = "round";
    for (let i = 0; i < 95; i++) {
      const x = rnd() * size;
      const y = rnd() * size;
      const len = 3 + rnd() * 8.5;
      const ang = rnd() * Math.PI * 2;
      const bend = (rnd() - 0.5) * 2.2;
      const ex = x + Math.cos(ang) * len;
      const ey = y + Math.sin(ang) * len;
      const mx = (x + ex) / 2 - Math.sin(ang) * bend;
      const my = (y + ey) / 2 + Math.cos(ang) * bend;
      g.strokeStyle = i % 3 === 0 ? "rgba(255, 255, 254, 0.28)" : "rgba(128, 124, 118, 0.08)";
      g.lineWidth = 0.42 + rnd() * 0.45;
      g.beginPath();
      g.moveTo(x, y);
      g.quadraticCurveTo(mx, my, ex, ey);
      g.stroke();
    }
    for (let i = 0; i < 24; i++) {
      const x = rnd() * size;
      const y = rnd() * size;
      g.fillStyle = i % 4 === 0 ? "rgba(92, 88, 84, 0.12)" : "rgba(120, 116, 110, 0.085)";
      g.beginPath();
      g.arc(x, y, 0.3 + rnd() * 0.5, 0, Math.PI * 2);
      g.fill();
    }
    grainTile = cv;
    grainScale = scale;
    return cv;
  }

  // Build the receipt paper silhouette: organic torn serrated teeth on BOTH top and bottom edges.
  function receiptPath(ph, seed) {
    const rnd = mulberry32(seed ^ 0x9e3779b9);
    const paper = new Path2D();
    const teethTop = Math.round(PW / (TOOTH * 1.9));
    const twTop = PW / teethTop;
    paper.moveTo(0, TOOTH);
    for (let i = 0; i < teethTop; i++) {
      const peakX = i * twTop + twTop * (0.38 + rnd() * 0.24);
      const peakY = rnd() * 1.6;
      const valleyY = TOOTH + (rnd() - 0.5) * 1.4;
      paper.lineTo(peakX, peakY);
      paper.lineTo((i + 1) * twTop, i === teethTop - 1 ? TOOTH : valleyY);
    }
    paper.lineTo(PW, ph - TOOTH);
    // Bottom torn serrated edge with natural tooth spacing/depth jitter
    const teeth = Math.round(PW / (TOOTH * 1.9));
    const tw = PW / teeth;
    for (let i = teeth - 1; i >= 0; i--) {
      const peakX = i * tw + tw * (0.38 + rnd() * 0.24);
      const peakY = ph - rnd() * 1.6;
      const valleyY = ph - TOOTH + (rnd() - 0.5) * 1.4;
      paper.lineTo(peakX, peakY);
      paper.lineTo(i * tw, i === 0 ? ph - TOOTH : valleyY);
    }
    paper.closePath();
    return paper;
  }

  // Paint the crisp, controllable off-white -> warm-ivory thermal-paper base & pulp fibre texture.
  function paintPaperSurface(ctx, ph, scale, seed, tone) {
    const rnd = mulberry32(seed ^ 0x243f6a88);
    const tint = paperTint(tone);

    // 1. Clean thermal stock driven by the Paper tone slider (white -> warm yellow)
    const baseGrad = ctx.createLinearGradient(0, 0, PW * 0.12, ph);
    baseGrad.addColorStop(0, tint.stops[0]);
    baseGrad.addColorStop(0.28, tint.stops[1]);
    baseGrad.addColorStop(0.74, tint.stops[2]);
    baseGrad.addColorStop(1, tint.stops[3]);
    ctx.fillStyle = baseGrad;
    ctx.fillRect(0, 0, PW, ph);

    // 2. Subtle edge tone (slightly warmer as paper tone increases)
    const edgeWarmth = 0.045 + tint.warmth * 0.045;
    const edgeTone = ctx.createLinearGradient(0, 0, PW, 0);
    edgeTone.addColorStop(0, `rgba(130, 122, 108, ${edgeWarmth})`);
    edgeTone.addColorStop(0.07, "rgba(130, 122, 108, 0)");
    edgeTone.addColorStop(0.93, "rgba(130, 122, 108, 0)");
    edgeTone.addColorStop(1, `rgba(124, 116, 102, ${edgeWarmth + 0.01})`);
    ctx.fillStyle = edgeTone;
    ctx.fillRect(0, 0, PW, ph);

    // 3. Tiled organic paper grain, mottling & cellulose fibres
    const tile = getPaperGrain(scale);
    const pat = ctx.createPattern(tile, "repeat");
    if (pat) {
      const ox = Math.floor(rnd() * 80);
      const oy = Math.floor(rnd() * 80);
      const m = new DOMMatrix().translateSelf(ox, oy).scaleSelf(220 / tile.width, 220 / tile.height);
      pat.setTransform(m);
      ctx.fillStyle = pat;
      ctx.fillRect(0, 0, PW, ph);
    }

    // 4. Barely perceptible horizontal roller micro-lines across the thermal stock
    ctx.save();
    ctx.fillStyle = "rgba(115, 112, 108, 0.015)";
    for (let y = 3; y < ph; y += 4.5) {
      if (rnd() > 0.45) ctx.fillRect(0, y, PW, 0.7);
    }
    ctx.restore();
  }

  // Render the printed ink layer onto an offscreen canvas and apply realistic thermal-printer
  // artifacts: subtle dot-matrix quantization, micro horizontal/vertical heat-element jitter,
  // random dropped thermal dots (missing pixels), faint dead/weak thermal-head columns, and
  // slight ink-bleed variation.
  function renderThermalInkLayer(c, icons, ph, scale, seed) {
    const w = Math.ceil(PW * scale);
    const h = Math.ceil(ph * scale);
    const off = document.createElement("canvas");
    off.width = w;
    off.height = h;
    const o = off.getContext("2d");
    o.setTransform(scale, 0, 0, scale, 0, 0);
    slip(o, c, icons, scale);

    // Pixel-level thermal printhead simulation (only runs on non-transparent ink pixels)
    const img = o.getImageData(0, 0, w, h);
    const src = new Uint8ClampedArray(img.data);
    const dst = img.data;
    const rnd = mulberry32(seed ^ 0x6c8e9cf5);

    // Thermal dot cell size in backing pixels (~0.85 CSS px -> authentic ~180-203 dpi POS feel)
    const dot = Math.max(1, Math.round(scale * 0.8));
    const cols = Math.ceil(w / dot);
    const rows = Math.ceil(h / dot);

    // 1. Per-column thermal heating element sensitivity (a couple of slightly weaker nozzles)
    const colGain = new Float32Array(cols);
    for (let cx = 0; cx < cols; cx++) {
      let g = 0.94 + rnd() * 0.10;
      if (rnd() < 0.018) g *= 0.62 + rnd() * 0.22; // noticeably weaker nozzle column
      else if (rnd() < 0.004) g *= 0.35 + rnd() * 0.18; // rare faint thermal streak
      colGain[cx] = g;
    }

    // 2. Per-row stepper-motor feed micro-jitter & subtle horizontal density wave
    const rowShift = new Int8Array(rows);
    const rowGain = new Float32Array(rows);
    for (let ry = 0; ry < rows; ry++) {
      // Occasional tiny 1-pixel horizontal micro-wobble (mimics receipt roller slippage)
      const r = rnd();
      rowShift[ry] = r < 0.07 ? -1 : r > 0.93 ? 1 : 0;
      rowGain[ry] = 0.94 + rnd() * 0.11;
    }

    // Fast deterministic spatial hash for thermal dot-cell dropout & edge roughness
    const hash2 = (x, y) => {
      let n = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + seed) | 0;
      n = Math.imul(n ^ (n >>> 13), 1274126177);
      return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
    };

    for (let y = 0; y < h; y++) {
      const ry = Math.floor(y / dot);
      const shiftX = rowShift[ry];
      const rGain = rowGain[ry];
      const rowOff = y * w;
      for (let x = 0; x < w; x++) {
        const sx = x + shiftX;
        if (sx < 0 || sx >= w) continue;
        const si = (rowOff + sx) * 4;
        const a = src[si + 3];
        if (a === 0) continue;

        const di = (rowOff + x) * 4;
        const cx = Math.floor(x / dot);
        const hCell = hash2(cx, ry);
        const hFine = hash2(x, y);

        // Edge pixels get crisp thermal-dot bite / micro-speckling; interior pixels stay readable
        // with occasional tiny dropped thermal dots (missing 1-dot pinholes).
        let alpha = a;
        const isEdge = a < 215;

        if (isEdge) {
          // Slight thermal edge roughening: snap soft anti-aliased fringe unevenly
          if (hCell < 0.24 && a < 125) {
            alpha = Math.round(a * 0.28);
          } else if (hCell > 0.78 && a > 90) {
            alpha = Math.min(255, Math.round(a * 1.18));
          } else {
            alpha = Math.round(a * (0.78 + hFine * 0.34));
          }
        } else {
          // Solid ink body: rare micro thermal dot dropout (1-2% of cells) & subtle ink density grain
          if (hCell < 0.022) {
            alpha = Math.round(a * (0.18 + hFine * 0.26));
          } else if (hCell < 0.075) {
            alpha = Math.round(a * (0.68 + hFine * 0.18));
          } else {
            alpha = Math.round(a * (0.88 + hFine * 0.16));
          }
        }

        // Apply printhead column & stepper row density variation
        const density = colGain[cx] * rGain;
        alpha = Math.max(0, Math.min(255, Math.round(alpha * density)));

        // Subtle warm-charcoal ink density shift when a thermal dot is slightly under-heated
        const underHeated = density < 0.85 ? (0.85 - density) * 45 : 0;
        dst[di] = Math.min(255, src[si] + underHeated);
        dst[di + 1] = Math.min(255, src[si + 1] + underHeated);
        dst[di + 2] = Math.min(255, src[si + 2] + underHeated * 0.92);
        dst[di + 3] = alpha;
      }
    }

    o.putImageData(img, 0, 0);
    return off;
  }

  // Paint one horizontal/slightly-angled paper fold:
  // - valley ("in"): recessed inward crease (shadow on upper slope, lit ridge on lower slope)
  // - ridge ("out"): raised outward-protruding fold (bright crest facing top-left light,
  //   soft cast shadow below the protruding fold so long strips feel accordion-folded naturally)
  function paintCrease(ctx, ph, cr) {
    ctx.save();
    ctx.translate(PW / 2, cr.y);
    ctx.rotate(Math.atan2(cr.tilt, PW));
    const b = cr.band;
    const s = cr.strength;

    if (cr.type === "out") {
      // Raised / convex (upward-protruding) fold:
      // 1) Upper plane tilts toward top-left light -> bright highlight leading up to the sharp apex
      ctx.globalCompositeOperation = "screen";
      const upLit = ctx.createLinearGradient(0, -b * 1.15, 0, 2);
      upLit.addColorStop(0, "rgba(255, 255, 253, 0)");
      upLit.addColorStop(0.58, `rgba(255, 255, 253, ${0.14 * s})`);
      upLit.addColorStop(0.92, `rgba(255, 255, 254, ${0.34 * s})`);
      upLit.addColorStop(1, "rgba(255, 255, 254, 0)");
      ctx.fillStyle = upLit;
      ctx.fillRect(-PW * 0.7, -b * 1.15, PW * 1.4, b * 1.15 + 2);

      // 2) Crisp micro-highlight right on the folded apex ridge
      const crest = ctx.createLinearGradient(0, -3.5, 0, 3.5);
      crest.addColorStop(0, "rgba(255, 255, 255, 0)");
      crest.addColorStop(0.45, `rgba(255, 255, 255, ${0.38 * s})`);
      crest.addColorStop(1, "rgba(255, 255, 255, 0)");
      ctx.fillStyle = crest;
      ctx.fillRect(-PW * 0.7, -3.5, PW * 1.4, 7);

      // 3) Lower plane slopes away from light + soft cast shadow underneath the convex fold
      ctx.globalCompositeOperation = "multiply";
      const downShade = ctx.createLinearGradient(0, -1, 0, b * 1.35);
      downShade.addColorStop(0, "rgba(255, 255, 255, 0)");
      downShade.addColorStop(0.08, `rgba(182, 178, 172, ${0.34 * s})`);
      downShade.addColorStop(0.32, `rgba(202, 198, 192, ${0.22 * s})`);
      downShade.addColorStop(0.72, `rgba(222, 219, 214, ${0.08 * s})`);
      downShade.addColorStop(1, "rgba(255, 255, 255, 0)");
      ctx.fillStyle = downShade;
      ctx.fillRect(-PW * 0.7, -1, PW * 1.4, b * 1.35 + 1);
    } else {
      // Recessed / concave (inward valley) fold:
      // 1) Upper slope dips away from light into the crease valley
      ctx.globalCompositeOperation = "multiply";
      const sg = ctx.createLinearGradient(0, -b, 0, b * 0.16);
      sg.addColorStop(0, "rgba(255, 255, 255, 0)");
      sg.addColorStop(0.66, `rgba(210, 206, 200, ${0.20 * s})`);
      sg.addColorStop(0.92, `rgba(190, 185, 178, ${0.30 * s})`);
      sg.addColorStop(1, "rgba(255, 255, 255, 0)");
      ctx.fillStyle = sg;
      ctx.fillRect(-PW * 0.7, -b, PW * 1.4, b * 1.16);

      // 2) Lower slope rises back up and catches the light
      ctx.globalCompositeOperation = "screen";
      const hg = ctx.createLinearGradient(0, -2, 0, b * 0.95);
      hg.addColorStop(0, "rgba(255, 255, 253, 0)");
      hg.addColorStop(0.15, `rgba(255, 255, 253, ${0.26 * s})`);
      hg.addColorStop(0.56, `rgba(255, 255, 253, ${0.09 * s})`);
      hg.addColorStop(1, "rgba(255, 255, 253, 0)");
      ctx.fillStyle = hg;
      ctx.fillRect(-PW * 0.7, -2, PW * 1.4, b);
    }
    ctx.restore();
  }

  // Post-pass over BOTH paper and printed ink so lighting, alternating valley/ridge paper
  // creases, curl shading, and thermal-head grain physically unify the ink with the stock.
  function paintThermalOverprint(ctx, ph, scale, seed, showCreases) {
    const rnd = mulberry32(seed ^ 0x85ebca6b);
    ctx.save();

    // 1. Subtle paper-grain bleed-through over ink so letters feel absorbed into matte fibres
    const tile = getPaperGrain(scale);
    const pat = ctx.createPattern(tile, "repeat");
    if (pat) {
      const m = new DOMMatrix().translateSelf(53, 71).scaleSelf(220 / tile.width, 220 / tile.height);
      pat.setTransform(m);
      ctx.globalAlpha = 0.44;
      ctx.fillStyle = pat;
      ctx.fillRect(0, 0, PW, ph);
    }

    // 2. Delicate vertical thermal-printhead micro-density streaks
    ctx.globalAlpha = 1;
    for (let i = 0; i < 8; i++) {
      const sx = PAD * 0.4 + rnd() * (PW - PAD * 0.8);
      const sw = 7 + rnd() * 20;
      const g = ctx.createLinearGradient(sx, 0, sx + sw, 0);
      g.addColorStop(0, "rgba(250, 249, 246, 0)");
      g.addColorStop(0.5, "rgba(250, 249, 246, 0.08)");
      g.addColorStop(1, "rgba(250, 249, 246, 0)");
      ctx.fillStyle = g;
      ctx.fillRect(sx, 0, sw, ph);
    }

    // 3. Natural cross-roll curvature lighting (neutral soft shading across width)
    ctx.globalCompositeOperation = "multiply";
    const rollShade = ctx.createLinearGradient(0, 0, PW, 0);
    rollShade.addColorStop(0, "rgba(220, 218, 214, 0.30)");
    rollShade.addColorStop(0.05, "rgba(242, 240, 238, 0.09)");
    rollShade.addColorStop(0.32, "rgba(255, 255, 255, 0)");
    rollShade.addColorStop(0.76, "rgba(255, 255, 255, 0)");
    rollShade.addColorStop(0.95, "rgba(234, 232, 228, 0.12)");
    rollShade.addColorStop(1, "rgba(212, 209, 204, 0.34)");
    ctx.fillStyle = rollShade;
    ctx.fillRect(0, 0, PW, ph);

    // 4. Optional alternating physical folds (inward valley + raised outward ridge)
    if (showCreases) {
      const creases = ph > 880
        ? [
            { type: "in", y: ph * (0.24 + rnd() * 0.04), tilt: (rnd() - 0.5) * 14, band: 34, strength: 0.92 },
            { type: "out", y: ph * (0.51 + rnd() * 0.05), tilt: (rnd() - 0.5) * 16, band: 40, strength: 1.05 },
            { type: "in", y: ph * (0.77 + rnd() * 0.04), tilt: (rnd() - 0.5) * 14, band: 34, strength: 0.85 },
          ]
        : [
            { type: "in", y: ph * (0.31 + rnd() * 0.05), tilt: (rnd() - 0.5) * 15, band: 34, strength: 0.92 },
            { type: "out", y: ph * (0.66 + rnd() * 0.05), tilt: (rnd() - 0.5) * 16, band: 40, strength: 1.05 },
          ];
      for (const cr of creases) paintCrease(ctx, ph, cr);
    }

    // 5. Soft directional studio light from top-left (highlight sheen + gentle lower-right falloff)
    ctx.globalCompositeOperation = "screen";
    const sheen = ctx.createRadialGradient(PW * 0.25, ph * 0.14, 8, PW * 0.30, ph * 0.22, Math.max(PW, ph) * 0.72);
    sheen.addColorStop(0, "rgba(255, 255, 254, 0.22)");
    sheen.addColorStop(0.45, "rgba(255, 255, 254, 0.06)");
    sheen.addColorStop(1, "rgba(255, 255, 254, 0)");
    ctx.fillStyle = sheen;
    ctx.fillRect(0, 0, PW, ph);

    ctx.globalCompositeOperation = "multiply";
    const falloff = ctx.createLinearGradient(0, 0, PW * 0.55, ph);
    falloff.addColorStop(0, "rgba(255, 255, 255, 0)");
    falloff.addColorStop(0.68, "rgba(255, 255, 255, 0)");
    falloff.addColorStop(1, "rgba(222, 220, 215, 0.20)");
    ctx.fillStyle = falloff;
    ctx.fillRect(0, 0, PW, ph);

    // 6. Subtle top & bottom paper-roll curl shading
    const topCurl = ctx.createLinearGradient(0, 0, 0, 26);
    topCurl.addColorStop(0, "rgba(202, 200, 195, 0.28)");
    topCurl.addColorStop(0.32, "rgba(244, 242, 240, 0.07)");
    topCurl.addColorStop(1, "rgba(255, 255, 255, 0)");
    ctx.fillStyle = topCurl;
    ctx.fillRect(0, 0, PW, 26);

    const footCurl = ctx.createLinearGradient(0, ph - 32, 0, ph);
    footCurl.addColorStop(0, "rgba(255, 255, 255, 0)");
    footCurl.addColorStop(0.68, "rgba(226, 224, 220, 0.10)");
    footCurl.addColorStop(1, "rgba(194, 191, 186, 0.30)");
    ctx.fillStyle = footCurl;
    ctx.fillRect(0, ph - 32, PW, 32);

    ctx.restore();
  }

  const f = (w, px) => `${w} ${px}px ${MONO}`;
  function fit(ctx, s, width) {
    if (ctx.measureText(s).width <= width) return s;
    let lo = 0, hi = s.length;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (ctx.measureText(s.slice(0, mid) + "…").width <= width) lo = mid; else hi = mid - 1;
    }
    return s.slice(0, lo) + "…";
  }
  // text with its letters spaced, centred on cx
  function spaced(ctx, s, cx, y, em, max) {
    const chars = [...s];
    const bare = chars.reduce((n, ch) => n + ctx.measureText(ch).width, 0);
    const gap = Math.max(0, Math.min(em, (max - bare) / Math.max(1, chars.length - 1)));
    const w = bare + gap * (chars.length - 1);
    let x = cx - w / 2;
    ctx.textAlign = "left";
    for (const ch of chars) {
      ctx.fillText(ch, x, y);
      x += ctx.measureText(ch).width + gap;
    }
  }
  // the largest size up to px that keeps s within width
  function sized(ctx, weight, px, s, width) {
    ctx.font = f(weight, px);
    const w = ctx.measureText(s).width;
    if (w > width) {
      px = Math.max(10, Math.floor(px * width / w));
      ctx.font = f(weight, px);
    }
    return px;
  }

  // The slip's text, top to bottom, on the paper at (0, 0); the height it
  // took. Run once on a scratch canvas to measure, then on the card.
  function slip(ctx, c, icons, scale) {
    const L = PAD, R = PW - PAD, inner = R - L;
    // Thermal-printer style divider: subtle crisp dashes (optionally double-rule)
    const rule = (y, strong) => {
      ctx.save();
      ctx.strokeStyle = strong ? "rgba(116, 108, 96, 0.52)" : "rgba(138, 130, 118, 0.48)";
      ctx.lineWidth = strong ? 1.05 : 0.95;
      ctx.setLineDash(strong ? [4, 3] : [3.5, 4]);
      ctx.beginPath();
      ctx.moveTo(L, y + 0.5);
      ctx.lineTo(R, y + 0.5);
      ctx.stroke();
      if (strong) {
        ctx.strokeStyle = "rgba(138, 130, 118, 0.28)";
        ctx.beginPath();
        ctx.moveTo(L, y + 3.5);
        ctx.lineTo(R, y + 3.5);
        ctx.stroke();
      }
      ctx.restore();
    };
    // Key-value row with deliberate tonal hierarchy: softer label on left, darker value on right.
    const row = (label, value, y, o = {}) => {
      const px = o.px || 12.2;
      const labelColour = o.labelColour || o.colour || INK_SOFT;
      const valueColour = o.valueColour || o.colour || INK;
      ctx.font = f(o.valueWeight || o.weight || 400, px);
      ctx.fillStyle = valueColour;
      ctx.textAlign = "right";
      ctx.fillText(value, R, y);
      const vw = ctx.measureText(value).width;
      ctx.font = f(o.labelWeight || o.weight || 400, px);
      ctx.fillStyle = labelColour;
      ctx.textAlign = "left";
      ctx.fillText(fit(ctx, label, inner - vw - 14), L, y);
    };
    // Subtle thermal ink-bleed (replaces the heavy floating drop shadow):
    // mimics ink spreading microscopically into matte paper fibres.
    const bleed = (on, strong) => {
      ctx.shadowColor = on ? (strong ? "rgba(27, 26, 28, 0.14)" : "rgba(43, 41, 44, 0.10)") : "transparent";
      ctx.shadowBlur = on ? (strong ? 1.4 : 0.8) : 0;
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = on ? 0.35 : 0;
    };
    ctx.textBaseline = "alphabetic";
    let y = 0;

    // title (top torn teeth sit in [0..TOOTH], so leave a clean top margin below the teeth)
    y += 50 + TOOTH;
    ctx.fillStyle = INK_STRONG;
    sized(ctx, 800, 32, c.title, inner);
    ctx.textAlign = "center";
    bleed(true, true);
    ctx.fillText(c.title, PW / 2, y);
    bleed(false);

    // the day, and when this was drawn
    y += 30;
    c.head.forEach((h, i) => {
      if (i) y += 21;
      row(h.label, h.value, y, { px: 12.8, labelColour: MUTED, valueColour: INK });
    });
    y += 15;
    rule(y, true);

    // the day's cost
    y += 28;
    ctx.fillStyle = MUTED;
    ctx.font = f(400, 12.5);
    spaced(ctx, c.totalLabel, PW / 2, y, 3.0, inner);
    y += 58;
    ctx.fillStyle = INK_STRONG;
    sized(ctx, 800, 58, c.total, inner);
    ctx.textAlign = "center";
    bleed(true, true);
    ctx.fillText(c.total, PW / 2, y);
    bleed(false);
    y += 22;
    rule(y, true);

    // streak, requests, against an average day
    y += 26;
    c.stats.forEach((s, i) => {
      if (i) y += 21;
      row(s.label, s.value, y, { px: 13.2, labelColour: INK_SOFT, valueColour: INK_STRONG, valueWeight: 700 });
    });
    y += 15;
    rule(y);

    // each agent and its models, by cost
    y += 25;
    row(c.agentHead[0], c.agentHead[1], y, { px: 12, colour: MUTED });
    if (c.empty) {
      y += 27;
      ctx.font = f(400, 13.2);
      ctx.fillStyle = MUTED;
      ctx.textAlign = "left";
      ctx.fillText(c.empty, L, y);
    }
    for (const a of c.agents) {
      y += 27;
      ctx.save();
      ctx.globalAlpha = 0.88;
      drawIcon(ctx, icons.get(a.icon), L, y - 15, 18, scale);
      ctx.restore();
      ctx.font = f(700, 15.2);
      ctx.fillStyle = INK_STRONG;
      bleed(true, false);
      ctx.textAlign = "right";
      ctx.fillText(a.value, R, y);
      const vw = ctx.measureText(a.value).width;
      ctx.textAlign = "left";
      ctx.fillText(fit(ctx, a.name, inner - 26 - vw - 14), L + 26, y);
      bleed(false);
      y += 1;
      for (const m of a.models) {
        y += 25;
        ctx.save();
        ctx.globalAlpha = 0.78;
        drawIcon(ctx, icons.get(m.icon), L + 26, y - 10.5, 12, scale);
        ctx.restore();
        ctx.font = f(400, 13);
        ctx.fillStyle = INK;
        ctx.textAlign = "right";
        ctx.fillText(m.value, R, y);
        const mw = ctx.measureText(m.value).width;
        ctx.fillStyle = INK_SOFT;
        ctx.textAlign = "left";
        ctx.fillText(fit(ctx, m.name, inner - 44 - mw - 14), L + 44, y);
      }
      if (a.more) {
        y += 22;
        ctx.font = f(400, 11.8);
        ctx.fillStyle = MUTED;
        ctx.textAlign = "left";
        ctx.fillText(a.more, L + 44, y);
      }
      y += 4;
    }
    if (c.moreAgents) {
      y += 22;
      ctx.font = f(400, 11.8);
      ctx.fillStyle = MUTED;
      ctx.textAlign = "left";
      ctx.fillText(c.moreAgents, L + 26, y);
    }
    y += 16;
    rule(y);

    // the tokens
    y += 25;
    c.tokens.forEach((s, i) => {
      if (i) y += 21;
      row(s.label, s.value, y, {
        px: 13.2,
        labelColour: i === 0 ? INK : INK_SOFT,
        valueColour: i === 0 ? INK_STRONG : INK,
        labelWeight: i === 0 ? 700 : 400,
        valueWeight: i === 0 ? 700 : 400,
      });
    });
    if (c.note) {
      y += 21;
      row(c.note, "", y, { colour: MUTED, px: 11.6 });
    }
    return Math.ceil(y + 24);
  }

  async function draw() {
    const day = state.day;
    if (!day) return;
    const n = ++state.drawn;
    const bg = state.bg;
    await fonts;
    const c = V.card(day, lang, { span: state.span });
    const icons = new Map();
    const [img] = await Promise.all([
      backdrop(bg),
      ...[...new Set(c.agents.flatMap((a) => [a.icon, ...a.models.map((m) => m.icon)]))].map(async (n) => icons.set(n, await picture(n))),
    ]);
    if (state.day !== day || n !== state.drawn) return;
    const scale = Math.max(2, Math.min(3, Math.ceil(window.devicePixelRatio || 1)));

    // measure, then draw (leave room for both top and bottom torn teeth)
    const ph = slip(document.createElement("canvas").getContext("2d"), c, new Map(), 1) + TOOTH * 2;
    const none = bg.bg === "none";
    const side = none ? 0 : bg.pad;
    const W = PW + side * 2;
    const H = ph + side * 2;
    const top = side;
    const cv = $("card");
    cv.width = W * scale;
    cv.height = H * scale;
    cv.style.aspectRatio = `${W} / ${H}`;
    const ctx = cv.getContext("2d");
    ctx.setTransform(scale, 0, 0, scale, 0, 0);

    // the backdrop the reader picked
    B.paint(ctx, W, H, scale, bg, img);

    // the paper, torn along both top and bottom edges, with layered contact + ambient shadow
    const seed = seedOf(`${day.date || ""}|${state.span}|${day.from || ""}`);
    const paperFill = paperTint(state.opts.tone).base;
    ctx.save();
    ctx.translate(side, top);
    const paper = receiptPath(ph, seed);
    if (!none) {
      // Ambient cast shadow
      ctx.save();
      ctx.shadowColor = B.meta(bg.bg).shadow;
      ctx.shadowBlur = 38;
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = 16;
      ctx.fillStyle = paperFill;
      ctx.fill(paper);
      ctx.restore();
      // Tight contact shadow directly beneath the paper edge
      ctx.save();
      ctx.shadowColor = "rgba(24, 18, 12, 0.20)";
      ctx.shadowBlur = 8;
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = 2.5;
      ctx.fillStyle = paperFill;
      ctx.fill(paper);
      ctx.restore();
    } else {
      ctx.fillStyle = paperFill;
      ctx.fill(paper);
    }

    // Clip to the torn paper silhouette and paint paper fibres, thermal-rendered ink
    // (multiplied into stock), and unified physical lighting + concave/convex fold shading.
    ctx.save();
    ctx.clip(paper);
    paintPaperSurface(ctx, ph, scale, seed, state.opts.tone);
    // Print text & icons onto an offscreen ink buffer with thermal dot jitter & dropouts,
    // then composite onto the paper with multiply so pulp grain breathes through ink.
    const inkLayer = renderThermalInkLayer(c, icons, ph, scale, seed);
    ctx.save();
    ctx.globalCompositeOperation = "multiply";
    ctx.drawImage(inkLayer, 0, 0, PW, ph);
    ctx.restore();
    // Unified physical lighting, alternating valley & raised folds (if enabled), roll curl, and overprint
    paintThermalOverprint(ctx, ph, scale, seed, state.opts.creases);
    // Delicate sunlit inner paper rim
    ctx.strokeStyle = "rgba(255, 255, 254, 0.72)";
    ctx.lineWidth = 1.25;
    ctx.stroke(paper);
    ctx.restore();

    // Hairline outer paper edge so light backdrops still separate cleanly from the slip
    ctx.save();
    ctx.strokeStyle = "rgba(72, 70, 66, 0.15)";
    ctx.lineWidth = 0.75;
    ctx.stroke(paper);
    ctx.restore();

    ctx.restore();
    $("copy").disabled = $("save").disabled = !magpie.image;
    state.size = [W, H];
    fitCard();
  }

  // The card is drawn as large as the page allows, but no taller than the
  // room under the bar, so a whole day is on one screen. The bitmap (and
  // the picture copied or saved) is unchanged: only its size on the page.
  function fitCard() {
    if (!state.size) return;
    const [W, H] = state.size;
    const m = $("main");
    const cs = getComputedStyle(document.body);
    const availW = m.clientWidth;
    const availH = window.innerHeight - m.getBoundingClientRect().top - (parseFloat(cs.paddingBottom) || 0);
    $("card").style.width = `${B.fit(availW, availH, W, H, 760, 160)}px`;
  }
  addEventListener("resize", fitCard);
  new ResizeObserver(fitCard).observe(document.querySelector("header"));
  new ResizeObserver(fitCard).observe($("status"));

  // ---- reading a day ----
  async function load(date) {
    const n = ++state.loading;
    try {
      const span = state.span;
      const params = { date: date || "", tz: zone };
      if (span !== "day") {
        // a week or a month ends on a date, so today's is worked out here
        const end = date || state.day?.today || new Date().toLocaleDateString("en-CA");
        params.date = end;
        params.from = V.spanFrom(span, end);
      }
      const day = await magpie.read("usage:day", params);
      if (n !== state.loading) return;
      // a magpie from before spans answers one day and no `from`
      if (span !== "day" && !day.from) throw new Error("usage:day from");
      state.day = day;
      state.date = day.date;
      status("");
    } catch (e) {
      if (n !== state.loading) return;
      const m = String(e?.message || e);
      // a magpie from before usage:day refuses it as a read it doesn't have
      status(m === "usage:day from" ? V.text(lang).updateSpan : /usage:day/.test(m) ? V.text(lang).update : `${V.text(lang).failed}: ${m}`, true, true);
    }
    paintBar();
    await draw();
  }

  function paintBar() {
    const d = state.day;
    const t = V.text(lang);
    const span = state.span;
    $("date-text").textContent = !d ? "…" : span === "all" ? t.allTime : span === "day" || !d.from ? V.dateLabel(d.date, lang) : `${V.dateLabel(d.from, lang, true)} – ${V.dateLabel(d.date, lang, true)}`;
    const all = span === "all";
    $("next").disabled = !d || all || d.date >= d.today;
    $("today").disabled = !d || all || d.date === d.today;
    $("prev").disabled = !d || all;
    $("date").disabled = all;
    for (const [id, key] of [["prev", span === "day" ? "prev" : "earlier"], ["next", span === "day" ? "next" : "later"]]) {
      $(id).setAttribute("aria-label", t[key]);
      $(id).title = t[key];
    }
    document.querySelectorAll("#spans [data-span]").forEach((b) => b.setAttribute("aria-checked", String(b.dataset.span === span)));
  }

  // ---- the day menu: the days that had calls, newest first ----
  const menu = $("menu");
  let menuOpening = 0;
  async function openMenu() {
    const d = state.day;
    if (!d) return;
    // a day or span in the past knows only the days up to it: the days
    // after it come from a read of today's
    let latest = d.days;
    if (d.date !== d.today) {
      const n = ++menuOpening;
      try { latest = (await magpie.read("usage:day", { date: "", tz: zone })).days; } catch { latest = null; }
      if (n !== menuOpening || state.day !== d) return;
    }
    const days = V.menuDays(d.days, d.today, latest);
    menu.replaceChildren(...days.map((x) => {
      const li = document.createElement("li");
      li.setAttribute("role", "option");
      li.dataset.date = x.date;
      li.setAttribute("aria-selected", String(x.date === d.date));
      const a = document.createElement("span");
      a.textContent = V.dateLabel(x.date, lang);
      const b = document.createElement("span");
      b.textContent = x.tokens ? V.count(x.tokens) : "";
      li.append(a, b);
      return li;
    }));
    menu.hidden = false;
    menu.classList.remove("closing");
    menu.classList.add("opening");
    $("date").setAttribute("aria-expanded", "true");
    requestAnimationFrame(() => menu.classList.remove("opening"));
    menu.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }
  function closeMenu() {
    menuOpening++;
    if (menu.hidden) return;
    $("date").setAttribute("aria-expanded", "false");
    menu.classList.add("closing");
    setTimeout(() => { if (menu.classList.contains("closing")) { menu.hidden = true; menu.classList.remove("closing"); } }, 110);
  }
  $("date").addEventListener("click", (e) => {
    e.stopPropagation();
    if (menu.hidden || menu.classList.contains("closing")) openMenu(); else closeMenu();
  });
  menu.addEventListener("click", (e) => {
    const li = e.target.closest("li");
    if (!li) return;
    closeMenu();
    if (li.dataset.date !== state.date) load(li.dataset.date);
  });
  document.addEventListener("click", (e) => { if (!e.target.closest(".pick")) closeMenu(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeMenu(); });

  $("prev").addEventListener("click", () => state.date && load(V.stepDate(state.span, state.date, -1, state.day?.today || state.date)));
  $("next").addEventListener("click", () => state.date && state.day && state.date < state.day.today && load(V.stepDate(state.span, state.date, 1, state.day.today)));
  $("today").addEventListener("click", () => load(""));
  $("spans").addEventListener("click", (e) => {
    const b = e.target.closest("[data-span]");
    if (!b || b.dataset.span === state.span) return;
    state.span = b.dataset.span;
    paintBar();
    load(state.date === state.day?.today ? "" : state.date);
  });

  // ---- the backdrop: a pattern, a photo from bg/, or the reader's picture ----
  const images = new Map();
  function image(src) {
    if (!images.has(src)) {
      images.set(src, new Promise((ok) => {
        const img = new Image();
        img.onload = () => ok(img);
        img.onerror = () => ok(null);
        img.src = src;
      }));
    }
    return images.get(src);
  }
  // a script of the page's own (bg/<id>.js, bg/thumbs.js): the photos come
  // as data: so the canvas they're drawn on can still be saved
  const scripts = new Map();
  function script(file) {
    if (!scripts.has(file)) {
      scripts.set(file, new Promise((ok) => {
        const s = document.createElement("script");
        s.src = file;
        s.onload = () => ok(true);
        s.onerror = () => { scripts.delete(file); ok(false); };
        document.head.append(s);
      }));
    }
    return scripts.get(file);
  }
  async function photoSrc(id) {
    if (!globalThis.DayPhotos?.[id]) await script(`bg/${id}.js`);
    return globalThis.DayPhotos?.[id] || "";
  }
  // the picture under bg, loaded; null for a pattern
  async function backdrop(bg) {
    if (!B.meta(bg.bg).photo) return null;
    const src = bg.bg === "custom" ? bg.image : await photoSrc(bg.bg);
    return src ? image(src) : null;
  }

  // the reader's pick, kept in the plugin's options; magpie takes a write a
  // second at most, so a slider's run is saved once it settles
  let saveTimer = 0;
  function keep() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(async () => {
      try {
        await magpie.options.set({ ...state.bg, ...state.opts });
      } catch (e) {
        if (/429|too many/i.test(String(e?.message || e))) keep();
        else status(`${V.text(lang).keepFailed}: ${e?.message || e}`, true);
      }
    }, 1100);
  }
  function pick(o) {
    state.bg = B.norm({ ...state.bg, ...o });
    paintPicker();
    keep();
    draw();
  }

  const pop = $("bg-pop");
  const grid = $("bg-grid");
  function swatch(id) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "sw";
    b.dataset.bg = id;
    b.setAttribute("role", "radio");
    return b;
  }
  // a pattern's swatch, drawn by the code that draws the card
  function patternCanvas(id, size) {
    const cv = document.createElement("canvas");
    const s = Math.max(1, Math.min(3, Math.ceil(window.devicePixelRatio || 1)));
    cv.width = cv.height = size * s;
    const ctx = cv.getContext("2d");
    ctx.setTransform(s, 0, 0, s, 0, 0);
    if (id === "none") {
      // nothing, shown the way a picture editor shows it: a chequerboard
      const q = size / 6;
      for (let y = 0; y < 6; y++) for (let x = 0; x < 6; x++) { ctx.fillStyle = (x + y) % 2 ? "#cfcfd4" : "#fafafa"; ctx.fillRect(x * q, y * q, q, q); }
      return cv;
    }
    B.paint(ctx, size, size, s, { ...state.bg, bg: id }, null);
    return cv;
  }
  async function buildGrid() {
    await script("bg/thumbs.js");
    const t = V.text(lang);
    const list = B.list.map((m) => {
      const b = swatch(m.id);
      if (m.photo) {
        const img = document.createElement("img");
        img.alt = "";
        img.src = globalThis.DayThumbs?.[m.id] || "";
        b.append(img);
      } else {
        b.append(patternCanvas(m.id, 60));
      }
      return b;
    });
    if (state.bg.image) {
      const b = swatch("custom");
      const img = document.createElement("img");
      img.alt = "";
      img.src = state.bg.image;
      b.append(img);
      // the reader's picture can go again: a badge at its corner, shown on
      // hover or focus, and always where there is no hover (netube99 on X)
      const own = document.createElement("span");
      own.className = "sw-own";
      const del = document.createElement("button");
      del.type = "button";
      del.className = "sw-del";
      del.id = "bg-del";
      del.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="m5 5 6 6M11 5l-6 6"/></svg>';
      del.setAttribute("aria-label", t.removeImage);
      del.title = t.removeImage;
      own.append(b, del);
      list.push(own);
    }
    const add = document.createElement("button");
    add.type = "button";
    add.className = "sw add";
    add.id = "bg-add";
    add.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 3v10M3 8h10"/></svg>';
    add.setAttribute("aria-label", t.upload);
    add.title = t.upload;
    list.push(add);
    grid.replaceChildren(...list);
    paintPicker();
  }
  function paintPicker() {
    const t = V.text(lang);
    const bg = state.bg;
    grid.querySelectorAll(".sw[data-bg]").forEach((b) => {
      const name = t[`bg-${b.dataset.bg}`];
      b.setAttribute("aria-label", name);
      b.title = name;
      b.setAttribute("aria-checked", String(b.dataset.bg === bg.bg));
    });
    $("pad").value = bg.pad;
    $("blur").value = bg.blur;
    $("dim").value = bg.dim;
    $("tone").value = state.opts.tone;
    $("creases").checked = state.opts.creases;
    pop.classList.toggle("photo", B.meta(bg.bg).photo === true);
    pop.classList.toggle("none", bg.bg === "none");
    paintChip();
  }
  async function paintChip() {
    const cv = $("bg-chip");
    const s = Math.max(1, Math.min(3, Math.ceil(window.devicePixelRatio || 1)));
    cv.width = cv.height = 14 * s;
    const ctx = cv.getContext("2d");
    ctx.setTransform(s, 0, 0, s, 0, 0);
    const bg = state.bg;
    const img = await backdrop(bg);
    if (bg !== state.bg) return;
    if (bg.bg === "none") ctx.drawImage(patternCanvas("none", 14), 0, 0, 14, 14);
    else B.paint(ctx, 14, 14, s, bg, img);
  }

  function openPop() {
    if (!grid.childElementCount) buildGrid();
    pop.hidden = false;
    // the menu hangs from the button's right edge; where the toolbar wrapped
    // and the button sits at the left, that runs off the page, so it hangs
    // from the button's left edge instead
    pop.classList.toggle("left", $("bg").getBoundingClientRect().right < pop.offsetWidth + 8);
    pop.classList.remove("closing");
    pop.classList.add("opening");
    $("bg").setAttribute("aria-expanded", "true");
    requestAnimationFrame(() => pop.classList.remove("opening"));
  }
  function closePop() {
    if (pop.hidden) return;
    $("bg").setAttribute("aria-expanded", "false");
    pop.classList.add("closing");
    setTimeout(() => { if (pop.classList.contains("closing")) { pop.hidden = true; pop.classList.remove("closing"); } }, 120);
  }
  $("bg").addEventListener("click", (e) => {
    e.stopPropagation();
    if (pop.hidden || pop.classList.contains("closing")) openPop(); else closePop();
  });
  grid.addEventListener("click", (e) => {
    if (e.target.closest("#bg-del")) {
      // the grid is drawn again under the click, so it isn't read as a
      // click outside the menu
      e.stopPropagation();
      dropPicture();
      return;
    }
    const b = e.target.closest(".sw");
    if (!b) return;
    if (b.id === "bg-add") $("file").click();
    else pick({ bg: b.dataset.bg });
  });
  for (const id of ["pad", "blur", "dim"]) $(id).addEventListener("input", (e) => pick({ [id]: e.target.value }));
  $("tone").addEventListener("input", (e) => {
    state.opts = normOpts({ ...state.opts, tone: e.target.value });
    keep();
    draw();
  });
  $("creases").addEventListener("change", (e) => {
    state.opts = normOpts({ ...state.opts, creases: !!e.target.checked });
    keep();
    draw();
  });
  document.addEventListener("click", (e) => { if (!e.target.closest(".bgpick")) closePop(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") closePop(); });

  // the reader's own picture, made small enough for the options magpie
  // keeps (64KB a plugin): a JPEG of at most ~44KB as data:
  const readFile = (file) => new Promise((ok, no) => {
    const r = new FileReader();
    r.onload = () => ok(String(r.result));
    r.onerror = () => no(r.error);
    r.readAsDataURL(file);
  });
  async function usePicture(file) {
    if (!file || !/^image\//.test(file.type)) return;
    try {
      const img = await image(await readFile(file));
      if (!img) throw new Error(file.name || "?");
      const iw = img.naturalWidth, ih = img.naturalHeight;
      let out = "";
      for (const edge of [960, 800, 640, 520, 400]) {
        const k = Math.min(1, edge / Math.max(iw, ih));
        const cv = document.createElement("canvas");
        cv.width = Math.max(1, Math.round(iw * k));
        cv.height = Math.max(1, Math.round(ih * k));
        const ctx = cv.getContext("2d");
        ctx.imageSmoothingQuality = "high";
        ctx.drawImage(img, 0, 0, cv.width, cv.height);
        for (const q of [0.82, 0.72, 0.62]) {
          out = cv.toDataURL("image/jpeg", q);
          if (out.length <= 44000) break;
        }
        if (out.length <= 44000) break;
      }
      if (out.length > 44000) throw new Error(file.name || "?");
      pick({ bg: "custom", image: out });
      buildGrid();
    } catch (e) {
      status(`${V.text(lang).imageFailed}: ${e?.message || e}`, true);
    }
  }
  // the picture leaves the saved options; a card drawn on it goes back to
  // the default backdrop (norm), and focus stays in the menu
  function dropPicture() {
    pick({ image: "" });
    buildGrid().then(() => $("bg-add")?.focus());
  }
  $("file").addEventListener("change", (e) => {
    usePicture(e.target.files?.[0]);
    e.target.value = "";
  });
  // a picture dropped on the page or pasted works as well as the picker
  const main = document.querySelector("main");
  document.addEventListener("dragover", (e) => {
    if (![...(e.dataTransfer?.items || [])].some((i) => i.kind === "file")) return;
    e.preventDefault();
    main.classList.add("drop");
  });
  document.addEventListener("dragleave", (e) => { if (!e.relatedTarget) main.classList.remove("drop"); });
  document.addEventListener("drop", (e) => {
    main.classList.remove("drop");
    const f = [...(e.dataTransfer?.files || [])].find((f) => /^image\//.test(f.type));
    if (!f) return;
    e.preventDefault();
    usePicture(f);
  });
  document.addEventListener("paste", (e) => {
    const f = [...(e.clipboardData?.files || [])].find((f) => /^image\//.test(f.type));
    if (f) usePicture(f);
  });

  // ---- sharing ----
  const png = () => new Promise((ok, no) => $("card").toBlob((b) => (b ? ok(b) : no(new Error("no picture"))), "image/png"));
  $("copy").addEventListener("click", async () => {
    const b = $("copy");
    b.disabled = true;
    try {
      await magpie.image.copy(await png());
      b.textContent = V.text(lang).copied;
      setTimeout(() => { b.textContent = V.text(lang).copy; }, 1500);
    } catch (e) {
      status(`${V.text(lang).shareFailed}: ${e?.message || e}`, true);
    } finally {
      b.disabled = false;
    }
  });
  $("save").addEventListener("click", async () => {
    const b = $("save");
    b.disabled = true;
    try {
      const r = await magpie.image.save(await png(), V.fileName(state.date, state.span, state.day?.from));
      if (r?.path) status(`${V.text(lang).saved} ${r.path}`);
    } catch (e) {
      status(`${V.text(lang).shareFailed}: ${e?.message || e}`, true);
    } finally {
      b.disabled = false;
    }
  });

  magpie.onTheme((t) => { lang = t.lang; words(); paintBar(); if (grid.childElementCount) paintPicker(); draw(); });
  // today's numbers keep coming while the page is open
  setInterval(() => { if (state.day && state.date === state.day.today && document.visibilityState !== "hidden") load(state.date); }, 60_000);
  words();
  paintBar();
  try {
    const saved = await magpie.options.get();
    state.bg = B.norm(saved);
    state.opts = normOpts(saved);
  } catch {
    // the default backdrop, until the reader picks one
  }
  paintPicker();
  await load("");
})();
