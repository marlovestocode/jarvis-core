'use strict';
// The phone app's light globe (Phase 5): a 2D canvas, no WebGL, no map service. The texture is globe-earth.png from the PC (one grey
// byte a pixel: 128 is sea level), drawn as an orthographic globe pixel by pixel, with the real day and night from the sun's position.
// Drag to spin (it coasts), double-tap to fly home. Pins: home, the phone (when the owner shares the location) and a storm ring at
// home when there is an active alert. window.JarvisGlobe.mount(canvas, opts) → { set(opts), pins(list), flyTo(lat, lon), stop() }
(() => {
  const RAD = Math.PI / 180;
  let earth = null;   // { w, h, px: Uint8Array }
  let loading = null;
  function loadEarth() {
    if (earth) return Promise.resolve(earth);
    if (loading) return loading;
    loading = new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        const c = document.createElement('canvas');
        c.width = img.width; c.height = img.height;
        const g = c.getContext('2d', { willReadFrequently: true });
        g.drawImage(img, 0, 0);
        const d = g.getImageData(0, 0, c.width, c.height).data;
        const px = new Uint8Array(c.width * c.height);
        for (let i = 0; i < px.length; i++) px[i] = d[i * 4];
        earth = { w: c.width, h: c.height, px };
        resolve(earth);
      };
      img.onerror = () => { loading = null; reject(new Error('The globe map did not load.')); };
      img.src = '/globe-earth.png';
    });
    return loading;
  }

  // where the sun is overhead now (low-precision solar position; good to a fraction of a degree)
  function subsolar(t = Date.now()) {
    const d = t / 86400000 - 10957.5;   // days since J2000
    const g = (357.529 + 0.98560028 * d) * RAD, q = 280.459 + 0.98564736 * d;
    const L = (q + 1.915 * Math.sin(g) + 0.020 * Math.sin(2 * g)) * RAD, e = (23.439 - 0.00000036 * d) * RAD;
    const dec = Math.asin(Math.sin(e) * Math.sin(L));
    const ra = Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L));
    const gmst = (18.697374558 + 24.06570982441908 * d) % 24;
    let lon = (ra / RAD - gmst * 15) % 360;
    if (lon < -180) lon += 360; if (lon > 180) lon -= 360;
    return { lat: dec / RAD, lon };
  }

  // colour ramps by style; hue is the app accent
  function palette(style, hue) {
    const hsl = (h, s, l) => {
      s /= 100; l /= 100;
      const k = n => (n + h / 30) % 12, a = s * Math.min(l, 1 - l);
      const f = n => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
      return [Math.round(f(0) * 255), Math.round(f(8) * 255), Math.round(f(4) * 255)];
    };
    const lut = new Uint8Array(256 * 3);
    for (let v = 0; v < 256; v++) {
      let c;
      if (style === 'natural') {
        if (v < 128) { const t = v / 127; c = [Math.round(6 + 20 * t), Math.round(22 + 60 * t), Math.round(52 + 90 * t)]; }
        else { const t = (v - 128) / 127; c = t < 0.08 ? [70, 110, 60] : t < 0.35 ? [Math.round(70 + 90 * t), Math.round(110 - 10 * t), Math.round(60 + 10 * t)] : t < 0.7 ? [Math.round(150 - 20 * t), Math.round(120 - 30 * t), 80] : [Math.round(200 + 50 * t), Math.round(200 + 50 * t), Math.round(205 + 50 * t)]; }
      } else if (style === 'mono') {
        c = v < 128 ? [4, 8, 12].map(x => x + Math.round(v / 127 * 10)) : [Math.round(140 + (v - 128) * 0.9), Math.round(150 + (v - 128) * 0.8), Math.round(160 + (v - 128) * 0.7)];
      } else {   // holo: accent land, deep ocean
        c = v < 128 ? hsl(hue, 70, 4 + v / 127 * 9) : hsl(hue, 85, 30 + (v - 128) / 127 * 40);
      }
      lut[v * 3] = Math.min(255, c[0]); lut[v * 3 + 1] = Math.min(255, c[1]); lut[v * 3 + 2] = Math.min(255, c[2]);
    }
    return lut;
  }

  function mount(canvas, opts = {}) {
    const g = canvas.getContext('2d');
    const state = {
      lat: opts.lat ?? 25, lon: opts.lon ?? -40, vLon: 0, vLat: 0, zoom: 1, style: opts.style || 'holo', hue: opts.hue ?? 193,
      night: opts.night !== false, grid: opts.grid !== false, spin: opts.spin !== false, pins: [], lut: null, raf: 0, last: 0, dirty: true,
      fly: null, size: 0, img: null, dragging: false,
    };
    state.lut = palette(state.style, state.hue);

    function resize() {
      const css = Math.min(canvas.parentElement.clientWidth, 520);
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const px = Math.round(css * dpr);
      if (px !== state.size) {
        state.size = px; canvas.width = px; canvas.height = px;
        canvas.style.width = `${css}px`; canvas.style.height = `${css}px`;
        state.img = g.createImageData(px, px); state.dirty = true;
      }
    }

    function draw() {
      if (!earth || !state.img) return;
      const N = state.size, R = N / 2 * 0.92 * state.zoom, cx = N / 2, cy = N / 2;
      const data = state.img.data;
      const lat0 = state.lat * RAD, lon0 = state.lon * RAD, sL = Math.sin(lat0), cL = Math.cos(lat0);
      const sun = subsolar(), sLat = sun.lat * RAD, sLon = sun.lon * RAD;
      const sx = Math.cos(sLat) * Math.cos(sLon), sy = Math.cos(sLat) * Math.sin(sLon), sz = Math.sin(sLat);
      const { w, h, px } = earth, lut = state.lut, night = state.night, grid = state.grid;
      for (let j = 0; j < N; j++) {
        const y = (cy - j) / R;
        for (let i = 0; i < N; i++) {
          const o = (j * N + i) * 4;
          const x = (i - cx) / R, rr = x * x + y * y;
          if (rr > 1) { data[o + 3] = 0; continue; }
          const z = Math.sqrt(1 - rr);
          // inverse orthographic projection
          const lat = Math.asin(z * sL + y * cL);
          const lon = lon0 + Math.atan2(x, z * cL - y * sL);
          let u = (lon / (2 * Math.PI) + 0.5) % 1; if (u < 0) u += 1;
          const v = 0.5 - lat / Math.PI;
          const k = px[Math.min(h - 1, (v * h) | 0) * w + Math.min(w - 1, (u * w) | 0)] * 3;
          let r = lut[k], gg = lut[k + 1], b = lut[k + 2];
          // light: day side full, a soft twilight band, the night side dim with a blue cast
          let shade = 0.55 + 0.45 * z;
          if (night) {
            const cl = Math.cos(lat), d = cl * Math.cos(lon) * sx + cl * Math.sin(lon) * sy + Math.sin(lat) * sz;
            const day = Math.max(0, Math.min(1, (d + 0.08) / 0.16));
            shade *= 0.28 + 0.72 * day;
            b += (1 - day) * 14;
          }
          if (grid) {
            const la = lat / RAD, lo = lon / RAD;
            const near = a => { const m = ((a % 30) + 30) % 30; return Math.min(m, 30 - m); };
            if (near(la) < 0.35 || near(lo) < 0.35 * (1 / Math.max(0.2, Math.cos(lat)))) { r += 26; gg += 34; b += 40; }
          }
          // rim light
          const rim = Math.pow(1 - z, 3) * 120;
          data[o] = Math.min(255, r * shade + rim * 0.2);
          data[o + 1] = Math.min(255, gg * shade + rim * 0.6);
          data[o + 2] = Math.min(255, b * shade + rim);
          data[o + 3] = 255;
        }
      }
      g.clearRect(0, 0, N, N);
      g.putImageData(state.img, 0, 0);
      // atmosphere
      const grad = g.createRadialGradient(cx, cy, R * 0.96, cx, cy, R * 1.08);
      grad.addColorStop(0, `hsla(${state.hue} 100% 60% / 0.45)`);
      grad.addColorStop(1, `hsla(${state.hue} 100% 60% / 0)`);
      g.fillStyle = grad;
      g.beginPath(); g.arc(cx, cy, R * 1.08, 0, 2 * Math.PI); g.arc(cx, cy, R * 0.96, 0, 2 * Math.PI, true); g.fill();
      // pins on the near side
      const t = performance.now() / 1000;
      for (const p of state.pins) {
        const la = p.lat * RAD, dl = p.lon * RAD - lon0;
        const z = sL * Math.sin(la) + cL * Math.cos(la) * Math.cos(dl);
        if (z < 0.05) continue;
        const X = cx + R * Math.cos(la) * Math.sin(dl), Y = cy - R * (cL * Math.sin(la) - sL * Math.cos(la) * Math.cos(dl));
        const s = N / 320;
        if (p.alert) {
          for (let n = 0; n < 2; n++) {
            const ph = (t * 0.8 + n / 2) % 1;
            g.strokeStyle = `hsla(350 100% 60% / ${0.9 * (1 - ph)})`; g.lineWidth = 2 * s;
            g.beginPath(); g.arc(X, Y, (6 + 26 * ph) * s, 0, 2 * Math.PI); g.stroke();
          }
        }
        g.fillStyle = p.color || `hsl(${state.hue} 100% 65%)`;
        g.shadowColor = g.fillStyle; g.shadowBlur = 10 * s;
        g.beginPath(); g.arc(X, Y, 4.5 * s, 0, 2 * Math.PI); g.fill();
        g.shadowBlur = 0;
        g.font = `${600} ${11 * s}px system-ui, sans-serif`;
        g.fillStyle = 'rgba(230,245,255,.92)';
        g.fillText(p.label, X + 8 * s, Y - 6 * s);
      }
      state.dirty = false;
    }

    function frame(now) {
      state.raf = requestAnimationFrame(frame);
      const dt = Math.min(0.05, (now - (state.last || now)) / 1000);
      state.last = now;
      let moved = false;
      if (state.fly) {
        const f = state.fly, k = Math.min(1, (now - f.t0) / 900), e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
        state.lat = f.lat0 + (f.lat1 - f.lat0) * e;
        state.lon = f.lon0 + (f.lon1 - f.lon0) * e;
        if (k >= 1) state.fly = null;
        moved = true;
      } else if (!state.dragging) {
        if (Math.abs(state.vLon) > 0.01 || Math.abs(state.vLat) > 0.01) {
          state.lon += state.vLon * dt; state.lat = Math.max(-80, Math.min(80, state.lat + state.vLat * dt));
          state.vLon *= Math.pow(0.12, dt); state.vLat *= Math.pow(0.12, dt);
          moved = true;
        } else if (state.spin) { state.lon += 4 * dt; moved = true; }
      }
      // redraw while moving, while a storm ring pulses, and at least every 30 s for the moving terminator
      const pulsing = state.pins.some(p => p.alert);
      if (moved || state.dirty || pulsing || now - (state.drawn || 0) > 30000) { draw(); state.drawn = now; }
    }

    // drag to spin, double-tap to fly home
    let lastX = 0, lastY = 0, lastT = 0, tapT = 0;
    canvas.addEventListener('pointerdown', e => {
      state.dragging = true; state.fly = null; lastX = e.clientX; lastY = e.clientY; lastT = performance.now();
      state.vLon = 0; state.vLat = 0; canvas.setPointerCapture(e.pointerId);
      if (lastT - tapT < 300 && opts.home) flyTo(opts.home.lat, opts.home.lon);
      tapT = lastT;
    });
    canvas.addEventListener('pointermove', e => {
      if (!state.dragging) return;
      const now = performance.now(), dt = Math.max(1, now - lastT) / 1000;
      const k = 180 / (canvas.clientWidth * 0.92 * state.zoom);
      const dLon = -(e.clientX - lastX) * k, dLat = (e.clientY - lastY) * k;
      state.lon += dLon; state.lat = Math.max(-80, Math.min(80, state.lat + dLat));
      state.vLon = dLon / dt; state.vLat = dLat / dt;
      lastX = e.clientX; lastY = e.clientY; lastT = now;
      state.dirty = true;
    });
    const up = () => { state.dragging = false; };
    canvas.addEventListener('pointerup', up);
    canvas.addEventListener('pointercancel', up);

    function flyTo(lat, lon) {
      let d = lon - state.lon; d = ((d + 540) % 360) - 180;
      state.fly = { t0: performance.now(), lat0: state.lat, lon0: state.lon, lat1: Math.max(-80, Math.min(80, lat)), lon1: state.lon + d };
      state.vLon = 0; state.vLat = 0; state.spin = false;
    }

    const onResize = () => resize();
    window.addEventListener('resize', onResize);
    resize();
    const ready = loadEarth().then(() => { state.dirty = true; });
    state.raf = requestAnimationFrame(frame);

    return {
      ready,
      set(o) {
        if (o.style && o.style !== state.style) { state.style = o.style; state.lut = palette(state.style, state.hue); }
        if (o.hue !== undefined && o.hue !== state.hue) { state.hue = o.hue; state.lut = palette(state.style, state.hue); }
        for (const k of ['night', 'grid', 'spin']) if (o[k] !== undefined) state[k] = !!o[k];
        if (o.zoom) state.zoom = Math.max(0.6, Math.min(1.6, o.zoom));
        if (o.home) opts.home = o.home;
        state.dirty = true;
      },
      pins(list) { state.pins = Array.isArray(list) ? list.slice(0, 8) : []; state.dirty = true; },
      flyTo,
      stop() { cancelAnimationFrame(state.raf); window.removeEventListener('resize', onResize); },
      resume() { cancelAnimationFrame(state.raf); state.last = 0; resize(); state.dirty = true; state.raf = requestAnimationFrame(frame); },
      pause() { cancelAnimationFrame(state.raf); },
    };
  }

  window.JarvisGlobe = { mount, subsolar };
})();
