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
  const state = { date: "", span: "day", day: null, icons: new Map(), loading: 0, drawn: 0, bg: B.norm(null), opts: { creases: true, tone: 25, distort: 50, depth: 50 } };
  // the paper's settings, made sound: tone, distortion and crease depth are
  // 0 to 100; distortion and depth are as the slip first had them at 50
  const normOpts = (o) => {
    const src = o && typeof o === "object" ? o : {};
    const creases = typeof src.creases === "boolean" ? src.creases : true;
    const pct = (v, def) => {
      const n = Math.round(Number(v));
      return Number.isFinite(n) ? Math.min(100, Math.max(0, n)) : def;
    };
    return { creases, tone: pct(src.tone, 25), distort: pct(src.distort, 50), depth: pct(src.depth, 50) };
  };
  // the paper's colour under the light, for the Paper tone slider: 0 is
  // fresh thermal stock, a cool clean white; 100 a slip that has spent a
  // summer in a wallet
  const paperTint = (tone) => {
    const t = Math.min(1, Math.max(0, Number(tone ?? 25) / 100));
    const mix = (a, b) => Math.round(a + (b - a) * t);
    const rgb = [mix(249, 244), mix(250, 234), mix(251, 209)];
    return { rgb, base: `rgb(${rgb.join(", ")})`, warmth: t };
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
  // A thermal head prints one ink. What reads darker or lighter on a slip is
  // how much of it took: bold heats each dot longer, small print is finer.
  // So every tone here is that ink at a density, as the colour it prints on
  // white (the print is multiplied into the paper), never a grey of its own.
  const INK_RGB = [27, 26, 32];
  const inkAt = (d) => INK_RGB.map((v) => Math.round(255 - (255 - v) * d));
  const ink = (d) => `rgb(${inkAt(d).join(", ")})`;
  const INK_STRONG = ink(1);    // the title, the total, each agent, the token total, the stats' figures
  const INK = ink(0.9);         // figures: the date's, each model's cost, the token counts
  const INK_SOFT = ink(0.8);    // labels and model names
  const MUTED = ink(0.62);      // captions: the date's labels, the total's, the table's head, what was left out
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
  // dense: how much ink it takes, as ink() has it. What is left the paper's
  // is white here, since the print is multiplied into the paper.
  function drawIcon(ctx, ic, x, y, size, scale, dense = 1) {
    if (!ic) {
      ctx.fillStyle = ink(dense);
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
          const inked = inkAt(dense), paper = [255, 255, 255];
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
            for (let k = 0; k < 3; k++) p[i + k] = inked[k] + (paper[k] - inked[k]) * l;
          }
          o.putImageData(d, 0, 0);
        }
      } catch {
        clear = true;
      }
    }
    if (clear) {
      o.globalCompositeOperation = "source-in";
      o.fillStyle = ink(dense);
      o.fillRect(0, 0, px, px);
    }
    ctx.drawImage(off, x, y, size, size);
  }

  // ---- the receipt ----
  const PW = 440; // the paper
  const PAD = 30; // the paper's margin; the backdrop's is the reader's (state.bg.pad)
  const TOOTH = 5.5; // the torn edge's teeth

  // A seeded PRNG, so a day's receipt is the same paper, tear, folds and
  // print every time it is drawn.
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

  // Where the slip was folded to go in a pocket, and which way each fold
  // went: an accordion, so a valley and a ridge take turns. y is the fold's
  // middle; tilt is how much lower its right end is than its left.
  function foldsOf(ph, seed) {
    const rnd = mulberry32(seed ^ 0x85ebca6b);
    const n = ph > 880 ? 3 : 2;
    return Array.from({ length: n }, (_, i) => ({
      ridge: i % 2 === 1,
      y: ph * ((i + 1) / (n + 1) + (rnd() - 0.5) * 0.06),
      tilt: (rnd() - 0.5) * 12,
      depth: 0.8 + rnd() * 0.35,
      seed: (rnd() * 4294967296) >>> 0,
    }));
  }

  // The paper's outline. Both ends were torn on the printer's serrated bar:
  // each tooth a little uneven and its sides a little ragged, the tear as a
  // whole a little off square. The sides are slit straight, but a fold
  // leaves a small nick and slight inward pinch in each, as deep as the fold
  // (deep, as paintFold), plus faint edge ripple where the thin stock rests.
  function receiptPath(ph, seed, folds, deep) {
    const rnd = mulberry32(seed ^ 0x9e3779b9);
    const paper = new Path2D();
    const teeth = Math.round(PW / (TOOTH * 1.9));
    const tw = PW / teeth;
    // how far a tear has run off square at x: up to 1.4px, toward one side
    const lean = () => {
      const k = rnd() * 1.4, right = rnd() < 0.5;
      return (x) => k * (right ? x / PW : 1 - x / PW);
    };
    const head = lean(), foot = lean();
    // gentle, organic edge bow so the long slit sides aren't ruler-flat
    const sideBow = (phase, amp) => (y) => Math.sin((y / ph) * Math.PI * 2 + phase) * amp;
    const rightBow = sideBow(rnd() * Math.PI * 2, 0.55 + rnd() * 0.35);
    const leftBow = sideBow(rnd() * Math.PI * 2, 0.55 + rnd() * 0.35);
    // folds pull the side edge very slightly inward across a soft span
    const pinchAt = (y, side) => {
      let d = 0;
      for (const fd of folds) {
        const fy = fd.y + (side * fd.tilt) / 2;
        const dist = Math.abs(y - fy);
        if (dist < 42) {
          const w = Math.cos((dist / 42) * (Math.PI / 2));
          d += (fd.ridge ? 0.45 : 0.75) * Math.min(1.5, deep) * w * w;
        }
      }
      return d;
    };
    let x0 = 0, y0 = TOOTH + head(0);
    // from the last point to (x, y), torn: a few points knocked off the line
    const tear = (x, y, n = 3) => {
      for (let k = 1; k <= n; k++) {
        const t = k / (n + 1);
        paper.lineTo(x0 + (x - x0) * t + (rnd() - 0.5) * 0.7, y0 + (y - y0) * t + (rnd() - 0.5) * 0.7);
      }
      paper.lineTo(x, y);
      x0 = x;
      y0 = y;
    };
    // a tooth's tip tore rather than was cut: a little blunt, a little uneven
    const tip = (x, y, dir) => {
      const half = 0.25 + rnd() * 0.4;
      tear(x + dir * -half, y + dir * rnd() * 0.4);
      tear(x + dir * half, y + dir * rnd() * 0.4, 0);
    };
    paper.moveTo(x0, y0);
    for (let i = 0; i < teeth; i++) {
      const peak = i * tw + tw * (0.36 + rnd() * 0.28);
      tip(peak, rnd() * 1.6 + head(peak), 1);
      const x = (i + 1) * tw;
      tear(x, (i === teeth - 1 ? TOOTH : TOOTH + (rnd() - 0.5) * 1.8) + head(x));
    }
    // trace a long slit side between yStart and yEnd with subtle bow, fold
    // pinch, and crisp crease nicks
    const into = (fd) => (fd.ridge ? 0.38 : 0.68) * Math.min(1.5, deep);
    const traceSide = (baseX, yStart, yEnd, dir, sideSign, bow) => {
      const ordered = dir > 0 ? folds : [...folds].reverse();
      const events = ordered.map((fd) => ({ y: fd.y + (sideSign * fd.tilt) / 2, fd }));
      let cur = yStart;
      const stepTo = (targetY) => {
        const span = Math.abs(targetY - cur);
        const steps = Math.max(1, Math.round(span / 28));
        for (let k = 1; k <= steps; k++) {
          const y = cur + ((targetY - cur) * k) / steps;
          const x = baseX + bow(y) - sideSign * pinchAt(y, sideSign);
          paper.lineTo(x, y);
        }
        cur = targetY;
      };
      for (const ev of events) {
        const pre = ev.y - 2.6 * dir;
        const post = ev.y + 2.6 * dir;
        if ((dir > 0 && pre > cur && post < yEnd) || (dir < 0 && pre < cur && post > yEnd)) {
          stepTo(pre);
          const bx = baseX + bow(ev.y) - sideSign * pinchAt(ev.y, sideSign);
          paper.lineTo(bx - sideSign * into(ev.fd), ev.y);
          paper.lineTo(baseX + bow(post) - sideSign * pinchAt(post, sideSign), post);
          cur = post;
        }
      }
      stepTo(yEnd);
    };
    const rightEnd = ph - TOOTH - foot(PW);
    traceSide(PW, TOOTH + head(PW), rightEnd, 1, 1, rightBow);
    x0 = PW + rightBow(rightEnd) - pinchAt(rightEnd, 1);
    y0 = rightEnd;
    for (let i = teeth - 1; i >= 0; i--) {
      const peak = i * tw + tw * (0.36 + rnd() * 0.28);
      tip(peak, ph - rnd() * 1.6 - foot(peak), -1);
      const x = i * tw;
      tear(x, ph - (i === 0 ? TOOTH : TOOTH + (rnd() - 0.5) * 1.8) - foot(x));
    }
    traceSide(0, ph - TOOTH - foot(0), TOOTH + head(0), -1, -1, leftBow);
    paper.closePath();
    return paper;
  }

  // The stock under the coating: soft clouds where its fibre web is a little
  // thicker or thinner, a few millimetres across, over a coarser unevenness.
  // A layer laid over the paper's colour (warm grey where the paper is
  // duller, white where it is brighter), one sample a CSS pixel; kept for
  // the paper's size and seed.
  let formation = null;
  function paperFormation(ph, seed) {
    const w = PW, h = Math.ceil(ph);
    const key = `${h}|${seed}`;
    if (formation?.key === key) return formation.canvas;
    const cv = document.createElement("canvas");
    cv.width = w;
    cv.height = h;
    const g = cv.getContext("2d");
    const img = g.createImageData(w, h);
    const d = img.data;
    const rnd = mulberry32(seed ^ 0x2545f491);
    // value noise, three octaves: a lattice of random values, eased between
    const lattice = (cell) => {
      const gw = Math.ceil(w / cell) + 2, gh = Math.ceil(h / cell) + 2;
      const v = new Float32Array(gw * gh);
      for (let i = 0; i < v.length; i++) v[i] = rnd() * 2 - 1;
      return { inv: 1 / cell, gw, v };
    };
    const octaves = [[lattice(140), 0.45], [lattice(42), 0.35], [lattice(12), 0.2]];
    const ease = (t) => t * t * (3 - 2 * t);
    const n = new Float32Array(w * h);
    for (const [{ inv, gw, v }, weight] of octaves) {
      for (let y = 0; y < h; y++) {
        const fy = y * inv, iy = fy | 0, ty = ease(fy - iy);
        for (let x = 0; x < w; x++) {
          const fx = x * inv, ix = fx | 0, tx = ease(fx - ix);
          const r0 = iy * gw + ix, r1 = r0 + gw;
          const a = v[r0] + (v[r0 + 1] - v[r0]) * tx;
          const b = v[r1] + (v[r1 + 1] - v[r1]) * tx;
          n[y * w + x] += (a + (b - a) * ty) * weight;
        }
      }
    }
    for (let p = 0, i = 0; p < n.length; p++, i += 4) {
      const v = n[p];
      if (v > 0) {
        d[i] = 104; d[i + 1] = 94; d[i + 2] = 80;
        d[i + 3] = Math.min(255, v * 17);
      } else {
        d[i] = d[i + 1] = d[i + 2] = 255;
        d[i + 3] = Math.min(255, -v * 50);
      }
    }
    g.putImageData(img, 0, 0);
    formation = { key, canvas: cv };
    return cv;
  }

  // The coating's tooth: noise a bitmap pixel fine, each pixel softened by
  // its neighbours. A tile that repeats will do: noise has no shape to be
  // seen repeating.
  let toothTile = null;
  function paperTooth() {
    if (toothTile) return toothTile;
    const n = 192;
    const cv = document.createElement("canvas");
    cv.width = cv.height = n;
    const g = cv.getContext("2d");
    const img = g.createImageData(n, n);
    const d = img.data;
    const rnd = mulberry32(0x51a7e91d);
    const raw = new Float32Array(n * n);
    for (let i = 0; i < raw.length; i++) raw[i] = rnd() - 0.5;
    const at = (x, y) => raw[((y + n) % n) * n + ((x + n) % n)];
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const v = at(x, y) * 0.6 + (at(x + 1, y) + at(x - 1, y) + at(x, y + 1) + at(x, y - 1)) * 0.1;
        const i = (y * n + x) * 4;
        if (v > 0) {
          d[i] = d[i + 1] = d[i + 2] = 255;
          d[i + 3] = Math.round(v * 30);
        } else {
          d[i] = 70; d[i + 1] = 62; d[i + 2] = 52;
          d[i + 3] = Math.round(-v * 20);
        }
      }
    }
    g.putImageData(img, 0, 0);
    toothTile = cv;
    return cv;
  }
  // the tooth over the paper, a tile pixel to a bitmap pixel
  function paintTooth(ctx, ph, scale, alpha) {
    const pat = ctx.createPattern(paperTooth(), "repeat");
    if (!pat) return;
    pat.setTransform(new DOMMatrix().scaleSelf(1 / scale, 1 / scale));
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.fillStyle = pat;
    ctx.fillRect(-4, 0, PW + 8, ph);
    ctx.restore();
  }
  // a few flecks of dust caught in the coating
  function paintSpecks(ctx, ph, seed) {
    const rnd = mulberry32(seed ^ 0x7f4a7c15);
    for (let i = 0, n = 4 + Math.floor(rnd() * 4); i < n; i++) {
      ctx.fillStyle = `rgba(64, 56, 46, ${0.1 + rnd() * 0.16})`;
      ctx.beginPath();
      ctx.arc(8 + rnd() * (PW - 16), 12 + rnd() * (ph - 24), 0.25 + rnd() * 0.4, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // The print: the slip's words and logos as the thermal head lays them
  // down, on an offscreen layer that is then multiplied into the paper.
  // wear (the Distortion slider: 0 at its left, 1 at its middle, 2 at its
  // right) is how much the head's faults show; 0 prints clean. Kept for the
  // slip, its size, seed and wear, so the other sliders don't print it again.
  let printed = null;
  function inkLayer(c, icons, ph, scale, seed, wear, meta) {
    const key = JSON.stringify([c, ph, scale, seed, wear, meta, [...icons].map(([k, v]) => [k, !!v])]);
    if (printed?.key === key) return printed.canvas;
    const w = Math.ceil(PW * scale);
    const h = Math.ceil(ph * scale);
    const off = document.createElement("canvas");
    off.width = w;
    off.height = h;
    const o = off.getContext("2d");
    o.setTransform(scale, 0, 0, scale, 0, 0);
    // slight feed skew as the thermal roll pulls through the rollers (0 at clean)
    if (wear > 0) {
      const skewRnd = mulberry32(seed ^ 0x1b873593);
      const deg = (skewRnd() - 0.5) * 0.24 * Math.min(1.4, wear);
      o.translate(PW / 2, ph / 2);
      o.rotate((deg * Math.PI) / 180);
      o.translate(-PW / 2, -ph / 2);
    }
    slip(o, c, icons, scale, wear, seed, meta);
    if (wear > 0) wearPrint(o, w, h, scale, seed, wear);
    printed = { key, canvas: off };
    return off;
  }

  // The head's faults, s times as strong as at the slider's middle: the
  // soft fringe of a stroke snaps unevenly, as dots are on or off; inside
  // one a dot now and then drops out or takes less; a nozzle column heats a
  // little its own way, one is weak and rarely one leaves a faint streak; a
  // dot row slips a pixel as the roller does and the density wavers row to
  // row; a band of the head runs a touch light all the way down; and a dot
  // that ran cool prints lighter and a little warmer. Every deviation from a
  // clean print is s times as far, and every fault s times as likely, so
  // the faults come in one by one as the slider moves rather than jumping.
  function wearPrint(o, w, h, scale, seed, s) {
    const img = o.getImageData(0, 0, w, h);
    const src = new Uint8ClampedArray(img.data);
    const dst = img.data;
    const rnd = mulberry32(seed ^ 0x6c8e9cf5);
    const by = (m) => 1 + (m - 1) * s;
    // a thermal dot in bitmap pixels: ~0.85 CSS px, a 180–203 dpi head
    const dot = Math.max(1, Math.round(scale * 0.8));
    const cols = Math.ceil(w / dot);
    const rows = Math.ceil(h / dot);
    const colGain = new Float32Array(cols);
    for (let cx = 0; cx < cols; cx++) {
      const g = 0.94 + rnd() * 0.1;
      const weak = rnd(), weakBy = 0.62 + rnd() * 0.22;
      const streak = rnd(), streakBy = 0.35 + rnd() * 0.18;
      // never quite gone, so a worn slip still reads (the weakest at the middle is 0.33)
      colGain[cx] = Math.max(0.3, by(g * (weak < 0.018 * s ? weakBy : streak < 0.004 * s ? streakBy : 1)));
    }
    const rowShift = new Int8Array(rows);
    const rowGain = new Float32Array(rows);
    for (let ry = 0; ry < rows; ry++) {
      const r = rnd();
      rowShift[ry] = r < 0.07 * s ? -1 : r > 1 - 0.07 * s ? 1 : 0;
      rowGain[ry] = by(0.94 + rnd() * 0.11);
    }
    // bands of the head that print a touch light down the whole slip
    const bands = mulberry32(seed ^ 0x3c6ef372);
    const xGain = new Float32Array(w).fill(1);
    for (let i = 0; i < 8; i++) {
      const x0 = (PAD * 0.4 + bands() * (PW - PAD * 0.8)) * scale;
      const bw = (7 + bands() * 20) * scale;
      for (let x = Math.max(0, Math.floor(x0)); x < Math.min(w, x0 + bw); x++) xGain[x] *= 1 - 0.08 * s * (1 - Math.abs(((x - x0) / bw) * 2 - 1));
    }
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
        let k;
        if (a < 215) {
          if (hCell < 0.24 * s && a < 125) k = 1 - 0.72 * s;
          else if (hCell > 1 - 0.22 * s && a > 90) k = 1 + 0.18 * s;
          else k = by(0.78 + hFine * 0.34);
        } else if (hCell < 0.022 * s) k = by(0.18 + hFine * 0.26);
        else if (hCell < 0.075 * s) k = by(0.68 + hFine * 0.18);
        else k = by(0.88 + hFine * 0.16);
        const density = colGain[cx] * rGain * xGain[x];
        dst[di + 3] = Math.max(0, Math.min(255, Math.round(a * Math.max(0, k) * density)));
        const cool = density < 0.85 ? (0.85 - density) * 45 : 0;
        dst[di] = Math.min(255, src[si] + cool);
        dst[di + 1] = Math.min(255, src[si + 1] + cool);
        dst[di + 2] = Math.min(255, src[si + 2] + cool * 0.92);
      }
    }
    o.putImageData(img, 0, 0);
  }

  // The light on the slip, over the paper and its print alike: a soft key
  // light from the top left, the sides and the ends lifting a little off the
  // table, and each fold. Shade takes the colour down (SHADE(a), drawn over);
  // light lifts it in proportion (LIFT(k)(a), by colour-dodge: k brighter at
  // a of its strength), so print on a lit slope is lit as the paper is, not
  // washed out as a screen of white would leave it.
  const SHADE = (a) => `rgba(28, 22, 14, ${a})`;
  const LIFT = (k) => {
    const v = Math.round(255 * (1 - 1 / (1 + k)));
    return (a) => `rgba(${v}, ${v}, ${v}, ${a})`;
  };
  // Subtle thermal stock character that sits beneath the ink: faint pressure
  // tracks from the printer's twin feed rollers and, as the paper ages
  // (warmth), soft foxing/handling discoloration near the outer edges.
  function paintStockWear(ctx, ph, seed, tint) {
    const rnd = mulberry32(seed ^ 0x5f3759df);
    ctx.save();
    // twin platen/feed roller guide tracks running vertically along the roll
    const trackInset = 18 + rnd() * 5;
    for (const tx of [trackInset, PW - trackInset]) {
      const g = ctx.createLinearGradient(tx - 6, 0, tx + 6, 0);
      g.addColorStop(0, "rgba(255, 255, 255, 0)");
      g.addColorStop(0.5, `rgba(255, 255, 255, ${0.14 + tint.warmth * 0.06})`);
      g.addColorStop(1, "rgba(255, 255, 255, 0)");
      ctx.fillStyle = g;
      ctx.fillRect(tx - 6, 0, 12, ph);
    }
    // gentle perimeter yellowing / wallet-edge handling as Paper tone rises
    if (tint.warmth > 0.12) {
      const k = (tint.warmth - 0.12) / 0.88;
      const edgeA = 0.08 * k;
      const left = ctx.createLinearGradient(0, 0, 34, 0);
      left.addColorStop(0, `rgba(146, 114, 62, ${edgeA})`);
      left.addColorStop(1, "rgba(146, 114, 62, 0)");
      ctx.fillStyle = left;
      ctx.fillRect(0, 0, 34, ph);
      const right = ctx.createLinearGradient(PW - 34, 0, PW, 0);
      right.addColorStop(0, "rgba(146, 114, 62, 0)");
      right.addColorStop(1, `rgba(146, 114, 62, ${edgeA * 1.1})`);
      ctx.fillStyle = right;
      ctx.fillRect(PW - 34, 0, 34, ph);
      const top = ctx.createLinearGradient(0, 0, 0, 42);
      top.addColorStop(0, `rgba(140, 108, 58, ${edgeA * 1.15})`);
      top.addColorStop(1, "rgba(140, 108, 58, 0)");
      ctx.fillStyle = top;
      ctx.fillRect(0, 0, PW, 42);
      const bot = ctx.createLinearGradient(0, ph - 42, 0, ph);
      bot.addColorStop(0, "rgba(140, 108, 58, 0)");
      bot.addColorStop(1, `rgba(140, 108, 58, ${edgeA * 1.05})`);
      ctx.fillStyle = bot;
      ctx.fillRect(0, ph - 42, PW, 42);
      // subtle thumb-wear / wallet-scuff smudges near edges on aged slips
      for (let i = 0; i < 3; i++) {
        const sx = i % 2 === 0 ? 18 + rnd() * 44 : PW - 18 - rnd() * 44;
        const sy = ph * (0.18 + i * 0.28 + (rnd() - 0.5) * 0.12);
        const r = 46 + rnd() * 38;
        const sm = ctx.createRadialGradient(sx, sy, 0, sx, sy, r);
        sm.addColorStop(0, `rgba(128, 98, 52, ${0.048 * k})`);
        sm.addColorStop(0.6, `rgba(128, 98, 52, ${0.018 * k})`);
        sm.addColorStop(1, "rgba(128, 98, 52, 0)");
        ctx.fillStyle = sm;
        ctx.fillRect(sx - r, sy - r, r * 2, r * 2);
      }
    }
    ctx.restore();
  }

  function paintLight(ctx, ph, folds, tint, deep) {
    const band = (style, y, h) => {
      ctx.fillStyle = style;
      ctx.fillRect(-4, y, PW + 8, h);
    };
    ctx.save();
    // subtle glossy thermal coating sheen catching the top-left key light
    const sheen = ctx.createLinearGradient(0, 0, PW * 0.9, ph * 0.55);
    sheen.addColorStop(0, "rgba(255, 255, 255, 0)");
    sheen.addColorStop(0.26, "rgba(255, 255, 255, 0.045)");
    sheen.addColorStop(0.38, "rgba(255, 255, 255, 0)");
    ctx.globalCompositeOperation = "color-dodge";
    band(sheen, 0, ph);
    ctx.globalCompositeOperation = "source-over";
    const key = ctx.createRadialGradient(PW * 0.22, ph * 0.1, 0, PW * 0.22, ph * 0.1, Math.hypot(PW, ph) * 0.95);
    key.addColorStop(0, SHADE(0));
    key.addColorStop(0.35, SHADE(0.008));
    key.addColorStop(0.7, SHADE(0.032));
    key.addColorStop(1, SHADE(0.056));
    band(key, 0, ph);
    const sides = ctx.createLinearGradient(0, 0, PW, 0);
    sides.addColorStop(0, SHADE(0.035));
    sides.addColorStop(0.045, SHADE(0.01));
    sides.addColorStop(0.12, SHADE(0));
    sides.addColorStop(0.88, SHADE(0));
    sides.addColorStop(0.955, SHADE(0.014));
    sides.addColorStop(1, SHADE(0.042));
    band(sides, 0, ph);
    // the top end curls up and so turns from the light; the foot less so
    const head = ctx.createLinearGradient(0, 0, 0, 46);
    head.addColorStop(0, SHADE(0.068));
    head.addColorStop(0.38, SHADE(0.02));
    head.addColorStop(1, SHADE(0));
    band(head, 0, 46);
    const foot = ctx.createLinearGradient(0, ph - 32, 0, ph);
    foot.addColorStop(0, SHADE(0));
    foot.addColorStop(0.58, SHADE(0.014));
    foot.addColorStop(1, SHADE(0.046));
    band(foot, ph - 32, 32);
    for (const fd of folds) paintFold(ctx, fd, tint, deep);
    ctx.restore();
  }

  // One fold, as it lies once the slip is opened out again. A valley dips
  // into the table: the slope above it turns from the light and the one
  // below turns to it, with a fine dark line in the crease. A ridge stands
  // up off it: lit above, a bright line along its crest, its far side in
  // shade. Each slope is steepest at the crease and flattens out away from
  // it; how sharp the fold is wanders along its length; and where it
  // crosses the print the coating has cracked, so the ink breaks along it.
  // deep is the Crease depth slider: 0 at its left (no fold to see), 1 at
  // its middle, 2 at its right.
  function paintFold(ctx, fd, tint, deep) {
    const rnd = mulberry32(fd.seed);
    const s = fd.depth * deep;
    if (!(s > 0)) return;
    const X = -PW * 0.6, W = Math.ceil(PW * 1.2);
    // how strong the fold is along its length, as a gradient from x0 across it
    const wander = Array.from({ length: 9 }, () => 0.45 + rnd() * 0.55);
    const along = (g, x0, colour) => {
      const grad = g.createLinearGradient(x0, 0, x0 + W, 0);
      wander.forEach((w, k) => grad.addColorStop(k / 8, colour(w)));
      return grad;
    };
    // a slope from the crease out to L on one side (-1 above, 1 below), a
    // pixel or two over the crease so the turn is not a cut; colour(v) is
    // its colour at v of its strength. Drawn as a mask a CSS pixel a
    // sample, which the wander then takes down along the fold.
    const slope = (side, L, colour, mode) => {
      const y0 = side < 0 ? -L : -2, h = L + 2;
      const m = document.createElement("canvas");
      m.width = W;
      m.height = h;
      const g = m.getContext("2d");
      const grad = g.createLinearGradient(0, 0, 0, h);
      const stops = [[-side, 0.5], [-side * 2, 0]];
      for (const d of [0, 1, 2, 3.5, 5.5, 8, 12, 17, 24, 33, 45, 60, 80, 100, 120]) {
        if (d < L) stops.push([side * d, (0.62 * Math.exp(-d / 7) + 0.38 * Math.exp(-d / 34)) * (1 - (d / L) ** 2)]);
      }
      stops.push([side * L, 0]);
      stops.sort((p, q) => p[0] - q[0]);
      for (const [y, v] of stops) grad.addColorStop((y - y0) / h, colour(v));
      g.fillStyle = grad;
      g.fillRect(0, 0, W, h);
      g.globalCompositeOperation = "destination-in";
      g.fillStyle = along(g, 0, (w) => `rgba(0, 0, 0, ${w})`);
      g.fillRect(0, 0, W, h);
      ctx.globalCompositeOperation = mode;
      ctx.drawImage(m, X, y0, W, h);
    };
    // the crease itself: a hairline, not quite straight
    const crease = (y, colour, mode) => {
      ctx.globalCompositeOperation = mode;
      ctx.beginPath();
      for (let x = X; x <= X + W; x += 22) ctx.lineTo(x, y + (rnd() - 0.5) * 0.5);
      ctx.lineWidth = 0.9;
      ctx.strokeStyle = along(ctx, X, colour);
      ctx.stroke();
    };
    ctx.save();
    ctx.translate(PW / 2, fd.y);
    ctx.rotate(Math.atan2(fd.tilt, PW));
    if (!fd.ridge) {
      slope(-1, 110, (v) => SHADE(0.05 * s * v), "source-over");
      slope(1, 80, LIFT(0.024 * s), "color-dodge");
      crease(0, (w) => SHADE(0.12 * s * w), "source-over");
    } else {
      slope(-1, 80, LIFT(0.022 * s), "color-dodge");
      slope(1, 120, (v) => SHADE(0.055 * s * v), "source-over");
      crease(-0.6, LIFT(0.05 * s), "color-dodge");
    }
    // the cracked coating: short breaks of bare paper along the crease,
    // which show where they cross ink and hardly at all where they don't
    ctx.globalCompositeOperation = "lighten";
    ctx.fillStyle = `rgb(${tint.rgb.map((v) => Math.round(v * 0.95)).join(", ")})`;
    const cy = fd.ridge ? -0.8 : -0.1;
    for (let x = X; x < X + W;) {
      const len = 0.5 + rnd() * 2.2;
      if (rnd() < 0.55) {
        ctx.globalAlpha = Math.min(1, (0.5 + rnd() * 0.5) * deep);
        ctx.fillRect(x, cy + (rnd() - 0.5) * 0.6, len, 0.4 + rnd() * 0.5);
      }
      x += len + rnd() * 3;
    }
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
  // took. Run once on a scratch canvas to measure, then on the print layer.
  // What stands out does so as a receipt's print does: by size and weight
  // first, then by how dense the ink is (ink()). wear is inkLayer's.
  // A Code-128 style bar pattern, seeded from the slip's date/span/cost so
  // the bottom of the receipt closes like a real POS printout.
  function drawBarcode(ctx, x, y, width, height, seed, code) {
    const rnd = mulberry32(seed ^ 0x4b1d9e37);
    const guard = [2, 1, 1, 2, 1, 3];
    const bars = [...guard];
    let units = guard.reduce((a, b) => a + b, 0) * 2;
    const targetUnits = 112;
    while (units < targetUnits - 6) {
      const w = 1 + Math.floor(rnd() * 3.4);
      bars.push(w);
      units += w;
    }
    bars.push(...[...guard].reverse());
    const totalUnits = bars.reduce((a, b) => a + b, 0);
    const u = width / totalUnits;
    ctx.fillStyle = ink(0.9);
    let cx = x;
    for (let i = 0; i < bars.length; i++) {
      const bw = bars[i] * u;
      if (i % 2 === 0) {
        const isGuard = i < 4 || i >= bars.length - 4;
        ctx.fillRect(cx, y, Math.max(0.85, bw), isGuard ? height + 3.5 : height);
      }
      cx += bw;
    }
    ctx.fillStyle = MUTED;
    ctx.font = f(400, 10.2);
    spaced(ctx, code, x + width / 2, y + height + 16, 2.2, width);
  }

  function slip(ctx, c, icons, scale, wear = 0, seed = 0, meta = {}) {
    const L = PAD, R = PW - PAD, inner = R - L;
    // a rule as a receipt printer prints one: a row of hyphens, and where it
    // closes the head and the total a second row under it, like "="
    const rule = (y, strong) => {
      const n = Math.round(inner / 5);
      const pitch = inner / n;
      ctx.fillStyle = strong ? ink(0.7) : ink(0.55);
      for (const dy of strong ? [0, 3] : [0]) {
        for (let k = 0; k < n; k++) ctx.fillRect(L + pitch * (k + 0.19), y + dy, pitch * 0.62, 1);
      }
    };
    // a label at the left and its value at the right, with optional receipt dot leaders
    const row = (label, value, y, o = {}) => {
      const px = o.px || 12.2;
      ctx.font = f(o.valueWeight || o.weight || 400, px);
      ctx.fillStyle = o.valueColour || o.colour || INK;
      ctx.textAlign = "right";
      ctx.fillText(value, R, y);
      const vw = ctx.measureText(value).width;
      ctx.font = f(o.labelWeight || o.weight || 400, px);
      ctx.fillStyle = o.labelColour || o.colour || INK_SOFT;
      ctx.textAlign = "left";
      const shown = fit(ctx, label, inner - vw - 14);
      ctx.fillText(shown, L, y);
      if (o.leader && value) {
        const lw = ctx.measureText(shown).width;
        const x0 = L + lw + 8;
        const x1 = R - vw - 8;
        if (x1 - x0 >= 18) {
          ctx.fillStyle = ink(0.32);
          for (let dx = x0 + ((6 - (x0 % 6)) % 6); dx <= x1; dx += 6) {
            ctx.fillRect(dx, y - 2.2, 1.15, 1.15);
          }
        }
      }
    };
    // the ink spreading a hair into the paper around bold print, more as the head wears
    const bleed = (on, strong) => {
      ctx.shadowColor = on && wear > 0 ? (strong ? `rgba(27, 26, 28, ${0.14 * wear})` : `rgba(43, 41, 44, ${0.1 * wear})`) : "transparent";
      ctx.shadowBlur = on ? (strong ? 1.4 : 0.8) : 0;
      ctx.shadowOffsetX = 0;
      ctx.shadowOffsetY = on ? 0.35 : 0;
    };
    ctx.textBaseline = "alphabetic";
    let y = 0;

    // the title (the top's torn teeth are in [0, TOOTH], so the margin is below them)
    y += 24 + TOOTH;
    // quiet POS terminal stamp above the title
    const slipNo = String((seed % 9000) + 1000);
    const stamp = `MAGPIE POS · #${slipNo}`;
    ctx.fillStyle = MUTED;
    ctx.font = f(400, 10.4);
    spaced(ctx, stamp, PW / 2, y, 2.2, inner);

    y += 38;
    ctx.fillStyle = INK_STRONG;
    sized(ctx, 800, 32, c.title, inner);
    ctx.textAlign = "center";
    bleed(true, true);
    ctx.fillText(c.title, PW / 2, y);
    bleed(false);

    // the day, and when this was drawn
    y += 28;
    c.head.forEach((h, i) => {
      if (i) y += 21;
      row(h.label, h.value, y, { px: 12.6, labelColour: MUTED, valueColour: INK });
    });
    y += 16;
    rule(y, true);

    // the day's cost
    y += 30;
    ctx.fillStyle = MUTED;
    ctx.font = f(400, 11.8);
    spaced(ctx, c.totalLabel, PW / 2, y, 3.0, inner);
    y += 56;
    ctx.fillStyle = INK_STRONG;
    sized(ctx, 800, 58, c.total, inner);
    ctx.textAlign = "center";
    bleed(true, true);
    ctx.fillText(c.total, PW / 2, y);
    bleed(false);
    if (c.totalNote) {
      y += 22;
      ctx.fillStyle = MUTED;
      ctx.font = f(400, 10.2);
      spaced(ctx, c.totalNote, PW / 2, y, 1.0, inner);
      y += 16;
    } else {
      y += 22;
    }
    rule(y, true);

    // streak, requests, against an average day
    y += 26;
    c.stats.forEach((s, i) => {
      if (i) y += 21;
      row(s.label, s.value, y, { px: 13.0, labelColour: INK_SOFT, valueColour: INK_STRONG, valueWeight: 700, leader: true });
    });
    y += 16;
    rule(y);

    // each agent and its models, by cost
    y += 25;
    row(c.agentHead[0], c.agentHead[1], y, { px: 11.8, colour: MUTED });
    if (c.empty) {
      y += 27;
      ctx.font = f(400, 13.2);
      ctx.fillStyle = INK_SOFT;
      ctx.textAlign = "left";
      ctx.fillText(c.empty, L, y);
    }
    for (const a of c.agents) {
      y += 28;
      drawIcon(ctx, icons.get(a.icon), L, y - 15, 18, scale, 0.96);
      ctx.font = f(700, 15.0);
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
        y += 24;
        drawIcon(ctx, icons.get(m.icon), L + 26, y - 10.5, 12, scale, 0.8);
        ctx.font = f(400, 12.8);
        ctx.fillStyle = INK;
        ctx.textAlign = "right";
        ctx.fillText(m.value, R, y);
        const mw = ctx.measureText(m.value).width;
        ctx.fillStyle = INK_SOFT;
        ctx.textAlign = "left";
        const mName = fit(ctx, m.name, inner - 44 - mw - 14);
        ctx.fillText(mName, L + 44, y);
        const lx0 = L + 44 + ctx.measureText(mName).width + 8;
        const lx1 = R - mw - 8;
        if (lx1 - lx0 >= 16) {
          ctx.fillStyle = ink(0.28);
          for (let dx = lx0 + ((6 - (lx0 % 6)) % 6); dx <= lx1; dx += 6) {
            ctx.fillRect(dx, y - 2.1, 1.05, 1.05);
          }
        }
      }
      if (a.more) {
        y += 21;
        ctx.font = f(400, 11.6);
        ctx.fillStyle = MUTED;
        ctx.textAlign = "left";
        ctx.fillText(a.more, L + 44, y);
      }
      y += 4;
    }
    if (c.moreAgents) {
      y += 21;
      ctx.font = f(400, 11.6);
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
        px: 13.0,
        labelColour: i === 0 ? INK_STRONG : INK_SOFT,
        valueColour: i === 0 ? INK_STRONG : INK,
        weight: i === 0 ? 700 : 400,
        leader: i > 0,
      });
    });
    if (c.note) {
      y += 21;
      row(c.note, "", y, { colour: MUTED, px: 11.4 });
    }

    // thermal receipt barcode footer (quiet serial code derived from the slip's date & seed)
    y += 18;
    rule(y);
    y += 18;
    const rawDate = String(meta.date || "00000000").replace(/-/g, "");
    const check = ((seed >>> 0) % 900000 + 100000).toString();
    const code = `${rawDate}-${slipNo}-${check}`;
    drawBarcode(ctx, L + 34, y, inner - 68, 30, seed, code);
    y += 50;

    return Math.ceil(y + 18);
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

    // measure, then draw (with room for the torn teeth at both ends)
    const seed = seedOf(`${day.date || ""}|${state.span}|${day.from || ""}`);
    const slipMeta = { date: day.date || "", span: state.span };
    const ph = slip(document.createElement("canvas").getContext("2d"), c, new Map(), 1, 0, seed, slipMeta) + TOOTH * 2;
    const none = bg.bg === "none";
    const side = none ? 0 : bg.pad;
    const W = PW + side * 2;
    const H = ph + side * 2;
    const cv = $("card");
    cv.width = W * scale;
    cv.height = H * scale;
    cv.style.aspectRatio = `${W} / ${H}`;
    const ctx = cv.getContext("2d");
    ctx.setTransform(scale, 0, 0, scale, 0, 0);

    // the backdrop the reader picked
    B.paint(ctx, W, H, scale, bg, img);

    // the slip: for the same day, the same paper, tear, folds and print
    const folds = state.opts.creases ? foldsOf(ph, seed) : [];
    const deep = state.opts.depth / 50;
    const tint = paperTint(state.opts.tone);
    const paper = receiptPath(ph, seed, folds, deep);
    ctx.save();
    // slight casual resting angle on a backdrop (never rotated when transparent/none,
    // and only when the backdrop padding has room so corners never clip)
    const maxCornerDrop = (PW / 2) * Math.sin((0.9 * Math.PI) / 180) + (ph / 2) * (1 - Math.cos((0.9 * Math.PI) / 180));
    const canTilt = !none && side >= Math.max(36, maxCornerDrop + 12);
    const restAngle = canTilt ? ((mulberry32(seed ^ 0x94d049bb)() - 0.5) * 1.15 * Math.PI) / 180 : 0;
    ctx.translate(W / 2, H / 2);
    if (restAngle) ctx.rotate(restAngle);
    ctx.translate(-PW / 2, -ph / 2);
    if (!none) {
      // its shadow on the backdrop: the room's soft light (offset subtly down-right
      // to match the top-left key light), nearer in, and where it touches.
      // A shadow's blur and offset are the bitmap's pixels, not the drawing's,
      // so they are scaled here.
      const shadow = (colour, blur, dx, dy) => {
        ctx.save();
        ctx.shadowColor = colour;
        ctx.shadowBlur = blur * scale;
        ctx.shadowOffsetX = dx * scale;
        ctx.shadowOffsetY = dy * scale;
        ctx.fillStyle = tint.base;
        ctx.fill(paper);
        ctx.restore();
      };
      shadow(B.meta(bg.bg).shadow, 22, 2.4, 9.5);
      shadow("rgba(22, 16, 8, 0.16)", 4.2, 0.9, 1.8);
      shadow("rgba(22, 16, 8, 0.22)", 0.85, 0.2, 0.45);
    }
    ctx.save();
    ctx.clip(paper);
    // the stock
    ctx.fillStyle = tint.base;
    ctx.fillRect(-4, 0, PW + 8, ph);
    ctx.drawImage(paperFormation(ph, seed), 0, 0, PW, Math.ceil(ph));
    paintStockWear(ctx, ph, seed, tint);
    paintTooth(ctx, ph, scale, 1);
    paintSpecks(ctx, ph, seed);
    // the print, taken into the coating; on an old slip it has faded a little
    ctx.globalCompositeOperation = "multiply";
    ctx.globalAlpha = 1 - tint.warmth * 0.14;
    ctx.drawImage(inkLayer(c, icons, ph, scale, seed, state.opts.distort / 50, slipMeta), 0, 0, PW, ph);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
    // the coating's tooth shows in the print too
    paintTooth(ctx, ph, scale, 0.4);
    paintLight(ctx, ph, folds, tint, deep);
    // a faint sunlit rim on the top-left edge and cut shade around the silhouette
    ctx.save();
    ctx.translate(-0.7, -0.7);
    ctx.strokeStyle = "rgba(255, 255, 255, 0.42)";
    ctx.lineWidth = 1.0;
    ctx.stroke(paper);
    ctx.restore();
    // subtle serrated tear fiber micro-highlights along top and bottom teeth
    ctx.save();
    const topRim = ctx.createLinearGradient(0, 0, 0, TOOTH + 2);
    topRim.addColorStop(0, "rgba(255, 255, 255, 0.55)");
    topRim.addColorStop(1, "rgba(255, 255, 255, 0)");
    ctx.fillStyle = topRim;
    ctx.fillRect(0, 0, PW, TOOTH + 2);
    const botRim = ctx.createLinearGradient(0, ph - TOOTH - 2, 0, ph);
    botRim.addColorStop(0, "rgba(40, 32, 22, 0)");
    botRim.addColorStop(1, "rgba(40, 32, 22, 0.06)");
    ctx.fillStyle = botRim;
    ctx.fillRect(0, ph - TOOTH - 2, PW, TOOTH + 2);
    ctx.restore();
    ctx.strokeStyle = SHADE(0.065);
    ctx.lineWidth = 1.15;
    ctx.stroke(paper);
    ctx.restore();
    // and a hairline outside it, so a light backdrop still parts from the slip
    ctx.strokeStyle = "rgba(60, 56, 50, 0.13)";
    ctx.lineWidth = 0.6;
    ctx.stroke(paper);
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

  // a slider's track is filled up to its thumb (style.css's --fill): WebKit
  // and Chromium draw no progress of their own on a styled slider
  const fillTrack = (el) => el.style.setProperty("--fill", `${((el.value - el.min) / (el.max - el.min)) * 100}%`);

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
    $("distort").value = state.opts.distort;
    $("creases").checked = state.opts.creases;
    $("depth").value = state.opts.depth;
    $("depth").disabled = !state.opts.creases;
    for (const id of ["pad", "blur", "dim", "tone", "distort", "depth"]) fillTrack($(id));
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
    // the menu hangs from the button's right edge by default, or from its left
    // edge when the button sits near the left side of the bar (e.g. in the studio bar)
    const rect = $("bg").getBoundingClientRect();
    const canRight = rect.right >= pop.offsetWidth + 8;
    const canLeft = window.innerWidth - rect.left >= pop.offsetWidth + 8;
    pop.classList.toggle("left", !canRight || (canLeft && rect.left < window.innerWidth / 2));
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
  // the paper's sliders and switch: kept with the backdrop, the card drawn again
  for (const id of ["tone", "distort", "depth"]) {
    $(id).addEventListener("input", (e) => {
      fillTrack(e.target);
      state.opts = normOpts({ ...state.opts, [id]: e.target.value });
      keep();
      draw();
    });
  }
  $("creases").addEventListener("change", (e) => {
    state.opts = normOpts({ ...state.opts, creases: !!e.target.checked });
    $("depth").disabled = !state.opts.creases;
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
