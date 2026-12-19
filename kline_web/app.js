(() => {
  "use strict";

  const BG = "#10141c";
  const PANEL = "#171d28";
  const FG = "#e8edf4";
  const MUTED = "#8b97a8";
  const GRID = "#2a3545";
  const UP = "#26a69a";
  const DOWN = "#ef5350";
  const POC = "#ffd54f";
  const VA = "#80cbc4";
  const CROSS = "#cfd8dc";
  const FUTURE_PAD = 8;
  const MIN_BARS = 8;
  const INITIAL_VISIBLE = 180;
  const HISTORY_EDGE = 2.5;
  const HEAT_FRAC_KEY = "firstmap_heat_frac";
  const HEAT_FRAC_DEFAULT = 0.18;
  const HEAT_FRAC_MIN = 0.10;
  const HEAT_FRAC_MAX = 0.42;
  const ANOMALY_KEY = "firstmap_anomaly_strict";
  const ANOMALY_DEFAULT = 0.42;
  const ANOMALY_WINDOW = 20;
  const ANOMALY_MIN_SAMPLE = 5;
  const ANOMALY_WINDOW_KEY = "firstmap_anomaly_window";
  const ANOMALY_MIN_KEY = "firstmap_anomaly_min";
  const ANOMALY_WINDOW_MIN = 5;
  const ANOMALY_WINDOW_MAX = 120;
  const ANOMALY_SAMPLE_MIN = 1;
  const ANOMALY_SAMPLE_MAX = 40;
  const SPLIT_HEAT_KEY = "firstmap_split_heat";
  const VOL_FRAC_KEY = "firstmap_vol_frac";
  const VOL_FRAC_DEFAULT = 0.22;
  const VOL_FRAC_MIN = 0.12;
  const VOL_FRAC_MAX = 0.5;
  const SHOW_HEAT_KEY = "firstmap_show_heat";
  const SHOW_VWAP_KEY = "firstmap_show_vwap";
  const SHOW_ANOMALY_KEY = "firstmap_show_anomaly";
  const CHART_H_KEY = "firstmap_chart_h";
  const HEAT_W_KEY = "firstmap_heat_w";
  const VWAP_H_KEY = "firstmap_vwap_h";
  const SPLIT_HIT = 6;
  const HEAT_COLORS = [
    [16, 20, 28],
    [26, 35, 126],
    [2, 119, 189],
    [0, 172, 193],
    [124, 179, 66],
    [253, 216, 53],
    [251, 140, 0],
    [229, 57, 53],
    [255, 255, 255],
  ];

  const $ = (id) => document.getElementById(id);
  function tr(key, vars) {
    return window.FM ? window.FM.tf(key, vars) : key;
  }

  function loadHeatFrac() {
    const raw = localStorage.getItem(HEAT_FRAC_KEY);
    const value = raw != null ? parseFloat(raw) : HEAT_FRAC_DEFAULT;
    if (!Number.isFinite(value)) return HEAT_FRAC_DEFAULT;
    return Math.min(HEAT_FRAC_MAX, Math.max(HEAT_FRAC_MIN, value));
  }

  function saveHeatFrac(value) {
    localStorage.setItem(HEAT_FRAC_KEY, String(value));
  }

  function loadAnomalyStrict() {
    const raw = localStorage.getItem(ANOMALY_KEY);
    const value = raw != null ? parseFloat(raw) : ANOMALY_DEFAULT;
    if (!Number.isFinite(value)) return ANOMALY_DEFAULT;
    return Math.min(1, Math.max(0, value));
  }

  function saveAnomalyStrict(value) {
    localStorage.setItem(ANOMALY_KEY, String(value));
  }

  function loadAnomalyInt(key, fallback, min, max) {
    const raw = localStorage.getItem(key);
    const value = raw != null ? parseInt(raw, 10) : fallback;
    if (!Number.isFinite(value)) return fallback;
    return Math.min(max, Math.max(min, value));
  }

  function loadSplitHeat() {
    return localStorage.getItem(SPLIT_HEAT_KEY) === "1";
  }

  function saveSplitHeat(value) {
    localStorage.setItem(SPLIT_HEAT_KEY, value ? "1" : "0");
  }

  function loadVolFrac() {
    const raw = localStorage.getItem(VOL_FRAC_KEY);
    const value = raw != null ? parseFloat(raw) : VOL_FRAC_DEFAULT;
    if (!Number.isFinite(value)) return VOL_FRAC_DEFAULT;
    return Math.min(VOL_FRAC_MAX, Math.max(VOL_FRAC_MIN, value));
  }

  function saveVolFrac(value) {
    localStorage.setItem(VOL_FRAC_KEY, String(value));
  }

  function loadFlag(key, fallback) {
    const raw = localStorage.getItem(key);
    if (raw == null) return fallback;
    return raw === "1";
  }

  function saveFlag(key, value) {
    localStorage.setItem(key, value ? "1" : "0");
  }

  function loadPx(key, min, max) {
    const raw = localStorage.getItem(key);
    const value = raw != null ? parseInt(raw, 10) : NaN;
    if (!Number.isFinite(value)) return 0;
    return Math.min(max, Math.max(min, value));
  }

  function clamp01(value) {
    return Math.min(1, Math.max(0, value));
  }

  function computeAnomalyParts(bars, windowSize = ANOMALY_WINDOW, minSample = ANOMALY_MIN_SAMPLE) {
    const n = bars.length;
    const score = new Float64Array(n);
    const lookback = Math.min(ANOMALY_WINDOW_MAX, Math.max(ANOMALY_WINDOW_MIN, Math.round(windowSize) || ANOMALY_WINDOW));
    const need = Math.min(lookback, ANOMALY_SAMPLE_MAX, Math.max(ANOMALY_SAMPLE_MIN, Math.round(minSample) || ANOMALY_MIN_SAMPLE));
    if (!n) return { score };
    const range = new Float64Array(n);
    const vol = new Float64Array(n);
    for (let i = 0; i < n; i += 1) {
      const bar = bars[i];
      range[i] = Math.max(bar.h - bar.l, 0);
      vol[i] = Math.max(bar.v, 0);
    }
    for (let i = 0; i < n; i += 1) {
      const end = i;
      const start = Math.max(0, end - lookback);
      const count = end - start;
      if (count < need) continue;
      let sumRange = 0;
      let sumVol = 0;
      for (let k = start; k < end; k += 1) {
        sumRange += range[k];
        sumVol += vol[k];
      }
      if (!(sumRange > 0) || !(sumVol > 0)) continue;
      const rangeRatio = range[i] / (sumRange / count);
      const volRatio = vol[i] / (sumVol / count);
      if (rangeRatio < 1 || volRatio < 1) continue;
      score[i] = rangeRatio * volRatio;
    }
    return { score };
  }

  function anomalyThreshold(t) {
    return 2 * Math.pow(4, clamp01(t));
  }

  function intervalMs(interval) {
    const match = /^(\d+)([smhdwM])$/.exec(String(interval || ""));
    if (!match) return 0;
    const qty = Number(match[1]);
    const unit = { s: 1000, m: 60000, h: 3600000, d: 86400000, w: 604800000, M: 2592000000 };
    return qty * (unit[match[2]] || 0);
  }

  const DRILL_LADDER = [
    ["1m", "1分"],
    ["3m", "3分"],
    ["5m", "5分"],
    ["15m", "15分"],
    ["30m", "30分"],
    ["1h", "1时"],
    ["2h", "2时"],
    ["4h", "4时"],
    ["6h", "6时"],
    ["12h", "12时"],
    ["1d", "日"],
  ];

  const DRILL_OF = {
    "5m": "1m",
    "15m": "1m",
    "1h": "5m",
    "4h": "15m",
    "1d": "1h",
    "1w": "4h",
  };

  function drillChoices(parent) {
    const code = DRILL_OF[parent];
    if (!code) return [];
    const label = (DRILL_LADDER.find((item) => item[0] === code) || [code, code])[1];
    const count = Math.max(2, Math.round(intervalMs(parent) / intervalMs(code)));
    return [{ code, label, count }];
  }

  function defaultDrillCode(choices) {
    const fit = choices.find((item) => item.count <= 72);
    return (fit || choices[choices.length - 1] || { code: "1m" }).code;
  }

  function drillIdleNote(count, label) {
    if (!count) return `这一段没有返回${label}K线。`;
    return `共 ${count} 根 ${label}K线。滚轮把整段往左收拢，右边留空。移上去可看单根开高低收。`;
  }

  function paintMinute(canvas, rows, hoverIndex, view, hoverPrice) {
    if (!canvas) return null;
    const cssW = Math.max(canvas.clientWidth, 1);
    const cssH = Math.max(canvas.clientHeight, 1);
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    const bufW = Math.max(1, Math.floor(cssW * dpr));
    const bufH = Math.max(1, Math.floor(cssH * dpr));
    if (canvas.width !== bufW || canvas.height !== bufH) {
      canvas.width = bufW;
      canvas.height = bufH;
    }
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);
    if (!rows || !rows.length) return null;
    const padL = 8;
    const padR = 74;
    const padT = 8;
    const volH = Math.max(28, Math.round(cssH * 0.22));
    const price = { x: padL, y: padT, w: Math.max(10, cssW - padL - padR), h: Math.max(24, cssH - volH - padT - 10) };
    const volY = price.y + price.h + 6;
    const vol = { x: padL, y: volY, w: price.w, h: Math.max(16, cssH - volY - 4) };
    let lo = Infinity;
    let hi = -Infinity;
    let vmax = 1;
    for (let i = 0; i < rows.length; i += 1) {
      lo = Math.min(lo, rows[i].l);
      hi = Math.max(hi, rows[i].h);
      vmax = Math.max(vmax, rows[i].v || 0);
    }
    const span = Math.max(hi - lo, 1e-9);
    const y0 = lo - span * 0.08;
    const y1 = hi + span * 0.08;
    const yTo = (value) => price.y + ((y1 - value) / (y1 - y0)) * price.h;
    let x0 = view && Number.isFinite(view.x0) ? view.x0 : 0;
    let x1 = view && Number.isFinite(view.x1) ? view.x1 : rows.length;
    if (!(x1 > x0)) {
      x0 = 0;
      x1 = rows.length;
    }
    const slot = price.w / (x1 - x0);
    const bodyW = Math.max(1, Math.min(slot * 0.68, 42));
    ctx.strokeStyle = GRID;
    ctx.lineWidth = 1;
    ctx.font = "11px Segoe UI, Microsoft YaHei UI, sans-serif";
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    const guides = [hi, (hi + lo) / 2, lo];
    for (let i = 0; i < guides.length; i += 1) {
      const y = Math.max(price.y + 7, Math.min(price.y + price.h - 7, yTo(guides[i])));
      ctx.beginPath();
      ctx.moveTo(price.x, y);
      ctx.lineTo(price.x + price.w, y);
      ctx.stroke();
      ctx.fillStyle = MUTED;
      ctx.fillText(formatPrice(guides[i], span), price.x + price.w + 6, y);
    }
    ctx.strokeStyle = GRID;
    ctx.beginPath();
    ctx.moveTo(vol.x, vol.y);
    ctx.lineTo(vol.x + vol.w, vol.y);
    ctx.stroke();
    ctx.save();
    ctx.beginPath();
    ctx.rect(price.x, price.y, price.w, price.h);
    ctx.rect(vol.x, vol.y, vol.w, vol.h);
    ctx.clip();
    const i0 = Math.max(0, Math.floor(x0) - 1);
    const i1 = Math.min(rows.length - 1, Math.ceil(x1));
    for (let i = i0; i <= i1; i += 1) {
      const row = rows[i];
      const x = price.x + ((i + 0.5 - x0) / (x1 - x0)) * price.w;
      const rising = row.c >= row.o;
      const color = rising ? UP : DOWN;
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.lineWidth = 1.15;
      ctx.beginPath();
      ctx.moveTo(x, yTo(row.h));
      ctx.lineTo(x, yTo(row.l));
      ctx.stroke();
      const top = yTo(Math.max(row.o, row.c));
      const bottom = yTo(Math.min(row.o, row.c));
      ctx.fillRect(x - bodyW / 2, top, bodyW, Math.max(1, bottom - top));
      const barH = ((row.v || 0) / vmax) * (vol.h - 2);
      ctx.globalAlpha = 0.88;
      ctx.fillRect(x - bodyW / 2, vol.y + vol.h - barH, bodyW, barH);
      ctx.globalAlpha = 1;
    }
    ctx.restore();
    if (hoverIndex >= 0 && hoverIndex < rows.length) {
      const hx = price.x + ((hoverIndex + 0.5 - x0) / (x1 - x0)) * price.w;
      ctx.strokeStyle = "rgba(207, 216, 220, 0.7)";
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(hx, price.y);
      ctx.lineTo(hx, vol.y + vol.h);
      ctx.stroke();
      if (hoverPrice != null && Number.isFinite(hoverPrice)) {
        const hy = yTo(hoverPrice);
        if (hy >= price.y && hy <= price.y + price.h) {
          ctx.beginPath();
          ctx.moveTo(price.x, hy);
          ctx.lineTo(price.x + price.w, hy);
          ctx.stroke();
          ctx.setLineDash([]);
          const label = formatPrice(hoverPrice, span);
          ctx.font = "11px Segoe UI, Microsoft YaHei UI, sans-serif";
          ctx.textAlign = "left";
          ctx.textBaseline = "middle";
          const tw = Math.min(66, ctx.measureText(label).width + 8);
          ctx.fillStyle = "#2a3548";
          ctx.fillRect(price.x + price.w + 2, hy - 8, tw, 16);
          ctx.fillStyle = FG;
          ctx.fillText(label, price.x + price.w + 6, hy);
        }
      }
      ctx.setLineDash([]);
    }
    return { x: price.x, w: price.w, x0, x1, span, n: rows.length, pane: price, y0, y1 };
  }

  function anomalyOutlineStyle(score, t, thresh) {
    if (!(score > 0) || !(thresh > 0)) return null;
    const selected = score + 1e-9 >= thresh;
    if (selected) {
      const excess = clamp01((score - thresh) / thresh);
      const alpha = 0.55 + 0.4 * (0.35 * excess + 0.65 * t);
      return {
        alpha,
        glow: 1.6 + 6.5 * t,
        width: 1.4 + 1.85 * t,
        bright: 0.22 + 0.78 * t,
      };
    }
    const dist = (thresh - score) / thresh;
    const alpha = 0.22 * Math.pow(1 - t, 1.2) * Math.max(0, 1 - dist * 2);
    if (alpha < 0.045) return null;
    return { alpha, glow: 2, width: 1.05, bright: 0.08 };
  }

  function formatPrice(value, span) {
    const number = Number(value);
    const width = span == null ? Math.abs(number) : Math.abs(span);
    if (width >= 1000) return number.toLocaleString("en-US", { maximumFractionDigits: 2, minimumFractionDigits: 2 });
    if (width >= 10) return number.toLocaleString("en-US", { maximumFractionDigits: 3 });
    if (width >= 1) return number.toLocaleString("en-US", { maximumFractionDigits: 4 });
    if (width >= 0.01) return String(number.toFixed(6)).replace(/0+$/, "").replace(/\.$/, "");
    const text = String(number.toFixed(10)).replace(/0+$/, "").replace(/\.$/, "");
    return text || "0";
  }

  function formatVolume(value) {
    const n = Math.abs(value);
    const sign = value < 0 ? "-" : "";
    if (n >= 1e9) return `${sign}${(n / 1e9).toFixed(2)}B`;
    if (n >= 1e6) return `${sign}${(n / 1e6).toFixed(2)}M`;
    if (n >= 1e4) return `${sign}${(n / 1e3).toFixed(2)}K`;
    if (n >= 100) return `${sign}${n.toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
    return `${sign}${n.toPrecision(4)}`;
  }

  function formatTime(ms, interval) {
    const dt = new Date(ms);
    const opts = { timeZone: "Asia/Shanghai", hour12: false };
    const unit = interval.slice(-1);
    if (unit === "d" || unit === "w" || unit === "M") {
      return dt.toLocaleString("sv-SE", { ...opts, year: "numeric", month: "2-digit", day: "2-digit" }).slice(0, 10);
    }
    const s = dt.toLocaleString("sv-SE", {
      ...opts,
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
    return s.replace("T", " ").slice(5, 16);
  }

  function formatClock(ms, interval) {
    const dt = new Date(ms);
    const unit = interval.slice(-1);
    const opts = { timeZone: "Asia/Shanghai", hour12: false };
    if (unit === "d" || unit === "w" || unit === "M") {
      return dt.toLocaleString("sv-SE", { ...opts, year: "numeric", month: "2-digit", day: "2-digit" }).slice(0, 10);
    }
    return dt.toLocaleString("sv-SE", {
      ...opts,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    }).replace("T", " ").slice(0, 16);
  }

  function niceStep(span, targetBins = 120) {
    if (span <= 0 || targetBins <= 0) return 1e-9;
    const raw = span / targetBins;
    const exp = Math.floor(Math.log10(raw));
    const frac = raw / 10 ** exp;
    let nice = 10;
    if (frac <= 1) nice = 1;
    else if (frac <= 2) nice = 2;
    else if (frac <= 5) nice = 5;
    return nice * 10 ** exp;
  }

  function effectiveTick(tickSize, span) {
    const tick = Number(tickSize);
    if (span <= 0) return tick > 0 && Number.isFinite(tick) ? tick : 1e-9;
    if (!Number.isFinite(tick) || tick <= 0 || tick > span / 8) {
      return Math.max(niceStep(span, 120), 1e-12);
    }
    return tick;
  }

  function alignStep(step, tick) {
    if (tick <= 0) return Math.max(step, 1e-9);
    return Math.max(1, Math.round(step / tick)) * tick;
  }

  function buildBinEdges(low, high, tickSize, targetBins = 120, maxBins = 360) {
    if (high < low) [low, high] = [high, low];
    let tick = Math.max(Number(tickSize) || 1e-9, 1e-9);
    if (high <= low) high = low + tick;
    const span = high - low;
    tick = effectiveTick(tick, span);
    let step = alignStep(niceStep(span, targetBins), tick);
    let start = Math.floor(low / step) * step;
    let end = Math.ceil(high / step) * step;
    if (end <= start) end = start + step;
    let count = Math.max(1, Math.round((end - start) / step));
    if (count > maxBins) {
      step = alignStep((end - start) / maxBins, tick);
      start = Math.floor(low / step) * step;
      end = Math.ceil(high / step) * step;
      count = Math.max(1, Math.round((end - start) / step));
    }
    const edges = new Float64Array(count + 1);
    for (let i = 0; i <= count; i += 1) edges[i] = start + i * step;
    return edges;
  }

  function addVolume(volumes, edges, low, high, volume) {
    if (volume <= 0 || volumes.length === 0) return;
    if (high < low) [low, high] = [high, low];
    const last = volumes.length - 1;
    const search = (arr, x, right) => {
      let lo = 0;
      let hi = arr.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (right ? arr[mid] <= x : arr[mid] < x) lo = mid + 1;
        else hi = mid;
      }
      return lo;
    };
    if (high <= low) {
      let idx = search(edges, low, true) - 1;
      idx = Math.min(Math.max(idx, 0), last);
      volumes[idx] += volume;
      return;
    }
    const span = high - low;
    let loIdx = search(edges, low, true) - 1;
    let hiIdx = search(edges, high, false) - 1;
    loIdx = Math.min(Math.max(loIdx, 0), last);
    hiIdx = Math.min(Math.max(hiIdx, 0), last);
    if (hiIdx < loIdx) hiIdx = loIdx;
    for (let i = loIdx; i <= hiIdx; i += 1) {
      const overlap = Math.min(high, edges[i + 1]) - Math.max(low, edges[i]);
      if (overlap > 0) volumes[i] += volume * (overlap / span);
    }
  }

  function valueArea(volumes, edges) {
    if (!volumes.length || edges.length < 2) return { poc: 0, val: 0, vah: 0 };
    let total = 0;
    let pocIdx = 0;
    for (let i = 0; i < volumes.length; i += 1) {
      total += volumes[i];
      if (volumes[i] > volumes[pocIdx]) pocIdx = i;
    }
    const poc = 0.5 * (edges[pocIdx] + edges[pocIdx + 1]);
    if (total <= 0) return { poc, val: edges[0], vah: edges[edges.length - 1] };
    let lo = pocIdx;
    let hi = pocIdx;
    let included = volumes[pocIdx];
    const target = total * 0.7;
    const last = volumes.length - 1;
    while (included < target && (lo > 0 || hi < last)) {
      const up = hi < last ? volumes[hi + 1] : -1;
      const down = lo > 0 ? volumes[lo - 1] : -1;
      if (up >= down) {
        hi += 1;
        included += volumes[hi];
      } else {
        lo -= 1;
        included += volumes[lo];
      }
    }
    return { poc, val: edges[lo], vah: edges[hi + 1] };
  }

  function bisectLeft(arr, x) {
    let lo = 0;
    let hi = arr.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (arr[mid] < x) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  function lerpColor(t) {
    const x = Math.min(Math.max(t, 0), 1) * (HEAT_COLORS.length - 1);
    const i = Math.min(Math.floor(x), HEAT_COLORS.length - 2);
    const f = x - i;
    const a = HEAT_COLORS[i];
    const b = HEAT_COLORS[i + 1];
    return [
      a[0] + (b[0] - a[0]) * f,
      a[1] + (b[1] - a[1]) * f,
      a[2] + (b[2] - a[2]) * f,
    ];
  }

  function priceLimits(bars, i0, i1) {
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = i0; i <= i1; i += 1) {
      lo = Math.min(lo, bars[i].l);
      hi = Math.max(hi, bars[i].h);
    }
    if (!Number.isFinite(lo) || !Number.isFinite(hi)) return { y0: 0, y1: 1 };
    let span = hi - lo;
    const typical = Math.max(Math.abs(lo), Math.abs(hi), 1e-12);
    if (span <= 0) span = Math.max(typical * 0.002, 1e-12);
    const pad = Math.max(span * 0.04, typical * 1e-6);
    return { y0: lo - pad, y1: hi + pad };
  }

  const VWAP_PRESETS = [1, 5, 20, 60, 120, 250, 400, 600, 800, 999];
  const VWAP_COLORS = ["#f5d76e", "#64b5f6", "#ef9a9a", "#ce93d8", "#80cbc4", "#ffcc80", "#a5d6a7", "#90caf9", "#ffab91", "#e6ee9c"];
  const DIY_WEIGHT_MAX = 999;
  const DIY_WEIGHT_POWER = 8;

  function diyWeightPct(value) {
    const n = Math.round(Number(value) || 0);
    if (!Number.isFinite(n)) return 0;
    return Math.max(0, Math.min(DIY_WEIGHT_MAX, n));
  }

  function diyWeightUnit(unit, pct) {
    const x = diyWeightPct(pct);
    const u = Math.max(0, Math.min(1, unit));
    if (x <= 0) return 1;
    if (x <= 100) return (1 - x / 100) + (x / 100) * u;
    const t = (x - 100) / (DIY_WEIGHT_MAX - 100);
    return Math.pow(u, 1 + t * (DIY_WEIGHT_POWER - 1));
  }

  function rollingDiyMa(bars, period, volPct, timePct) {
    const n = bars.length;
    const out = new Float64Array(n);
    if (!n) return out;
    const span = Math.max(1, Math.round(Number(period)) || 0);
    const volW = diyWeightPct(volPct);
    const timeW = diyWeightPct(timePct);
    const price = new Float64Array(n);
    const vol = new Float64Array(n);
    for (let i = 0; i < n; i += 1) {
      const bar = bars[i];
      price[i] = (bar.h + bar.l + bar.c) / 3;
      vol[i] = bar.v > 0 ? bar.v : 0;
    }
    if (timeW === 0 && volW === 100) {
      const pv = new Float64Array(n + 1);
      const vv = new Float64Array(n + 1);
      for (let i = 0; i < n; i += 1) {
        pv[i + 1] = pv[i] + price[i] * vol[i];
        vv[i + 1] = vv[i] + vol[i];
      }
      for (let i = 0; i < n; i += 1) {
        const lo = Math.max(0, i + 1 - span);
        const weight = vv[i + 1] - vv[lo];
        out[i] = weight > 0 ? (pv[i + 1] - pv[lo]) / weight : price[i];
      }
      return out;
    }
    if (timeW === 0 && volW === 0) {
      const ps = new Float64Array(n + 1);
      for (let i = 0; i < n; i += 1) ps[i + 1] = ps[i] + price[i];
      for (let i = 0; i < n; i += 1) {
        const lo = Math.max(0, i + 1 - span);
        out[i] = (ps[i + 1] - ps[lo]) / (i + 1 - lo);
      }
      return out;
    }
    for (let i = 0; i < n; i += 1) {
      const lo = Math.max(0, i + 1 - span);
      const len = i + 1 - lo;
      let vmax = 0;
      for (let j = lo; j <= i; j += 1) if (vol[j] > vmax) vmax = vol[j];
      const steps = len <= 1 ? 1 : len - 1;
      let acc = 0;
      let wsum = 0;
      for (let j = lo; j <= i; j += 1) {
        const vNorm = vmax > 0 ? vol[j] / vmax : 1;
        const recency = len <= 1 ? 1 : (j - lo) / steps;
        const weight = diyWeightUnit(vNorm, volW) * diyWeightUnit(recency, timeW);
        acc += price[j] * weight;
        wsum += weight;
      }
      out[i] = wsum > 0 ? acc / wsum : price[i];
    }
    return out;
  }

  function mergeBars(current, incoming) {
    if (!incoming.length) return current;
    if (!current.length) return incoming.slice();
    const tail = current[current.length - 1];
    const bar = incoming[0];
    if (incoming.length === 1 && bar.t === tail.t) {
      if (bar.ct === tail.ct && bar.o === tail.o && bar.h === tail.h && bar.l === tail.l &&
          bar.c === tail.c && bar.v === tail.v) return current;
      return [...current.slice(0, -1), bar];
    }
    const map = new Map();
    for (const bar of current) map.set(bar.t, bar);
    for (const bar of incoming) map.set(bar.t, bar);
    return [...map.values()].sort((a, b) => a.t - b.t);
  }

  class KlineChart {
    constructor(canvas, heatCanvas) {
      this.canvas = canvas;
      this.ctx = canvas.getContext("2d", { alpha: false, desynchronized: true });
      this.heatCanvas = heatCanvas || null;
      this.heatCtx = heatCanvas ? heatCanvas.getContext("2d", { alpha: false, desynchronized: true }) : null;
      this.bars = [];
      this.fine = { t: [], o: [], l: [], h: [], c: [], v: [] };
      this.tick = 0.1;
      this.interval = "15m";
      this.profileInterval = "1m";
      this.symbol = "BTCUSDT";
      this.view = { x0: -0.6, x1: 40, y0: 0, y1: 1, autoY: true };
      this.hover = { x: null, y: null, idx: null };
      this.drag = null;
      this.heat = null;
      this.heatFrac = loadHeatFrac();
      this.volFrac = loadVolFrac();
      this.anomalyStrict = loadAnomalyStrict();
      this.anomalyWindow = loadAnomalyInt(ANOMALY_WINDOW_KEY, ANOMALY_WINDOW, ANOMALY_WINDOW_MIN, ANOMALY_WINDOW_MAX);
      this.anomalyMin = Math.min(this.anomalyWindow, loadAnomalyInt(ANOMALY_MIN_KEY, ANOMALY_MIN_SAMPLE, ANOMALY_SAMPLE_MIN, ANOMALY_SAMPLE_MAX));
      this.splitHeat = loadSplitHeat();
      this.showHeat = loadFlag(SHOW_HEAT_KEY, true);
      this.showVwap = loadFlag(SHOW_VWAP_KEY, true);
      this.showAnomaly = loadFlag(SHOW_ANOMALY_KEY, true);
      this.member = true;
      this.viewerEmail = "";
      this.viewerAdmin = false;
      this.onMemberLock = null;
      this.priceLines = [];
      this.drawMode = false;
      this.onAddLine = null;
      this.onLinesChanged = null;
      this.anomalyParts = null;
      this._heatCanvas = document.createElement("canvas");
      this._splitCanvas = document.createElement("canvas");
      this._splitLayer = document.createElement("canvas");
      this._splitCache = null;
      this.raf = 0;
      this.dpr = 1;
      this.layout = null;
      this.onHud = null;
      this.onViewChange = null;
      this.onNeedHistory = null;
      this.onLayout = null;
      this.fineFocusT = null;
      this._minuteRows = null;
      this._minuteGeom = null;
      this._minuteHover = -1;
      this._minutePrice = null;
      this._drillSync = null;
      this._minuteNote = "";
      this._minuteSeq = 0;
      this._minuteCache = new Map();
      this._drillInterval = null;
      this._drillCount = 8;
      this._drillX0 = 0;
      this._drillX1 = 1;
      this._drillDrag = null;
      this._press = null;
      this._noMoreHistory = false;
      this._askingHistory = false;
      this.vwaps = [];
      this._vwapCache = new Map();
      this._vwapToken = "";
      canvas.addEventListener("wheel", (e) => this.onWheel(e), { passive: false });
      canvas.addEventListener("pointerdown", (e) => this.onDown(e));
      canvas.addEventListener("pointermove", (e) => this.onMove(e));
      canvas.addEventListener("pointerup", (e) => this.onUp(e));
      canvas.addEventListener("pointerleave", () => this.onLeave());
      canvas.addEventListener("dblclick", () => this.resetView());
      if (heatCanvas) {
        heatCanvas.addEventListener("wheel", (e) => this.onHeatWheel(e), { passive: false });
        heatCanvas.addEventListener("pointerdown", (e) => this.onHeatDown(e));
        heatCanvas.addEventListener("pointermove", (e) => this.onHeatMove(e));
        heatCanvas.addEventListener("pointerup", (e) => this.onHeatUp(e));
        heatCanvas.addEventListener("pointerleave", () => this.onHeatLeave());
      }
      window.addEventListener("keydown", (e) => this.onKey(e));
      window.addEventListener("resize", () => {
        this.requestDraw();
        this.drawFinePanel();
      });
      const watch = new ResizeObserver(() => this.requestDraw());
      watch.observe(canvas);
      if (heatCanvas) watch.observe(heatCanvas);
    }

    applyAccess(payload) {
      const member = payload.member !== false;
      const was = this.member;
      this.member = member;
      if (payload.email) this.viewerEmail = payload.email;
      this.viewerAdmin = Boolean(payload.admin);
      if (!member) {
        if (this.showAnomaly) {
          this.showAnomaly = false;
          if (this.fineFocusT != null) this.closeFine();
        }
      } else if (was === false) {
        this.showAnomaly = loadFlag(SHOW_ANOMALY_KEY, true);
      }
    }

    vwapLines() {
      return this.vwaps;
    }

    recomputeAnomaly() {
      this.anomalyParts = computeAnomalyParts(this.bars, this.anomalyWindow, this.anomalyMin);
      this._splitCache = null;
    }

    setData(payload, options = {}) {
      const key = `${payload.symbol}|${payload.interval}`;
      const replace = Boolean(options.replace) || key !== this._viewKey;
      this._viewKey = key;
      this.symbol = payload.symbol;
      this.interval = payload.interval;
      if ("member" in payload) this.applyAccess(payload);
      const incoming = payload.bars || [];
      const incomingFine = payload.fine || { t: [], o: [], l: [], h: [], c: [], v: [] };
      if (replace) {
        this.profileInterval = payload.profile_interval || payload.interval;
        this.tick = payload.tick_size || 0;
        this.bars = incoming;
        this.fine = this.profileInterval === this.interval ? { t: [], o: [], l: [], h: [], c: [], v: [] } : incomingFine;
        this.anomalyParts = computeAnomalyParts(this.bars, this.anomalyWindow, this.anomalyMin);
        this._splitCache = null;
        this._minuteCache = new Map();
        this._minuteSeq += 1;
        this._drillInterval = null;
        this.fineFocusT = null;
        this._minuteRows = null;
        this.drawFinePanel();
        this._noMoreHistory = false;
        this._lastN = this.bars.length;
        if (!this.bars.length) {
          this.emitView();
          this.requestDraw();
          return;
        }
        this.defaultView();
        return;
      }
      this.tick = payload.tick_size ?? this.tick;
      if (!incoming.length) return;
      const merged = mergeBars(this.bars, incoming);
      if (merged === this.bars) return;
      const prevN = this.bars.length;
      const follow = this.view.x1 >= prevN - 1.2;
      const anchorIndex = Math.min(Math.max(Math.floor(this.view.x0), 0), prevN - 1);
      const anchor = this.bars[anchorIndex];
      this.bars = merged;
      this.anomalyParts = computeAnomalyParts(this.bars, this.anomalyWindow, this.anomalyMin);
      this._splitCache = null;
      const n = this.bars.length;
      this._lastN = n;
      if (follow) {
        const span = this.view.x1 - this.view.x0;
        this.view.x1 = n - 0.4 + FUTURE_PAD;
        this.view.x0 = this.view.x1 - span;
      } else if (anchor && n !== prevN) {
        const shift = this.bars.findIndex((bar) => bar.t === anchor.t) - anchorIndex;
        this.view.x0 += shift;
        this.view.x1 += shift;
      }
      this.clampX();
      if (this.view.autoY) this.fitY();
      this.emitView();
      this.drawFinePanel();
      this.requestDraw();
    }

    setProfile(interval, fine) {
      this.profileInterval = interval;
      this.fine = fine;
      this._splitCache = null;
      this.emitView();
      this.requestDraw();
    }

    followLatest() {
      if (!this.bars.length) return;
      const span = this.view.x1 - this.view.x0;
      this.view.x1 = this.bars.length - 0.4 + FUTURE_PAD;
      this.view.x0 = this.view.x1 - span;
      this.view.autoY = true;
      this.clampX();
      this.fitY();
      this.emitView();
      this.requestDraw();
    }

    prependHistory(payload) {
      const incoming = payload.bars || [];
      if (!incoming.length || !this.bars.length) {
        this._noMoreHistory = true;
        return 0;
      }
      const firstT = this.bars[0].t;
      const older = incoming.filter((bar) => bar.t < firstT);
      if (!older.length) {
        this._noMoreHistory = Boolean(payload.exhausted) || incoming.length < 2;
        return 0;
      }
      const prevN = this.bars.length;
      const showingAll = this.view.x0 <= HISTORY_EDGE && this.view.x1 >= prevN - 1.2;
      this.bars = older.concat(this.bars);
      this.anomalyParts = computeAnomalyParts(this.bars, this.anomalyWindow, this.anomalyMin);
      this._splitCache = null;
      if (showingAll) {
        this.view.x1 += older.length;
      } else {
        this.view.x0 += older.length;
        this.view.x1 += older.length;
      }
      this._lastN = this.bars.length;
      if (payload.exhausted) this._noMoreHistory = true;
      this.clampX();
      if (this.view.autoY) this.fitY();
      this.emitView();
      this.requestDraw();
      return older.length;
    }

    defaultView() {
      const n = this.bars.length;
      if (!n) return;
      const shown = Math.min(INITIAL_VISIBLE, n);
      this.view.x1 = n - 0.4 + FUTURE_PAD;
      this.view.x0 = this.view.x1 - shown - 0.2;
      this.view.autoY = true;
      this.clampX();
      this.fitY();
      this.emitView();
      this.requestDraw();
    }

    visibleCount() {
      const { i0, i1 } = this.visibleRange();
      return i1 < i0 ? 0 : i1 - i0 + 1;
    }

    emitView() {
      if (!this.onViewChange) return;
      this.onViewChange({
        visible: this.visibleCount(),
        loaded: this.bars.length,
        interval: this.interval,
        symbol: this.symbol,
        profileInterval: this.profileInterval,
        fine: this.fine.t.length,
      });
    }

    maybeAskHistory() {
      if (this._noMoreHistory || this._askingHistory || !this.bars.length) return;
      if (this.view.x0 > HISTORY_EDGE) return;
      if (this.onNeedHistory) this.onNeedHistory();
    }

    fullX() {
      const n = Math.max(this.bars.length, 1);
      return { x0: -0.6, x1: n - 0.4 + FUTURE_PAD };
    }

    futureRoom() {
      const span = Math.max(this.view.x1 - this.view.x0, MIN_BARS);
      return Math.max(FUTURE_PAD, span * 0.85);
    }

    clampX() {
      const n = Math.max(this.bars.length, 1);
      const dataLeft = -0.6;
      const dataRight = n - 0.4 + FUTURE_PAD;
      const dataSpan = Math.max(dataRight - dataLeft, MIN_BARS);
      const panRight = n - 0.4 + this.futureRoom();
      let span = Math.max(this.view.x1 - this.view.x0, 1e-9);
      span = Math.min(Math.max(span, Math.min(MIN_BARS, dataSpan)), dataSpan);
      let x0 = this.view.x0;
      let x1 = this.view.x1;
      if (Math.abs(x1 - x0 - span) > 1e-6) {
        const c = (x0 + x1) / 2;
        x0 = c - span / 2;
        x1 = x0 + span;
      }
      if (x0 < dataLeft) {
        x0 = dataLeft;
        x1 = x0 + span;
      }
      if (x1 > panRight) {
        x1 = panRight;
        x0 = x1 - span;
      }
      this.view.x0 = x0;
      this.view.x1 = x1;
    }

    visibleRange() {
      const n = this.bars.length;
      if (!n) return { i0: 0, i1: -1 };
      const i0 = Math.max(0, Math.floor(this.view.x0 + 0.5));
      const i1 = Math.min(n - 1, Math.ceil(this.view.x1 - 0.5));
      return i1 < i0 ? { i0: i1, i1: i0 } : { i0, i1 };
    }

    fitY() {
      const { i0, i1 } = this.visibleRange();
      if (i1 < i0) return;
      const lim = priceLimits(this.bars, i0, i1);
      let lo = lim.y0;
      let hi = lim.y1;
      if (this.showVwap) for (const line of this.vwapLines()) {
        if (!line.visible) continue;
        const series = this.vwapSeries(line);
        for (let i = i0; i <= i1; i += 1) {
          const y = series[i];
          if (y < lo) lo = y;
          if (y > hi) hi = y;
        }
      }
      this.view.y0 = lo;
      this.view.y1 = hi;
    }

    vwapSeries(line) {
      const bars = this.bars;
      const token = bars.length
        ? `${bars.length}|${bars[0].t}|${bars[bars.length - 1].t}|${bars[bars.length - 1].c}`
        : "0";
      if (this._vwapToken !== token) {
        this._vwapToken = token;
        this._vwapCache = new Map();
      }
      const period = line.period;
      const vol = line.vol == null ? 100 : line.vol;
      const time = line.time == null ? 0 : line.time;
      const key = `${period}|${vol}|${time}`;
      const cached = this._vwapCache.get(key);
      if (cached) return cached;
      const series = rollingDiyMa(bars, period, vol, time);
      this._vwapCache.set(key, series);
      return series;
    }

    drawVwap(ctx, box, i0, i1) {
      if (!this.showVwap || i1 < i0) return;
      ctx.save();
      ctx.beginPath();
      ctx.rect(box.x, box.y, box.w, box.h);
      ctx.clip();
      ctx.lineWidth = 1.6;
      ctx.lineJoin = "round";
      ctx.lineCap = "round";
      for (const line of this.vwapLines()) {
        if (!line.visible) continue;
        const series = this.vwapSeries(line);
        ctx.beginPath();
        let started = false;
        for (let i = i0; i <= i1; i += 1) {
          const yv = series[i];
          if (!Number.isFinite(yv)) continue;
          const x = this.xToPx(i, box);
          const y = this.yToPx(yv, box);
          if (!started) {
            ctx.moveTo(x, y);
            started = true;
          } else ctx.lineTo(x, y);
        }
        if (!started) continue;
        ctx.strokeStyle = line.color;
        ctx.stroke();
      }
      ctx.restore();
    }

    resetView() {
      this.defaultView();
    }

    layoutNow() {
      const cssW = Math.max(this.canvas.clientWidth, 200);
      const cssH = Math.max(this.canvas.clientHeight, 160);
      this.dpr = Math.min(window.devicePixelRatio || 1, 2.5);
      const needW = Math.floor(cssW * this.dpr);
      const needH = Math.floor(cssH * this.dpr);
      if (this.canvas.width !== needW || this.canvas.height !== needH) {
        this.canvas.width = needW;
        this.canvas.height = needH;
      }
      this.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      const padL = 64;
      const padR = 78;
      const padT = 10;
      const padB = 22;
      const plotH = Math.max(120, cssH - padT - padB);
      let volH = plotH * this.volFrac;
      volH = Math.max(52, Math.min(plotH - 90, volH));
      const priceH = plotH - volH;
      const priceW = Math.max(80, cssW - padL - padR);
      return {
        cssW,
        cssH,
        padL,
        padR,
        padT,
        padB,
        plotH,
        price: { x: padL, y: padT, w: priceW, h: priceH },
        vol: { x: padL, y: padT + priceH, w: priceW, h: volH },
        scale: { x: padL + priceW, y: padT, w: padR, h: priceH },
        volSplit: { x: padL, y: padT + priceH - SPLIT_HIT / 2, w: priceW, h: SPLIT_HIT },
      };
    }

    layoutHeat() {
      const canvas = this.heatCanvas;
      if (!canvas || !this.showHeat || canvas.clientWidth < 8) return null;
      const cssW = Math.max(canvas.clientWidth, 80);
      const cssH = Math.max(canvas.clientHeight, 160);
      const dpr = this.dpr || Math.min(window.devicePixelRatio || 1, 2.5);
      const needW = Math.floor(cssW * dpr);
      const needH = Math.floor(cssH * dpr);
      if (canvas.width !== needW || canvas.height !== needH) {
        canvas.width = needW;
        canvas.height = needH;
      }
      this.heatCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const padX = 10;
      const padT = 10;
      const padB = 22;
      const plotH = Math.max(120, cssH - padT - padB);
      let volH = plotH * this.volFrac;
      volH = Math.max(52, Math.min(plotH - 90, volH));
      const priceH = plotH - volH;
      const plotW = Math.max(40, cssW - padX * 2);
      const price = { x: padX, y: padT, w: plotW, h: priceH };
      return {
        cssW,
        cssH,
        padT,
        padB,
        plotH,
        price,
        heat: price,
        info: { x: padX, y: padT + priceH, w: plotW, h: volH },
      };
    }

    setVolFracFromSplit(py, layout) {
      const bottom = layout.padT + layout.plotH;
      const volH = bottom - py;
      const next = Math.min(VOL_FRAC_MAX, Math.max(VOL_FRAC_MIN, volH / layout.plotH));
      if (Math.abs(next - this.volFrac) < 1e-4) return;
      this.volFrac = next;
      saveVolFrac(next);
    }

    setHeatFracFromSplit(px, layout) {
      const contentW = layout.contentW;
      const heatW = layout.cssW - layout.padR - px;
      const next = Math.min(HEAT_FRAC_MAX, Math.max(HEAT_FRAC_MIN, heatW / contentW));
      if (Math.abs(next - this.heatFrac) < 1e-4) return;
      this.heatFrac = next;
      saveHeatFrac(next);
      this._splitCache = null;
    }

    setAnomalyStrict(value) {
      const next = clamp01(Number(value));
      if (Math.abs(next - this.anomalyStrict) < 1e-4) return;
      this.anomalyStrict = next;
      saveAnomalyStrict(next);
      this._splitCache = null;
      this.requestDraw();
    }

    setAnomalyWindow(value) {
      const parsed = Math.round(Number(value));
      const windowSize = Number.isFinite(parsed)
        ? Math.min(ANOMALY_WINDOW_MAX, Math.max(ANOMALY_WINDOW_MIN, parsed))
        : this.anomalyWindow;
      const sample = Math.min(windowSize, this.anomalyMin);
      if (windowSize === this.anomalyWindow && sample === this.anomalyMin) return;
      this.anomalyWindow = windowSize;
      this.anomalyMin = sample;
      localStorage.setItem(ANOMALY_WINDOW_KEY, String(windowSize));
      localStorage.setItem(ANOMALY_MIN_KEY, String(sample));
      this.recomputeAnomaly();
      this.requestDraw();
    }

    setAnomalyMin(value) {
      const parsed = Math.round(Number(value));
      const sample = Number.isFinite(parsed)
        ? Math.min(this.anomalyWindow, ANOMALY_SAMPLE_MAX, Math.max(ANOMALY_SAMPLE_MIN, parsed))
        : this.anomalyMin;
      if (sample === this.anomalyMin) return;
      this.anomalyMin = sample;
      localStorage.setItem(ANOMALY_MIN_KEY, String(sample));
      this.recomputeAnomaly();
      this.requestDraw();
    }

    setSplitHeat(on) {
      const next = Boolean(on);
      if (next === this.splitHeat) return;
      this.splitHeat = next;
      saveSplitHeat(next);
      this._splitCache = null;
      this.requestDraw();
    }

    setShowHeat(on) {
      const next = Boolean(on);
      if (next === this.showHeat) return;
      this.showHeat = next;
      saveFlag(SHOW_HEAT_KEY, next);
      this.heat = null;
      this.requestDraw();
    }

    setShowVwap(on) {
      const next = Boolean(on);
      if (next === this.showVwap) return;
      this.showVwap = next;
      saveFlag(SHOW_VWAP_KEY, next);
      if (this.view.autoY) this.fitY();
      this.requestDraw();
    }

    lineNear(layout, p) {
      if (!this.priceLines || !this.priceLines.length || !this.hit(layout.price, p)) return null;
      let best = null;
      let bestD = 6;
      for (const line of this.priceLines) {
        const y = this.yToPx(line.price, layout.price);
        const d = Math.abs(p.y - y);
        if (d <= bestD) {
          best = line;
          bestD = d;
        }
      }
      return best;
    }

    drawPriceLines(ctx, layout) {
      const lines = this.priceLines || [];
      if (!lines.length) return;
      const box = layout.price;
      const span = this.view.y1 - this.view.y0;
      ctx.save();
      ctx.beginPath();
      ctx.rect(box.x, box.y, box.w + layout.scale.w, box.h);
      ctx.clip();
      ctx.font = "11px Microsoft YaHei UI, sans-serif";
      ctx.textBaseline = "middle";
      for (const line of lines) {
        const y = this.yToPx(line.price, box);
        if (y < box.y - 8 || y > box.y + box.h + 8) continue;
        ctx.strokeStyle = line.alert ? "#ffb74d" : "#90a4ae";
        ctx.setLineDash(line.alert ? [6, 4] : [2, 3]);
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(box.x, y);
        ctx.lineTo(box.x + box.w, y);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = line.alert ? "#ffb74d" : "#90a4ae";
        ctx.textAlign = "left";
        ctx.fillText(line.note || formatPrice(line.price, span), box.x + 6, y - 8);
      }
      ctx.restore();
    }

    drawLastTag(ctx, layout) {
      if (!this.bars.length) return;
      const bar = this.bars[this.bars.length - 1];
      const prev = this.bars.length > 1 ? this.bars[this.bars.length - 2].c : bar.o;
      const box = layout.price;
      const y = this.yToPx(bar.c, box);
      if (y < box.y || y > box.y + box.h) return;
      const scale = layout.scale;
      ctx.save();
      ctx.fillStyle = bar.c >= prev ? UP : DOWN;
      ctx.beginPath();
      ctx.moveTo(scale.x, y);
      ctx.lineTo(scale.x + 8, y - 7);
      ctx.lineTo(scale.x + scale.w, y - 7);
      ctx.lineTo(scale.x + scale.w, y + 7);
      ctx.lineTo(scale.x + 8, y + 7);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = "#10141c";
      ctx.font = "11px Microsoft YaHei UI, sans-serif";
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      ctx.fillText(formatPrice(bar.c, this.view.y1 - this.view.y0), scale.x + 10, y);
      ctx.restore();
    }

    setShowAnomaly(on) {
      const next = Boolean(on);
      if (next && !this.member) {
        if (this.onMemberLock) this.onMemberLock("anomaly");
        return;
      }
      if (next === this.showAnomaly) return;
      this.showAnomaly = next;
      saveFlag(SHOW_ANOMALY_KEY, next);
      if (!next && this.fineFocusT != null) this.closeFine();
      this.requestDraw();
    }

    ensureAnomalyState() {
      const n = this.bars.length;
      if (!this.anomalyParts || !this.anomalyParts.score || this.anomalyParts.score.length !== n) {
        this.anomalyParts = computeAnomalyParts(this.bars, this.anomalyWindow, this.anomalyMin);
      }
      this._anomalyThresh = anomalyThreshold(this.anomalyStrict);
    }

    selectedAnomalyIndices() {
      this.ensureAnomalyState();
      const n = this.bars.length;
      const out = [];
      if (!n) return out;
      const scores = this.anomalyParts.score;
      const thresh = this._anomalyThresh;
      for (let i = 0; i < n; i += 1) {
        if (scores[i] + 1e-9 >= thresh) out.push(i);
      }
      return out;
    }

    isGoldenBar(idx) {
      if (!this.showAnomaly || !this.bars[idx]) return false;
      this.ensureAnomalyState();
      const score = this.anomalyParts.score[idx];
      return score + 1e-9 >= this._anomalyThresh;
    }

    setDrillX(x0, span, n) {
      const count = Math.max(1, n || 1);
      const width = Math.max(1e-6, Math.min(span, count));
      let left = x0;
      let right = x0 + width;
      if (left < 0) {
        right -= left;
        left = 0;
      }
      if (right > count) {
        left -= right - count;
        right = count;
      }
      if (left < 0) left = 0;
      this._drillX0 = left;
      this._drillX1 = Math.max(left + 1e-6, right);
    }

    resetDrillX(n) {
      const count = Math.max(1, n || 1);
      this._drillX0 = 0;
      this._drillX1 = count;
    }

    repaintDrill() {
      const rows = this._minuteRows || [];
      this._minuteGeom = paintMinute($("fine-chart"), rows, this._minuteHover, {
        x0: this._drillX0,
        x1: this._drillX1,
      }, this._minutePrice);
    }

    minutePriceAt(py) {
      const geom = this._minuteGeom;
      if (!geom || !geom.pane || !(geom.pane.h > 0)) return null;
      const pane = geom.pane;
      if (py < pane.y || py > pane.y + pane.h) return null;
      const t = (py - pane.y) / pane.h;
      return geom.y1 - t * (geom.y1 - geom.y0);
    }

    syncDrillCross() {
      const rows = this._minuteRows;
      const idx = this._minuteHover;
      const row = rows && idx >= 0 ? rows[idx] : null;
      const parent = this.fineFocusT == null ? -1 : this.bars.findIndex((item) => item.t === this.fineFocusT);
      if (!row || parent < 0) {
        if (this._drillSync) {
          this._drillSync = null;
          this.requestDraw();
        }
        return;
      }
      this._drillSync = {
        parent,
        frac: (idx + 0.5) / rows.length,
        price: this._minutePrice,
        row,
      };
      this.requestDraw();
    }

    minuteIndexAt(px) {
      const geom = this._minuteGeom;
      const rows = this._minuteRows;
      if (!geom || !rows || !rows.length || px < geom.x || px > geom.x + geom.w) return -1;
      const span = this._drillX1 - this._drillX0;
      const idx = Math.floor(this._drillX0 + ((px - geom.x) / geom.w) * span);
      if (idx < 0 || idx >= rows.length) return -1;
      return idx;
    }

    renderDrillSwitches(choices, active) {
      const box = $("fine-intervals");
      if (!box) return;
      box.replaceChildren();
      for (const item of choices) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.textContent = item.label;
        if (item.code === active) btn.className = "on";
        btn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          this.setDrillInterval(item.code);
        });
        box.appendChild(btn);
      }
    }

    closeFine() {
      this._minuteSeq += 1;
      this.fineFocusT = null;
      this._minuteRows = null;
      this._minuteGeom = null;
      this._minuteHover = -1;
      this._minutePrice = null;
      this._drillSync = null;
      this._drillDrag = null;
      this.drawFinePanel();
      this.requestDraw();
    }

    drawFinePanel() {
      const panel = $("fine-panel");
      if (!panel) return;
      const bar = this.fineFocusT == null ? null : this.bars.find((item) => item.t === this.fineFocusT);
      if (!bar) {
        this.fineFocusT = null;
        this._minuteRows = null;
        panel.classList.remove("on");
        return;
      }
      panel.classList.add("on");
      panel.style.width = "";
      const hover = this._minuteHover;
      const focusT = bar.t;
      requestAnimationFrame(() => {
        if (this.fineFocusT !== focusT) return;
        this._minuteHover = hover;
        this.repaintDrill();
      });
    }

    setDrillInterval(code) {
      const bar = this.fineFocusT == null ? null : this.bars.find((item) => item.t === this.fineFocusT);
      if (!bar || code === this._drillInterval) return;
      this.openDrill(bar, code);
    }

    openDrill(bar, intervalCode) {
      const choices = drillChoices(this.interval);
      if (!choices.length) {
        this.closeFine();
        return;
      }
      let code = intervalCode || this._drillInterval;
      if (!choices.some((item) => item.code === code)) code = defaultDrillCode(choices);
      const choice = choices.find((item) => item.code === code) || choices[0];
      const seq = ++this._minuteSeq;
      this.fineFocusT = bar.t;
      this._drillInterval = choice.code;
      this._drillCount = choice.count;
      this._minuteHover = -1;
      this._drillDrag = null;
      this.resetDrillX(choice.count);
      this.renderDrillSwitches(choices, choice.code);
      const title = $("fine-title");
      const note = $("fine-note");
      const up = bar.c >= bar.o;
      const head = `${formatClock(bar.t, this.interval)}  ${up ? "大阳" : "大阴"}`;
      const apply = (rows, noteText) => {
        if (this._minuteSeq !== seq || this.fineFocusT !== bar.t || this._drillInterval !== choice.code) return;
        this._minuteRows = rows;
        this._drillCount = rows.length || choice.count;
        this.resetDrillX(rows.length || choice.count);
        this._minuteNote = noteText;
        if (title) title.textContent = `${head}  ·  ${choice.label} × ${rows.length} 根`;
        if (note) note.textContent = noteText;
        this.drawFinePanel();
      };
      const end = bar.ct || bar.t;
      const key = `${this.symbol}|${bar.t}|${end}|${choice.code}`;
      const cached = this._minuteCache.get(key);
      if (cached) {
        apply(cached, drillIdleNote(cached.length, choice.label));
        return;
      }
      this._minuteRows = [];
      this._minuteNote = `正在拉取这一根里的${choice.label}K线…`;
      if (title) title.textContent = `${head}  ·  ${choice.label}`;
      if (note) note.textContent = this._minuteNote;
      this.drawFinePanel();
      const symbol = this.symbol;
      const start = bar.t;
      requestJSON(`/api/minute?symbol=${encodeURIComponent(symbol)}&interval=${encodeURIComponent(choice.code)}&start=${start}&end=${end}`)
        .then((data) => {
          const rows = (data.bars || []).filter((row) => row.t >= start && row.t <= end);
          if (this._minuteCache.size > 24) {
            const oldest = this._minuteCache.keys().next().value;
            this._minuteCache.delete(oldest);
          }
          this._minuteCache.set(key, rows);
          apply(rows, drillIdleNote(rows.length, choice.label));
        })
        .catch((err) => {
          apply([], `${choice.label}K线拉取失败：${err.message}`);
        });
    }

    onMinuteWheel(e) {
      e.preventDefault();
      const rows = this._minuteRows;
      if (!rows || !rows.length) return;
      const span = Math.max(1e-6, this._drillX1 - this._drillX0);
      const factor = e.deltaY < 0 ? 0.82 : 1.22;
      const count = rows.length;
      const minSpan = Math.min(count, 3);
      const maxSpan = count * 8;
      const next = Math.max(minSpan, Math.min(maxSpan, span * factor));
      if (Math.abs(next - span) < 0.02) return;
      this._drillX0 = 0;
      this._drillX1 = next;
      const rect = e.currentTarget.getBoundingClientRect();
      const py = e.clientY - rect.top;
      this._minuteHover = this.minuteIndexAt(e.clientX - rect.left);
      this._minutePrice = this._minuteHover >= 0 ? this.minutePriceAt(py) : null;
      this.repaintDrill();
      this.syncDrillCross();
    }

    onMinuteDown(e) {
      if (e.button !== 0 || !this._minuteRows || !this._minuteRows.length) return;
      e.currentTarget.setPointerCapture(e.pointerId);
      this._drillDrag = { x: e.clientX, x0: this._drillX0, x1: this._drillX1 };
      e.currentTarget.style.cursor = "grabbing";
    }

    onMinuteUp(e) {
      if (!this._drillDrag) return;
      this._drillDrag = null;
      e.currentTarget.style.cursor = "crosshair";
    }

    onMinuteMove(e) {
      const rows = this._minuteRows;
      if (!rows || !rows.length) return;
      const rect = e.currentTarget.getBoundingClientRect();
      const px = e.clientX - rect.left;
      const py = e.clientY - rect.top;
      let moved = false;
      if (this._drillDrag && this._minuteGeom && this._minuteGeom.w > 0) {
        const span = this._drillDrag.x1 - this._drillDrag.x0;
        if (span < rows.length - 0.01) {
          const shift = ((e.clientX - this._drillDrag.x) / this._minuteGeom.w) * span;
          const before = this._drillX0;
          this.setDrillX(this._drillDrag.x0 - shift, span, rows.length);
          moved = before !== this._drillX0;
        }
      }
      const idx = this.minuteIndexAt(px);
      const price = idx >= 0 ? this.minutePriceAt(py) : null;
      const priceMoved = price == null ? this._minutePrice != null : this._minutePrice == null || Math.abs(price - this._minutePrice) > 1e-8;
      if (idx === this._minuteHover && !moved && !priceMoved) return;
      this._minuteHover = idx;
      this._minutePrice = price;
      const note = $("fine-note");
      if (note) {
        if (idx < 0) note.textContent = this._minuteNote;
        else {
          const row = rows[idx];
          const span = this._minuteGeom ? this._minuteGeom.span : null;
          const side = row.c >= row.o ? "阳" : "阴";
          note.textContent = `${formatClock(row.t, this._drillInterval || "1m")}  ${side}  开 ${formatPrice(row.o, span)}  高 ${formatPrice(row.h, span)}  低 ${formatPrice(row.l, span)}  收 ${formatPrice(row.c, span)}  量 ${formatVolume(row.v || 0)}`;
        }
      }
      this.repaintDrill();
      this.syncDrillCross();
    }

    onMinuteLeave() {
      if (this._drillDrag) return;
      const had = this._minuteHover >= 0 || this._drillSync;
      this._minuteHover = -1;
      this._minutePrice = null;
      this._drillSync = null;
      const note = $("fine-note");
      if (note && this._minuteNote) note.textContent = this._minuteNote;
      if (this._minuteRows) this.repaintDrill();
      if (had) {
        if (this.onHud) this.onHud("", "");
        this.requestDraw();
      }
    }

    onCandleClick(p) {
      const layout = this.layoutNow();
      if (!this.hit(layout.price, p)) return;
      const idx = Math.round(this.pxToX(p.x, layout.price));
      if (!this.isGoldenBar(idx) || !drillChoices(this.interval).length) return;
      const bar = this.bars[idx];
      const yH = this.yToPx(bar.h, layout.price);
      const yL = this.yToPx(bar.l, layout.price);
      const top = Math.min(yH, yL) - 12;
      const bot = Math.max(yH, yL) + 12;
      if (p.y < top || p.y > bot) return;
      if (this.fineFocusT === bar.t) this.closeFine();
      else this.openDrill(bar);
    }

    xToPx(x, box) {
      return box.x + ((x - this.view.x0) / (this.view.x1 - this.view.x0)) * box.w;
    }

    yToPx(y, box) {
      return box.y + ((this.view.y1 - y) / (this.view.y1 - this.view.y0)) * box.h;
    }

    pxToX(px, box) {
      return this.view.x0 + ((px - box.x) / box.w) * (this.view.x1 - this.view.x0);
    }

    pxToY(py, box) {
      return this.view.y1 - ((py - box.y) / box.h) * (this.view.y1 - this.view.y0);
    }

    eventPos(e) {
      const rect = this.canvas.getBoundingClientRect();
      return { x: e.clientX - rect.left, y: e.clientY - rect.top };
    }

    hit(box, p) {
      return p.x >= box.x && p.x <= box.x + box.w && p.y >= box.y && p.y <= box.y + box.h;
    }

    priceScaleHit(layout, p) {
      return this.hit(layout.scale, p);
    }

    onWheel(e) {
      e.preventDefault();
      this.canvas.focus();
      const layout = this.layoutNow();
      const p = this.eventPos(e);
      const step = e.deltaY === 0 ? 0 : -Math.sign(e.deltaY);
      if (!step) return;
      const factor = 0.88 ** step;
      const zoomY = e.shiftKey || this.priceScaleHit(layout, p);
      if (zoomY) {
        const center = this.hit(layout.price, p) || this.priceScaleHit(layout, p)
          ? this.pxToY(p.y, layout.price)
          : (this.view.y0 + this.view.y1) / 2;
        this.zoomY(factor, center);
      } else {
        const box = this.hit(layout.vol, p) ? layout.vol : layout.price;
        const center = this.hit(box, p) ? this.pxToX(p.x, box) : (this.view.x0 + this.view.x1) / 2;
        this.zoomX(factor, center);
      }
    }

    zoomX(factor, center) {
      const span = this.view.x1 - this.view.x0;
      const ratio = span <= 0 ? 0.5 : (center - this.view.x0) / span;
      const full = this.fullX();
      const fullSpan = full.x1 - full.x0;
      let next = Math.min(Math.max(span * factor, Math.min(MIN_BARS, fullSpan)), fullSpan);
      this.view.x0 = center - next * Math.min(Math.max(ratio, 0), 1);
      this.view.x1 = this.view.x0 + next;
      this.clampX();
      if (this.view.autoY) this.fitY();
      this.maybeAskHistory();
      this.requestDraw();
    }

    zoomY(factor, center) {
      const span = Math.max(this.view.y1 - this.view.y0, 1e-12);
      const ratio = (center - this.view.y0) / span;
      const next = Math.max(span * factor, 1e-12);
      this.view.y0 = center - next * Math.min(Math.max(ratio, 0), 1);
      this.view.y1 = this.view.y0 + next;
      this.view.autoY = false;
      this.requestDraw();
    }

    applyScaleDrag(p) {
      const drag = this.drag;
      const dy = p.y - drag.y;
      const dx = p.x - drag.x;
      if (Math.abs(dy) >= 2) {
        const span = Math.max((drag.y1 - drag.y0) * Math.exp(dy * 0.005), 1e-9);
        this.view.y0 = drag.anchorY - span * drag.yRatio;
        this.view.y1 = this.view.y0 + span;
        this.view.autoY = false;
      } else {
        this.view.y0 = drag.y0;
        this.view.y1 = drag.y1;
      }
      if (Math.abs(dx) >= 2) {
        const full = this.fullX();
        const fullSpan = Math.max(full.x1 - full.x0, MIN_BARS);
        const next = Math.min(Math.max((drag.x1 - drag.x0) * Math.exp(dx * 0.005), Math.min(MIN_BARS, fullSpan)), fullSpan);
        const center = (drag.x0 + drag.x1) / 2;
        this.view.x0 = center - next / 2;
        this.view.x1 = this.view.x0 + next;
        this.clampX();
        if (this.view.autoY) this.fitY();
      } else {
        this.view.x0 = drag.x0;
        this.view.x1 = drag.x1;
        this.clampX();
      }
    }

    onDown(e) {
      if (e.button !== 0) return;
      try { this.canvas.setPointerCapture(e.pointerId); } catch (_err) { /* pointer may already be released */ }
      const layout = this.layoutNow();
      const p = this.eventPos(e);
      this._press = { x: p.x, y: p.y };
      if (this.priceScaleHit(layout, p)) {
        const spanY = Math.max(this.view.y1 - this.view.y0, 1e-12);
        const anchorY = this.pxToY(p.y, layout.price);
        this.drag = {
          mode: "scale",
          x: p.x,
          y: p.y,
          x0: this.view.x0,
          x1: this.view.x1,
          y0: this.view.y0,
          y1: this.view.y1,
          anchorY,
          yRatio: (anchorY - this.view.y0) / spanY,
        };
        this.canvas.style.cursor = "move";
        return;
      }
      if (this.hit(layout.volSplit, p)) {
        this.drag = { mode: "vol", y: p.y };
        this.canvas.style.cursor = "row-resize";
        return;
      }
      if (this.drawMode && this.hit(layout.price, p)) {
        this.drawMode = false;
        this._press = null;
        if (this.onAddLine) this.onAddLine(this.pxToY(p.y, layout.price));
        return;
      }
      const near = this.lineNear(layout, p);
      if (near) {
        this.drag = { mode: "line", line: near };
        this.canvas.style.cursor = "ns-resize";
        return;
      }
      this.drag = {
        mode: "pan",
        axis: "x",
        x: p.x,
        y: p.y,
        x0: this.view.x0,
        x1: this.view.x1,
        y0: this.view.y0,
        y1: this.view.y1,
      };
      this.canvas.style.cursor = "grabbing";
    }

    onMove(e) {
      if (this._drillSync) this._drillSync = null;
      const layout = this.layoutNow();
      const p = this.eventPos(e);
      if (this.drag) {
        if (this.drag.mode === "scale") {
          this.applyScaleDrag(p);
          this.requestDraw();
          return;
        }
        if (this.drag.mode === "vol") {
          this.setVolFracFromSplit(p.y, layout);
          this.requestDraw();
          return;
        }
        if (this.drag.mode === "line") {
          const y = Math.max(layout.price.y, Math.min(layout.price.y + layout.price.h, p.y));
          this.drag.line.price = this.pxToY(y, layout.price);
          this.requestDraw();
          return;
        }
        if (this.drag.axis === "x") {
          const shift = ((this.drag.x - p.x) / layout.price.w) * (this.drag.x1 - this.drag.x0);
          this.view.x0 = this.drag.x0 + shift;
          this.view.x1 = this.drag.x1 + shift;
          this.clampX();
          if (this.view.autoY) this.fitY();
          this.maybeAskHistory();
        } else {
          const shift = ((p.y - this.drag.y) / layout.price.h) * (this.drag.y1 - this.drag.y0);
          this.view.y0 = this.drag.y0 + shift;
          this.view.y1 = this.drag.y1 + shift;
          this.view.autoY = false;
        }
        this.requestDraw();
        return;
      }
      const box = this.hit(layout.vol, p) ? layout.vol : layout.price;
      const x = this.pxToX(p.x, box);
      const idx = Math.round(x);
      this.hover.x = p.x;
      this.hover.y = p.y;
      this.hover.idx = idx >= 0 && idx < this.bars.length ? idx : null;
      this.hover.source = "chart";
      this.hover.price = this.hit(layout.price, p) || this.priceScaleHit(layout, p)
        ? this.pxToY(p.y, layout.price)
        : null;
      let onGolden = false;
      if (this.hover.idx != null && this.hit(layout.price, p) && this.isGoldenBar(this.hover.idx) && drillChoices(this.interval).length) {
        const bar = this.bars[this.hover.idx];
        const yH = this.yToPx(bar.h, layout.price);
        const yL = this.yToPx(bar.l, layout.price);
        const top = Math.min(yH, yL) - 12;
        const bot = Math.max(yH, yL) + 12;
        onGolden = p.y >= top && p.y <= bot;
      }
      if (this.priceScaleHit(layout, p)) this.canvas.style.cursor = "move";
      else if (this.hit(layout.volSplit, p)) this.canvas.style.cursor = "row-resize";
      else if (this.drawMode && this.hit(layout.price, p)) this.canvas.style.cursor = "copy";
      else if (this.lineNear(layout, p)) this.canvas.style.cursor = "ns-resize";
      else this.canvas.style.cursor = onGolden ? "pointer" : "crosshair";
      this.requestDraw();
    }

    onUp(e) {
      const press = this._press;
      const p = this.eventPos(e);
      const moved = press ? Math.hypot(p.x - press.x, p.y - press.y) : 99;
      if (this.drag && this.drag.mode === "line" && this.onLinesChanged) this.onLinesChanged(this.drag.line);
      const wasPan = this.drag && this.drag.mode === "pan";
      if (this.drag) {
        this.drag = null;
        this.canvas.style.cursor = "crosshair";
        this.requestDraw();
      }
      this._press = null;
      if (wasPan && moved <= 5) this.onCandleClick(p);
      try {
        this.canvas.releasePointerCapture(e.pointerId);
      } catch (_err) {
        /* ignore */
      }
    }

    onLeave() {
      if (this.drag) return;
      this.hover = { x: null, y: null, idx: null, price: null, source: "" };
      this.canvas.style.cursor = "crosshair";
      this.requestDraw();
    }

    heatPos(e) {
      const rect = this.heatCanvas.getBoundingClientRect();
      return { x: e.clientX - rect.left, y: e.clientY - rect.top };
    }

    onHeatWheel(e) {
      e.preventDefault();
      const layout = this.layoutHeat();
      if (!layout) return;
      const p = this.heatPos(e);
      const step = e.deltaY === 0 ? 0 : -Math.sign(e.deltaY);
      if (!step) return;
      const factor = 0.88 ** step;
      if (e.shiftKey) {
        const { i0, i1 } = this.visibleRange();
        const frac = (p.x - layout.price.x) / Math.max(layout.price.w, 1);
        this.zoomX(factor, i0 + frac * Math.max(i1 - i0, 1));
      } else {
        const center = this.hit(layout.price, p) ? this.pxToY(p.y, layout.price) : (this.view.y0 + this.view.y1) / 2;
        this.zoomY(factor, center);
      }
    }

    onHeatDown(e) {
      if (e.button !== 0) return;
      this.heatCanvas.setPointerCapture(e.pointerId);
      const p = this.heatPos(e);
      this._heatDrag = { x: p.x, x0: this.view.x0, x1: this.view.x1 };
      this.heatCanvas.style.cursor = "grabbing";
    }

    onHeatMove(e) {
      const layout = this.layoutHeat();
      if (!layout) return;
      const p = this.heatPos(e);
      if (this._heatDrag) {
        const shift = ((this._heatDrag.x - p.x) / Math.max(layout.price.w, 1)) * (this._heatDrag.x1 - this._heatDrag.x0);
        this.view.x0 = this._heatDrag.x0 + shift;
        this.view.x1 = this._heatDrag.x1 + shift;
        this.clampX();
        if (this.view.autoY) this.fitY();
        this.maybeAskHistory();
        this.requestDraw();
        return;
      }
      const { i0, i1 } = this.visibleRange();
      const frac = (p.x - layout.price.x) / Math.max(layout.price.w, 1);
      const idx = Math.round(i0 + Math.min(Math.max(frac, 0), 1) * Math.max(i1 - i0, 0));
      this.hover.source = "heat";
      this.hover.xFrac = Math.min(Math.max(frac, 0), 1);
      this.hover.idx = idx >= 0 && idx < this.bars.length ? idx : null;
      this.hover.price = this.hit(layout.price, p) ? this.pxToY(p.y, layout.price) : null;
      this.heatCanvas.style.cursor = "crosshair";
      this.requestDraw();
    }

    onHeatUp(e) {
      this._heatDrag = null;
      if (this.heatCanvas) this.heatCanvas.style.cursor = "crosshair";
      try {
        this.heatCanvas.releasePointerCapture(e.pointerId);
      } catch (_err) {
        /* ignore */
      }
      this.requestDraw();
    }

    onHeatLeave() {
      if (this._heatDrag) return;
      if (this.hover.source === "heat") {
        this.hover = { x: null, y: null, idx: null, price: null, source: "" };
        this.requestDraw();
      }
    }

    onKey(e) {
      if (e.target && ["INPUT", "SELECT", "TEXTAREA"].includes(e.target.tagName)) return;
      if (e.key === "Escape" && this.drawMode) {
        this.drawMode = false;
        window.dispatchEvent(new CustomEvent("sm:drawmode", { detail: { on: false } }));
        this.requestDraw();
        return;
      }
      if (e.key === "Escape" && this.fineFocusT != null) {
        this.closeFine();
        return;
      }
      if (e.key === "Home" || e.key === "Escape") this.resetView();
      else if (e.key === "ArrowLeft") this.nudge(-0.12);
      else if (e.key === "ArrowRight") this.nudge(0.12);
      else if (e.key === "ArrowUp" || e.key === "=" || e.key === "+") this.zoomX(0.8, (this.view.x0 + this.view.x1) / 2);
      else if (e.key === "ArrowDown" || e.key === "-") this.zoomX(1.25, (this.view.x0 + this.view.x1) / 2);
    }

    nudge(frac) {
      const span = this.view.x1 - this.view.x0;
      this.view.x0 += span * frac;
      this.view.x1 += span * frac;
      this.clampX();
      if (this.view.autoY) this.fitY();
      this.maybeAskHistory();
      this.requestDraw();
    }

    requestDraw() {
      if (this.raf) return;
      this.raf = requestAnimationFrame(() => {
        this.raf = 0;
        this.draw();
      });
    }

    buildHeat(i0, i1) {
      const bars = this.bars;
      if (i1 < i0) return null;
      const edges = buildBinEdges(this.view.y0, this.view.y1, this.tick);
      const nBins = edges.length - 1;
      const nCols = i1 - i0 + 1;
      const times = new Float64Array(nCols + 1);
      for (let i = 0; i < nCols; i += 1) times[i] = bars[i0 + i].t;
      times[nCols] = bars[i1].ct;
      if (times[nCols] <= times[nCols - 1]) times[nCols] = times[nCols - 1] + 1;
      const inc = new Float64Array(nBins * nCols);
      const sampled = new Float64Array(nCols);
      const tArr = this.fine.t;
      const start = bars[i0].t;
      const end = bars[i1].ct;
      const a = bisectLeft(tArr, start);
      const b = bisectLeft(tArr, end + 1);
      const searchCol = (t) => {
        let lo = 0;
        let hi = nCols;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (times[mid] <= t) lo = mid + 1;
          else hi = mid;
        }
        return Math.min(Math.max(lo - 1, 0), nCols - 1);
      };
      const colBuf = new Float64Array(nBins);
      for (let i = a; i < b; i += 1) {
        const col = searchCol(tArr[i]);
        colBuf.fill(0);
        sampled[col] += this.fine.v[i];
        addVolume(colBuf, edges, this.fine.l[i], this.fine.h[i], this.fine.v[i]);
        const base = col * nBins;
        for (let r = 0; r < nBins; r += 1) inc[base + r] += colBuf[r];
      }
      for (let col = 0; col < nCols; col += 1) {
        const bar = bars[i0 + col];
        const remaining = bar.v - sampled[col];
        if (!(remaining > 0)) continue;
        addVolume(inc.subarray(col * nBins, (col + 1) * nBins), edges, bar.l, bar.h, remaining);
      }
      const cum = new Float64Array(nBins * nCols);
      const last = new Float64Array(nBins);
      for (let c = 0; c < nCols; c += 1) {
        for (let r = 0; r < nBins; r += 1) {
          last[r] += inc[c * nBins + r];
          cum[c * nBins + r] = last[r];
        }
      }
      const va = valueArea(last, edges);
      return { edges, cum, nBins, nCols, ...va, total: last.reduce((s, x) => s + x, 0) };
    }

    drawHeat(ctx, box, heat) {
      if (!heat || !heat.nCols) return;
      const w = Math.max(1, Math.floor(box.w * this.dpr));
      const h = Math.max(1, Math.floor(box.h * this.dpr));
      const off = this._heatCanvas;
      if (off.width !== w || off.height !== h) {
        off.width = w;
        off.height = h;
      }
      const offCtx = off.getContext("2d");
      const img = offCtx.createImageData(w, h);
      const data = img.data;
      let vmax = 0;
      for (let i = 0; i < heat.cum.length; i += 1) if (heat.cum[i] > vmax) vmax = heat.cum[i];
      const vmin = vmax * 0.02;
      const y0 = this.view.y0;
      const y1 = this.view.y1;
      for (let py = 0; py < h; py += 1) {
        const y = y1 - ((py + 0.5) / h) * (y1 - y0);
        let bin = 0;
        while (bin < heat.nBins - 1 && heat.edges[bin + 1] < y) bin += 1;
        if (y < heat.edges[0] || y > heat.edges[heat.nBins]) continue;
        for (let px = 0; px < w; px += 1) {
          const col = Math.min(heat.nCols - 1, Math.floor((px / w) * heat.nCols));
          const vol = heat.cum[col * heat.nBins + bin];
          if (vol <= 0) continue;
          let t = (vol - vmin) / Math.max(vmax - vmin, 1e-12);
          t = Math.min(Math.max(t, 0), 1) ** 0.45;
          const [r, g, b] = lerpColor(t);
          const o = (py * w + px) * 4;
          data[o] = r;
          data[o + 1] = g;
          data[o + 2] = b;
          data[o + 3] = 255;
        }
      }
      offCtx.putImageData(img, 0, 0);
      ctx.drawImage(off, box.x, box.y, box.w, box.h);
    }

    barFineProfile(bar, edges) {
      const volumes = new Float64Array(edges.length - 1);
      const tArr = this.fine.t || [];
      const a = bisectLeft(tArr, bar.t);
      const b = bisectLeft(tArr, bar.ct + 1);
      let sampled = 0;
      for (let i = a; i < b; i += 1) {
        sampled += this.fine.v[i];
        addVolume(volumes, edges, this.fine.l[i], this.fine.h[i], this.fine.v[i]);
      }
      if (bar.v > sampled) addVolume(volumes, edges, bar.l, bar.h, bar.v - sampled);
      return volumes;
    }

    splitHeatKey(box, i0, i1) {
      const lastBar = this.bars.length ? this.bars[this.bars.length - 1].t : 0;
      const lastFine = this.fine.t && this.fine.t.length ? this.fine.t[this.fine.t.length - 1] : 0;
      return [
        i0,
        i1,
        this.view.x0.toFixed(4),
        this.view.x1.toFixed(4),
        this.view.y0.toFixed(8),
        this.view.y1.toFixed(8),
        Math.round(box.w),
        Math.round(box.h),
        this.dpr,
        this.bars.length,
        this.fine.t.length,
        lastBar,
        lastFine,
        this._viewKey || "",
      ].join("|");
    }

    buildSplitHeatLayer(box, i0, i1) {
      const dpr = this.dpr;
      const w = Math.max(1, Math.floor(box.w * dpr));
      const h = Math.max(1, Math.floor(box.h * dpr));
      const layer = this._splitLayer;
      if (layer.width !== w) layer.width = w;
      if (layer.height !== h) layer.height = h;
      const lctx = layer.getContext("2d");
      lctx.setTransform(1, 0, 0, 1, 0, 0);
      lctx.clearRect(0, 0, w, h);
      if (i1 < i0) return { canvas: layer, selectedCount: 0 };
      const edges = buildBinEdges(this.view.y0, this.view.y1, this.tick, 320, 640);
      const nBins = edges.length - 1;
      const count = i1 - i0 + 1;
      const profiles = new Array(count);
      const cumAt = new Array(count);
      const running = new Float64Array(nBins);
      let vmax = 0;
      for (let k = 0; k < count; k += 1) {
        const volumes = this.barFineProfile(this.bars[i0 + k], edges);
        profiles[k] = volumes;
        const snap = new Float64Array(nBins);
        for (let r = 0; r < nBins; r += 1) {
          running[r] += volumes[r];
          snap[r] = running[r];
          if (snap[r] > vmax) vmax = snap[r];
        }
        cumAt[k] = snap;
      }
      if (vmax <= 0) return { canvas: layer, selectedCount: 0 };
      const vmin = vmax * 0.02;
      const pxPerBar = box.w / (this.view.x1 - this.view.x0);
      const bodyW = Math.max(1, pxPerBar * 0.7);
      const y0 = this.view.y0;
      const y1v = this.view.y1;
      const ySpan = Math.max(y1v - y0, 1e-12);
      const yPx = (price) => ((y1v - price) / ySpan) * h;
      const cssX = (barIndex, side) => {
        const x = this.xToPx(barIndex, box) + side * (bodyW / 2);
        return Math.round((Math.min(box.x + box.w, Math.max(box.x, x)) - box.x) * dpr);
      };
      const binSpan = (low, high) => {
        let lo = 0;
        let hi = nBins - 1;
        while (lo < nBins && edges[lo + 1] <= low) lo += 1;
        while (hi >= 0 && edges[hi] >= high) hi -= 1;
        return hi < lo ? null : { lo, hi };
      };
      lctx.imageSmoothingEnabled = false;
      let drawn = 0;
      for (let k = 0; k < count; k += 1) {
        const idx = i0 + k;
        const volumes = profiles[k];
        const xStart = cssX(idx, 1) + 1;
        const endPx = new Int32Array(nBins);
        endPx.fill(w);
        let open = 0;
        for (let r = 0; r < nBins; r += 1) {
          if (volumes[r] <= 0) endPx[r] = xStart;
          else open += 1;
        }
        if (!open) continue;
        for (let j = idx + 1; j <= i1 && open > 0; j += 1) {
          const next = this.bars[j];
          const span = binSpan(next.l, next.h);
          if (!span) continue;
          const stop = Math.max(xStart, cssX(j, -1) - 1);
          for (let r = span.lo; r <= span.hi; r += 1) {
            if (endPx[r] !== w) continue;
            endPx[r] = stop;
            open -= 1;
          }
        }
        let used = false;
        for (let r = 0; r < nBins; r += 1) {
          const run = endPx[r] - xStart;
          if (volumes[r] <= 0 || run < 1) continue;
          let t = (cumAt[k][r] - vmin) / Math.max(vmax - vmin, 1e-12);
          t = Math.min(Math.max(t, 0), 1) ** 0.45;
          const [cr, cg, cb] = lerpColor(t);
          const top = Math.max(0, Math.floor(yPx(edges[r + 1])));
          const bottom = Math.min(h, Math.ceil(yPx(edges[r])) + 1);
          const band = Math.max(1, bottom - top);
          lctx.fillStyle = `rgba(${cr},${cg},${cb},${(0.28 + 0.62 * t).toFixed(3)})`;
          lctx.fillRect(xStart, top, run, band);
          used = true;
        }
        if (used) drawn += 1;
      }
      return { canvas: layer, selectedCount: drawn };
    }

    drawSplitHeat(ctx, box, i0, i1) {
      const key = this.splitHeatKey(box, i0, i1);
      if (!this._splitCache || this._splitCache.key !== key) {
        const built = this.buildSplitHeatLayer(box, i0, i1);
        this._splitCache = { key, canvas: built.canvas, selectedCount: built.selectedCount };
      }
      ctx.drawImage(this._splitCache.canvas, box.x, box.y, box.w, box.h);
    }

    draw() {
      const layout = this.layoutNow();
      this.layout = layout;
      const ctx = this.ctx;
      const { cssW, cssH } = layout;
      ctx.fillStyle = PANEL;
      ctx.fillRect(0, 0, cssW, cssH);

      if (!this.bars.length) {
        ctx.fillStyle = MUTED;
        ctx.font = "14px Microsoft YaHei UI, sans-serif";
        ctx.fillText(tr("chart.empty"), layout.price.x + 20, layout.price.y + 40);
        this.drawHeatPane();
        return;
      }

      if (this.view.autoY) this.fitY();
      const { i0, i1 } = this.visibleRange();
      const freezeHeat = this.drag && (this.drag.mode === "pan" || this.drag.mode === "vol");
      if (this.showHeat && !freezeHeat) this.heat = this.buildHeat(i0, i1);
      this.drawPane(ctx, layout.price, true);
      this.drawPane(ctx, layout.vol, false);
      if (this.splitHeat) this.drawSplitHeat(ctx, layout.price, i0, i1);
      this.drawCandles(ctx, layout.price, i0, i1);
      this.drawAnomalyOutlines(ctx, layout.price, i0, i1);
      this.drawVwap(ctx, layout.price, i0, i1);
      this.drawVolume(ctx, layout.vol, i0, i1);
      this.drawVolSplitter(ctx, layout);
      this.drawYAxis(ctx, layout);
      this.drawLastTag(ctx, layout);
      this.drawPriceLines(ctx, layout);
      this.drawVolumeScale(ctx, layout, i0, i1);
      this.drawXAxis(ctx, layout, i0, i1);
      this.drawCrosshair(ctx, layout);
      this.drawHeatPane();
      this.emitView();
    }

    drawHeatPane() {
      const layout = this.layoutHeat();
      if (!layout) return;
      const ctx = this.heatCtx;
      ctx.fillStyle = PANEL;
      ctx.fillRect(0, 0, layout.cssW, layout.cssH);
      if (!this.bars.length) return;
      this.drawHeat(ctx, layout.heat, this.heat);
      this.drawHeatGuides(ctx, layout);
      this.drawInfo(ctx, layout);
      if (this.hover.source === "heat" && this.hover.price != null) {
        const y = this.yToPx(this.hover.price, layout.price);
        ctx.save();
        ctx.strokeStyle = CROSS;
        ctx.globalAlpha = 0.75;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(layout.heat.x, y);
        ctx.lineTo(layout.heat.x + layout.heat.w, y);
        ctx.stroke();
        if (this.hover.xFrac != null) {
          const x = layout.heat.x + this.hover.xFrac * layout.heat.w;
          ctx.beginPath();
          ctx.moveTo(x, layout.heat.y);
          ctx.lineTo(x, layout.heat.y + layout.heat.h);
          ctx.stroke();
        }
        ctx.restore();
      }
    }

    drawPane(ctx, box, gridY) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(box.x, box.y, box.w, box.h);
      ctx.clip();
      ctx.fillStyle = PANEL;
      ctx.fillRect(box.x, box.y, box.w, box.h);
      ctx.strokeStyle = GRID;
      ctx.lineWidth = 1;
      ctx.globalAlpha = 0.55;
      const lines = gridY ? 8 : 0;
      for (let i = 1; i < lines; i += 1) {
        const y = box.y + (box.h * i) / lines;
        ctx.beginPath();
        ctx.moveTo(box.x, y);
        ctx.lineTo(box.x + box.w, y);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
      ctx.restore();
    }

    drawCandles(ctx, box, i0, i1) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(box.x, box.y, box.w, box.h);
      ctx.clip();
      const pxPerBar = box.w / (this.view.x1 - this.view.x0);
      const bodyW = Math.max(1, pxPerBar * 0.7);
      if (this.showHeat && this.heat && this.heat.total > 0) {
        const yVal = this.yToPx(this.heat.val, box);
        const yVah = this.yToPx(this.heat.vah, box);
        ctx.fillStyle = "rgba(128,203,196,0.08)";
        ctx.fillRect(box.x, Math.min(yVal, yVah), box.w, Math.abs(yVah - yVal));
        ctx.strokeStyle = POC;
        ctx.lineWidth = 1;
        const yPoc = this.yToPx(this.heat.poc, box);
        ctx.beginPath();
        ctx.moveTo(box.x, yPoc);
        ctx.lineTo(box.x + box.w, yPoc);
        ctx.stroke();
      }
      const last = this.bars[this.bars.length - 1];
      ctx.strokeStyle = MUTED;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(box.x, this.yToPx(last.c, box));
      ctx.lineTo(box.x + box.w, this.yToPx(last.c, box));
      ctx.stroke();
      ctx.setLineDash([]);
      for (let i = i0; i <= i1; i += 1) {
        const bar = this.bars[i];
        const x = this.xToPx(i, box);
        const up = bar.c >= bar.o;
        ctx.strokeStyle = up ? UP : DOWN;
        ctx.fillStyle = up ? UP : DOWN;
        ctx.lineWidth = Math.max(1, Math.min(1.6, pxPerBar * 0.18));
        ctx.beginPath();
        ctx.moveTo(x, this.yToPx(bar.h, box));
        ctx.lineTo(x, this.yToPx(bar.l, box));
        ctx.stroke();
        const y1 = this.yToPx(Math.max(bar.o, bar.c), box);
        const y2 = this.yToPx(Math.min(bar.o, bar.c), box);
        const h = Math.max(1, y2 - y1);
        ctx.fillRect(x - bodyW / 2, y1, bodyW, h);
      }
      ctx.restore();
    }

    drawAnomalyOutlines(ctx, box, i0, i1) {
      if (!this.showAnomaly || i1 < i0 || !this.bars.length) return;
      this.ensureAnomalyState();
      ctx.save();
      ctx.beginPath();
      ctx.rect(box.x, box.y, box.w, box.h);
      ctx.clip();
      const pxPerBar = box.w / (this.view.x1 - this.view.x0);
      const bodyW = Math.max(1, pxPerBar * 0.7);
      const t = this.anomalyStrict;
      const scores = this.anomalyParts.score;
      const thresh = this._anomalyThresh;
      const pad = Math.max(1.2, Math.min(3.2, bodyW * 0.18));
      for (let i = i0; i <= i1; i += 1) {
        const style = anomalyOutlineStyle(scores[i], t, thresh);
        if (!style) continue;
        const bar = this.bars[i];
        const x = this.xToPx(i, box);
        const yH = this.yToPx(bar.h, box);
        const yL = this.yToPx(bar.l, box);
        const top = Math.min(yH, yL) - pad;
        const height = Math.max(3, Math.abs(yL - yH)) + pad * 2;
        const left = x - bodyW / 2 - pad;
        const width = bodyW + pad * 2;
        const glow = style.bright;
        const r = Math.round(218 + 37 * glow);
        const g = Math.round(172 + 55 * glow);
        const b = Math.round(28 + 55 * glow);
        ctx.strokeStyle = `rgba(${r},${g},${b},${style.alpha})`;
        ctx.shadowColor = `rgba(255, 208, 64, ${style.alpha * (0.35 + 0.45 * glow)})`;
        ctx.shadowBlur = bodyW < 2.2 ? Math.min(style.glow, 3) : style.glow;
        ctx.lineJoin = "round";
        ctx.lineWidth = style.width;
        ctx.strokeRect(left + 0.5, top + 0.5, Math.max(1, width - 1), Math.max(1, height - 1));
      }
      ctx.shadowBlur = 0;
      ctx.restore();
    }

    volumeScale(box) {
      const topPad = 20;
      const botPad = 14;
      const inner = Math.max(8, box.h - topPad - botPad);
      return {
        inner,
        yFor: (frac) => box.y + box.h - botPad - frac * inner,
      };
    }

    drawVolume(ctx, box, i0, i1) {
      let vmax = 1;
      if (i1 >= i0) {
        for (let i = i0; i <= i1; i += 1) vmax = Math.max(vmax, this.bars[i].v || 0);
      }
      const scale = this.volumeScale(box);
      const { inner, yFor } = scale;
      const ticks = box.h >= 120 ? [1, 0.5, 0] : [1, 0];
      ctx.save();
      ctx.beginPath();
      ctx.rect(box.x, box.y, box.w, box.h);
      ctx.clip();
      ctx.strokeStyle = GRID;
      ctx.globalAlpha = 0.7;
      ctx.lineWidth = 1;
      for (let t = 0; t < ticks.length; t += 1) {
        if (ticks[t] <= 0) continue;
        const y = yFor(ticks[t]);
        ctx.beginPath();
        ctx.moveTo(box.x + 46, y);
        ctx.lineTo(box.x + box.w, y);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
      const pxPerBar = box.w / Math.max(1e-6, this.view.x1 - this.view.x0);
      const bodyW = Math.max(1, pxPerBar * 0.72);
      for (let i = i0; i <= i1; i += 1) {
        const bar = this.bars[i];
        const x = this.xToPx(i, box);
        const h = (bar.v / vmax) * inner;
        ctx.fillStyle = bar.c >= bar.o ? UP : DOWN;
        ctx.fillRect(x - bodyW / 2, yFor(bar.v / vmax), bodyW, h);
      }
      ctx.restore();
      ctx.fillStyle = MUTED;
      ctx.font = "11px Microsoft YaHei UI, sans-serif";
      ctx.textAlign = "left";
      ctx.textBaseline = "alphabetic";
      ctx.fillText("成交量", box.x + 6, box.y + 14);
    }

    drawVolumeScale(ctx, layout, i0, i1) {
      const box = layout.vol;
      let vmax = 1;
      if (i1 >= i0) {
        for (let i = i0; i <= i1; i += 1) vmax = Math.max(vmax, this.bars[i].v || 0);
      }
      ctx.fillStyle = PANEL;
      ctx.fillRect(0, box.y, Math.max(0, box.x - 1), box.h);
      const { yFor } = this.volumeScale(box);
      const ticks = box.h >= 120 ? [1, 0.5, 0] : [1, 0];
      const topLimit = box.y + 8;
      const botLimit = box.y + box.h - 8;
      ctx.font = "11px Microsoft YaHei UI, sans-serif";
      ctx.textAlign = "right";
      ctx.textBaseline = "middle";
      ctx.fillStyle = MUTED;
      let lastY = -999;
      for (let t = 0; t < ticks.length; t += 1) {
        const frac = ticks[t];
        const y = Math.max(topLimit, Math.min(botLimit, yFor(frac)));
        if (y - lastY < 14) continue;
        lastY = y;
        ctx.fillText(frac <= 0 ? "0" : formatVolume(vmax * frac), box.x - 8, y);
      }
      ctx.textAlign = "left";
      ctx.textBaseline = "alphabetic";
    }

    drawVolSplitter(ctx, layout) {
      const y = layout.vol.y + 0.5;
      ctx.strokeStyle = this.drag && this.drag.mode === "vol" ? MUTED : GRID;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(layout.price.x, y);
      ctx.lineTo(layout.price.x + layout.price.w, y);
      ctx.stroke();
    }

    drawYAxis(ctx, layout) {
      const box = layout.price;
      const scale = layout.scale;
      ctx.fillStyle = "#121826";
      ctx.fillRect(scale.x, scale.y, scale.w, scale.h);
      ctx.strokeStyle = GRID;
      ctx.beginPath();
      ctx.moveTo(scale.x + 0.5, scale.y);
      ctx.lineTo(scale.x + 0.5, scale.y + scale.h);
      ctx.stroke();
      const span = this.view.y1 - this.view.y0;
      ctx.fillStyle = MUTED;
      ctx.font = "11px Microsoft YaHei UI, sans-serif";
      ctx.textAlign = "left";
      ctx.textBaseline = "middle";
      for (let i = 0; i <= 8; i += 1) {
        const yv = this.view.y1 - (span * i) / 8;
        const y = this.yToPx(yv, box);
        if (y < box.y + 9 || y > box.y + box.h - 18) continue;
        ctx.fillText(formatPrice(yv, span), scale.x + 8, y);
      }
    }

    drawXAxis(ctx, layout, i0, i1) {
      const box = layout.vol;
      const n = Math.max(1, i1 - i0);
      const step = Math.max(1, Math.round(n / 7));
      ctx.fillStyle = MUTED;
      ctx.font = "11px Microsoft YaHei UI, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "top";
      for (let i = i0; i <= i1; i += step) {
        const x = this.xToPx(i, box);
        ctx.fillText(formatTime(this.bars[i].t, this.interval), x, box.y + box.h + 4);
      }
      ctx.textAlign = "left";
    }

    drawHeatGuides(ctx, layout) {
      const box = layout.heat;
      ctx.save();
      ctx.beginPath();
      ctx.rect(box.x, box.y, box.w, box.h);
      ctx.clip();
      if (this.heat) {
        ctx.strokeStyle = POC;
        ctx.lineWidth = 1.1;
        const y = this.yToPx(this.heat.poc, layout.price);
        ctx.beginPath();
        ctx.moveTo(box.x, y);
        ctx.lineTo(box.x + box.w, y);
        ctx.stroke();
        ctx.setLineDash([4, 3]);
        ctx.strokeStyle = VA;
        for (const price of [this.heat.val, this.heat.vah]) {
          const yy = this.yToPx(price, layout.price);
          ctx.beginPath();
          ctx.moveTo(box.x, yy);
          ctx.lineTo(box.x + box.w, yy);
          ctx.stroke();
        }
        ctx.setLineDash([]);
      }
      ctx.restore();
      ctx.strokeStyle = GRID;
      ctx.strokeRect(box.x + 0.5, box.y + 0.5, box.w - 1, box.h - 1);
      ctx.fillStyle = MUTED;
      ctx.font = "11px Microsoft YaHei UI, sans-serif";
      ctx.fillText("价位累计成交量", box.x + 8, box.y + 14);
      ctx.fillText("较早", box.x + 8, box.y + box.h - 8);
      ctx.textAlign = "right";
      ctx.fillText("最近", box.x + box.w - 8, box.y + box.h - 8);
      ctx.textAlign = "left";
    }

    drawSplitter(ctx, layout) {
      const split = layout.split;
      const x = split.x + split.w / 2;
      ctx.strokeStyle = this.drag && this.drag.mode === "split" ? MUTED : GRID;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, layout.price.y);
      ctx.lineTo(x, layout.price.y + layout.price.h);
      ctx.stroke();
    }

    drawCrosshair(ctx, layout) {
      if (this._drillSync && this.bars[this._drillSync.parent]) {
        const sync = this._drillSync;
        const row = sync.row;
        const x = this.xToPx(sync.parent - 0.5 + sync.frac, layout.price);
        ctx.save();
        ctx.strokeStyle = CROSS;
        ctx.globalAlpha = 0.8;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(x, layout.price.y);
        ctx.lineTo(x, layout.vol.y + layout.vol.h);
        ctx.stroke();
        if (sync.price != null) {
          const y = this.yToPx(sync.price, layout.price);
          ctx.beginPath();
          ctx.moveTo(layout.price.x, y);
          ctx.lineTo(layout.price.x + layout.price.w, y);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.globalAlpha = 1;
          const tagY = Math.max(layout.price.y + 8, Math.min(layout.price.y + layout.price.h - 8, y));
          const label = formatPrice(sync.price, this.view.y1 - this.view.y0);
          ctx.font = "11px Microsoft YaHei UI, sans-serif";
          ctx.textAlign = "left";
          ctx.textBaseline = "middle";
          ctx.fillStyle = "#2a3548";
          ctx.fillRect(layout.scale.x + 1, tagY - 8, layout.scale.w - 4, 16);
          ctx.fillStyle = FG;
          ctx.fillText(label, layout.scale.x + 8, tagY);
        }
        ctx.restore();
        if (row && this.onHud) {
          const change = row.c - row.o;
          const pct = row.o ? (change / row.o) * 100 : 0;
          const sign = change >= 0 ? "+" : "";
          const span = Math.max(Math.abs(row.h - row.l), Math.abs(row.c), 1e-12);
          const text = `${formatClock(row.t, this._drillInterval || "1m")}  开 ${formatPrice(row.o, span)}  高 ${formatPrice(row.h, span)}  低 ${formatPrice(row.l, span)}  收 ${formatPrice(row.c, span)}  ${sign}${formatPrice(change, span)} (${sign}${pct.toFixed(2)}%)  量 ${formatVolume(row.v || 0)}`;
          this.onHud(text, row.c >= row.o ? "up" : "down");
        }
        return;
      }
      const idx = this.hover.idx;
      if (idx == null || !this.bars[idx]) {
        if (this.onHud) this.onHud("", "");
        return;
      }
      const bar = this.bars[idx];
      const x = this.xToPx(idx, layout.price);
      ctx.save();
      ctx.strokeStyle = CROSS;
      ctx.globalAlpha = 0.65;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(x, layout.price.y);
      ctx.lineTo(x, layout.vol.y + layout.vol.h);
      ctx.stroke();
      if (this.hover.price != null) {
        const y = this.yToPx(this.hover.price, layout.price);
        ctx.beginPath();
        ctx.moveTo(layout.price.x, y);
        ctx.lineTo(layout.price.x + layout.price.w, y);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.globalAlpha = 1;
        const tagY = Math.max(layout.price.y + 8, Math.min(layout.price.y + layout.price.h - 8, y));
        ctx.fillStyle = "#2a3548";
        ctx.fillRect(layout.scale.x + 1, tagY - 8, layout.scale.w - 4, 16);
        ctx.fillStyle = FG;
        ctx.font = "11px Microsoft YaHei UI, sans-serif";
        ctx.textAlign = "left";
        ctx.textBaseline = "middle";
        ctx.fillText(formatPrice(this.hover.price, this.view.y1 - this.view.y0), layout.scale.x + 8, tagY);
      }
      ctx.restore();
      const change = bar.c - bar.o;
      const pct = bar.o ? (change / bar.o) * 100 : 0;
      const sign = change >= 0 ? "+" : "";
      const span = Math.max(Math.abs(bar.h - bar.l), Math.abs(bar.c), 1e-12);
      const text = `${formatClock(bar.t, this.interval)}  ${tr("hud.o")} ${formatPrice(bar.o, span)}  ${tr("hud.h")} ${formatPrice(bar.h, span)}  ${tr("hud.l")} ${formatPrice(bar.l, span)}  ${tr("hud.c")} ${formatPrice(bar.c, span)}  ${sign}${formatPrice(change, span)} (${sign}${pct.toFixed(2)}%)  ${tr("hud.v")} ${formatVolume(bar.v)}`;
      if (this.onHud) this.onHud(text, bar.c >= bar.o ? "up" : "down");
    }

    drawInfo(ctx, layout) {
      const box = layout.info;
      ctx.fillStyle = BG;
      ctx.fillRect(box.x, box.y, box.w, box.h);
      if (!this.heat) return;
      const span = this.view.y1 - this.view.y0;
      ctx.fillStyle = MUTED;
      ctx.font = "12px Microsoft YaHei UI, sans-serif";
      ctx.fillText(`POC ${formatPrice(this.heat.poc, span)}`, box.x + 12, box.y + 28);
      ctx.fillStyle = VA;
      ctx.fillText(`VA ${formatPrice(this.heat.val, span)}`, box.x + 12, box.y + 48);
      ctx.fillText(`~ ${formatPrice(this.heat.vah, span)}`, box.x + 12, box.y + 66);
    }
  }

  const chart = new KlineChart($("chart"), $("heat"));
  const state = {
    autoTimer: 0,
    countTimer: 0,
    autoDue: 0,
    chartRequest: null,
    historyRequest: null,
    historyRetryAt: 0,
    profileRequest: null,
    profileTimer: 0,
    profileRange: null,
    profileRetryAt: 0,
    requestedKey: "",
    liveAfter: null,
    repairSnapshot: false,
    chartMarket: null,
    chartError: "",
    chartFailures: 0,
    symbol: "BTCUSDT",
  };

  function contractSymbol(raw) {
    const text = String(raw || "").toUpperCase().trim();
    const match = text.match(/[A-Z0-9]{2,}USDT/);
    const token = match ? match[0] : (text.split(/\s+/)[0] || "").replace(/[^A-Z0-9]/g, "");
    if (!token) return "BTCUSDT";
    if (["CL", "CLU", "CLUUSDT"].includes(token)) return "CLUSDT";
    return token.endsWith("USDT") ? token : `${token}USDT`;
  }

  async function requestJSON(url, options = {}, timeoutMs = 12_000) {
    const { signal, ...init } = options;
    const controller = new AbortController();
    const cancel = () => controller.abort();
    const timeout = new Error(tr("status.timeout"));
    if (signal?.aborted) cancel();
    else signal?.addEventListener("abort", cancel, { once: true });
    const timer = setTimeout(() => controller.abort(timeout), timeoutMs);
    try {
      const response = await fetch(url, { ...init, signal: controller.signal });
      if (response.status === 401) {
        location.href = "/login";
        throw new Error(tr("status.auth"));
      }
      const data = await response.json().catch((error) => {
        if (response.ok || controller.signal.aborted) throw error;
        return {};
      });
      if (!response.ok || data.error) {
        const error = new Error(data.error || `HTTP ${response.status}`);
        error.status = response.status;
        throw error;
      }
      return data;
    } catch (error) {
      if (controller.signal.reason === timeout) throw timeout;
      throw error;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", cancel);
    }
  }

  const marketTime = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  function marketDataText(meta) {
    const tag = tr(`feed.state.${meta?.state || "waiting"}`);
    const source = meta?.source ? tr(`feed.source.${meta.source}`) : "";
    const stamp = Number(meta?.updated_at);
    const updated = Number.isFinite(stamp) && stamp > 0
      ? tr("feed.time", { time: marketTime.format(stamp) })
      : "";
    return [tag, source, updated].filter(Boolean).join(" · ");
  }

  function paintChartMarket() {
    const node = $("chart-feed");
    node.dataset.state = state.chartMarket?.state || "waiting";
    node.textContent = tr("feed.chart", { detail: marketDataText(state.chartMarket) });
    node.title = state.chartError || node.textContent;
  }

  function fromUpstream(meta) {
    return meta?.source === "websocket" || meta?.source === "rest";
  }

  function updateVisibleLabel(info) {
    const count = $("visible-count");
    state.viewInfo = info;
    const nextCount = tr("status.showing", { n: info.visible });
    if (count && count.textContent !== nextCount) count.textContent = nextCount;
    const back = $("back-live");
    if (back) back.hidden = !info.loaded || chart.view.x1 >= info.loaded - 1.2;
    const profile = $("profile-note");
    if (profile) {
      profile.textContent = info.loaded ? tr("feed.profile", { interval: info.profileInterval }) : "";
    }
    if (!info.loaded) {
      $("status").textContent = state.chartError || tr("busy.pull");
      return;
    }
    const last = chart.bars[chart.bars.length - 1];
    const nextStatus =
      (state.historyRequest ? `${tr("status.older")} · ` : "") +
      tr("status.line", {
        symbol: info.symbol,
        interval: info.interval,
        visible: info.visible,
        loaded: info.loaded,
        price: last ? formatPrice(last.c) : "--",
      }) +
      (chart.showHeat ? tr("status.heatOn") : "") +
      (chart.splitHeat ? tr("status.splitOn") : "");
    const status = $("status");
    if (status && status.textContent !== nextStatus) status.textContent = nextStatus;
    scheduleProfile();
  }

  chart.onHud = (text, cls) => {
    const hud = $("hud");
    const next = text || "\u00a0";
    const nextCls = `hud ${cls || ""}`;
    if (hud.textContent !== next) hud.textContent = next;
    if (hud.className !== nextCls) hud.className = nextCls;
  };
  chart.onViewChange = updateVisibleLabel;
  chart.onNeedHistory = () => loadHistory();

  function setBusy(on, msg) {
    const busy = $("busy");
    if (!busy) return;
    busy.className = on ? "busy on" : "busy";
    if (!msg) return;
    const label = busy.querySelector(".busy-text");
    if (label) label.textContent = msg;
    else busy.textContent = msg;
  }

  function fillSymbols(symbols) {
    const list = $("symbol-list");
    if (!list) return;
    list.innerHTML = "";
    for (const name of symbols && symbols.length ? symbols : ["BTCUSDT"]) {
      const opt = document.createElement("option");
      opt.value = name;
      list.appendChild(opt);
    }
  }

  function fillIntervals(items, current) {
    const box = $("interval");
    const prev = current || box.value || "15m";
    box.innerHTML = "";
    const list = items && items.length ? items : [{ code: "15m", label: "15分钟 (15m)" }];
    for (const item of list) {
      const opt = document.createElement("option");
      opt.value = item.code;
      opt.textContent = item.label;
      box.appendChild(opt);
    }
    box.value = prev;
    if (![...box.options].some((o) => o.value === box.value) && box.options.length) {
      const prefer = [...box.options].findIndex((option) => option.value === "15m");
      box.selectedIndex = prefer >= 0 ? prefer : 0;
    }
  }

  async function loadChart(replace = false, quiet = false) {
    const symbol = contractSymbol(state.symbol || $("symbol").value);
    const interval = $("interval").value || "15m";
    const key = `${symbol}|${interval}`;
    const previous = state.chartRequest;
    if (previous && (quiet || (!replace && previous.key === key))) return;
    const request = { key, controller: new AbortController() };
    state.chartRequest = request;
    previous?.controller.abort();
    const changed = state.requestedKey !== key;
    const full = replace || chart._viewKey !== key || !chart.bars.length;
    clearTimeout(state.autoTimer);
    state.autoDue = 0;
    if (changed) {
      state.requestedKey = key;
      state.chartMarket = null;
      state.chartError = "";
      state.chartFailures = 0;
      state.liveAfter = null;
      state.repairSnapshot = false;
      state.historyRequest?.controller.abort();
      state.historyRequest = null;
      state.historyRetryAt = 0;
      chart._askingHistory = false;
      state.profileRequest?.controller.abort();
      state.profileRequest = null;
      clearTimeout(state.profileTimer);
      state.profileTimer = 0;
      state.profileRange = null;
      state.profileRetryAt = 0;
      chart.setData({ symbol, interval, bars: [] }, { replace: true });
      window.dispatchEvent(new CustomEvent("sm:selection", { detail: { symbol } }));
    }
    paintCountdown();
    paintChartMarket();
    setBusy(!quiet || !chart.bars.length, tr("busy.pull"));
    try {
      const params = new URLSearchParams({ symbol, interval });
      const repair = !full && state.repairSnapshot && fromUpstream(state.chartMarket);
      if (full || repair) params.set("limit", "1500");
      else params.set("after", state.liveAfter ?? chart.bars[chart.bars.length - 1].t);
      const data = await requestJSON(`/api/chart${full || repair ? "" : "/live"}?${params}`, {
        signal: request.controller.signal,
      });
      if (state.chartRequest !== request) return;
      if (`${data.symbol}|${data.interval}` !== key) throw new Error(tr("status.wrongSeries"));
      state.chartError = "";
      state.chartFailures = 0;
      state.chartMarket = data.market_data || null;
      if (full) {
        fillSymbols(data.symbols);
        fillIntervals(data.intervals, data.interval);
        state.profileRange = null;
      }
      chart.setData(data, { replace: full });
      const trusted = fromUpstream(state.chartMarket);
      if (full) state.repairSnapshot = !trusted;
      else if (repair && trusted) state.repairSnapshot = false;
      // Keep asking for the old tail until upstream confirms the missing candles were repaired.
      if (full || trusted) state.liveAfter = chart.bars[Math.max(0, chart.bars.length - 2)]?.t ?? null;
      syncModules();
      if (full) paintAccount(data);
      window.dispatchEvent(new CustomEvent("sm:chart", { detail: { data, replaced: full } }));
    } catch (err) {
      if (state.chartRequest !== request) return;
      state.chartFailures += 1;
      state.chartError = err.status === 429 ? tr("status.pace") : tr("status.fail", { msg: err.message });
      state.chartMarket = {
        ...state.chartMarket,
        state: chart.bars.length ? "delayed" : "offline",
        source: chart.bars.length ? "cache" : null,
      };
      if (!quiet) window.dispatchEvent(new CustomEvent("sm:error", { detail: { message: state.chartError } }));
    } finally {
      if (state.chartRequest === request) {
        state.chartRequest = null;
        setBusy(false);
        paintChartMarket();
        chart.emitView();
        scheduleAuto();
      }
    }
  }

  async function loadHistory() {
    if (state.historyRequest || state.chartRequest || !chart.bars.length || chart._noMoreHistory ||
        Date.now() < state.historyRetryAt) return;
    const key = chart._viewKey;
    const request = { controller: new AbortController() };
    state.historyRequest = request;
    chart._askingHistory = true;
    chart.emitView();
    const { symbol, interval } = chart;
    const before = chart.bars[0].t;
    try {
      const params = new URLSearchParams({ symbol, interval, before });
      const data = await requestJSON(`/api/history?${params}`, { signal: request.controller.signal }, 20_000);
      if (state.historyRequest !== request || chart._viewKey !== key) return;
      if (`${data.symbol}|${data.interval}` === key) chart.prependHistory(data);
    } catch (err) {
      if (state.historyRequest !== request) return;
      state.historyRetryAt = Date.now() + 5_000;
      window.dispatchEvent(new CustomEvent("sm:error", {
        detail: { message: tr("status.olderFail", { msg: err.message }) },
      }));
    } finally {
      if (state.historyRequest === request) {
        state.historyRequest = null;
        chart._askingHistory = false;
        chart.emitView();
      }
    }
  }

  function profileViewport() {
    if ((!chart.showHeat && !chart.splitHeat) || !chart.bars.length || chart.interval === "1m") return null;
    const { i0, i1 } = chart.visibleRange();
    if (i1 < i0) return null;
    const bars = chart.bars;
    return {
      start: bars[Math.max(0, i0 - 12)].t,
      end: bars[Math.min(bars.length - 1, i1 + 12)].ct,
      visibleStart: bars[i0].t,
      visibleEnd: bars[i1].ct,
      live: i1 === bars.length - 1,
    };
  }

  function coversProfile(range, viewport) {
    return range && range.start <= viewport.visibleStart && range.end >= viewport.visibleEnd;
  }

  function scheduleProfile() {
    if (state.profileTimer || Date.now() < state.profileRetryAt) return;
    const viewport = profileViewport();
    if (!viewport || coversProfile(state.profileRequest, viewport)) return;
    if (coversProfile(state.profileRange, viewport) &&
        (!viewport.live || Date.now() - state.profileRange.at < 15_000)) return;
    state.profileTimer = setTimeout(loadProfile, 250);
  }

  async function loadProfile() {
    state.profileTimer = 0;
    const viewport = profileViewport();
    if (!viewport || coversProfile(state.profileRequest, viewport)) return;
    const request = { ...viewport, controller: new AbortController() };
    const { symbol, interval } = chart;
    state.profileRequest?.controller.abort();
    state.profileRequest = request;
    try {
      const params = new URLSearchParams({ symbol, interval, start: viewport.start, end: viewport.end });
      const data = await requestJSON(`/api/profile?${params}`, { signal: request.controller.signal }, 20_000);
      if (state.profileRequest !== request || data.symbol !== symbol || data.interval !== interval) return;
      if (!coversProfile(request, profileViewport() || viewport)) return;
      state.profileRange = { ...viewport, at: Date.now() };
      const profile = data.profile_interval || interval;
      const fine = profile === interval ? { t: [], o: [], l: [], h: [], c: [], v: [] } : data.fine;
      if (fine && Array.isArray(fine.t)) chart.setProfile(profile, fine);
    } catch (_err) {
      if (state.profileRequest === request) state.profileRetryAt = Date.now() + 15_000;
    } finally {
      if (state.profileRequest === request) state.profileRequest = null;
    }
  }

  function paintCountdown() {
    const el = $("refresh-count");
    if (!el) return;
    if (!$("auto").checked) {
      el.textContent = tr("refresh.paused");
      return;
    }
    if (state.chartRequest) {
      el.textContent = tr("refresh.loading");
      return;
    }
    const left = Math.max(0, Math.ceil((state.autoDue - Date.now()) / 1000));
    el.textContent = state.autoDue ? tr("refresh.in", { n: left }) : "";
  }

  function scheduleAuto() {
    if (state.autoTimer) {
      clearTimeout(state.autoTimer);
      state.autoTimer = 0;
    }
    if (state.countTimer) {
      clearInterval(state.countTimer);
      state.countTimer = 0;
    }
    if (!$("auto").checked || state.chartRequest) {
      state.autoDue = 0;
      paintCountdown();
      return;
    }
    const delay = Math.min(30_000, 3000 * (2 ** Math.min(state.chartFailures, 4)));
    state.autoDue = Date.now() + delay;
    state.autoTimer = setTimeout(() => loadChart(false, true), delay);
    state.countTimer = setInterval(paintCountdown, 250);
    paintCountdown();
  }

  $("reset").addEventListener("click", () => chart.resetView());
  $("back-live").addEventListener("click", () => chart.followLatest());
  $("refresh-now").addEventListener("click", () => loadChart());
  $("auto").addEventListener("change", scheduleAuto);
  const anomalySlider = $("anomaly");
  if (anomalySlider) {
    anomalySlider.value = String(Math.round(chart.anomalyStrict * 100));
    const syncAnomaly = () => chart.setAnomalyStrict(Number(anomalySlider.value) / 100);
    anomalySlider.addEventListener("input", syncAnomaly);
    anomalySlider.addEventListener("change", syncAnomaly);
  }
  const anomalyWindowInput = $("anomaly-window");
  const anomalyMinInput = $("anomaly-min");
  const paintAnomalyFields = () => {
    if (anomalyWindowInput) anomalyWindowInput.value = String(chart.anomalyWindow);
    if (anomalyMinInput) anomalyMinInput.value = String(chart.anomalyMin);
  };
  paintAnomalyFields();
  if (anomalyWindowInput) {
    anomalyWindowInput.addEventListener("change", () => {
      chart.setAnomalyWindow(anomalyWindowInput.value);
      paintAnomalyFields();
    });
  }
  if (anomalyMinInput) {
    anomalyMinInput.addEventListener("change", () => {
      chart.setAnomalyMin(anomalyMinInput.value);
      paintAnomalyFields();
    });
  }
  function applyFrame() {
    const row = $("chart-row");
    const heatPane = $("heat-pane");
    const vwap = $("vwap-bar");
    const chartH = loadPx(CHART_H_KEY, 320, 2000);
    const heatW = loadPx(HEAT_W_KEY, 160, 640);
    const vwapH = loadPx(VWAP_H_KEY, 96, 520);
    if (row && chartH) row.style.height = `${chartH}px`;
    if (heatPane && heatW) heatPane.style.width = `${heatW}px`;
    if (vwap && vwapH) vwap.style.height = `${vwapH}px`;
  }

  function resetLayout() {
    localStorage.removeItem(CHART_H_KEY);
    localStorage.removeItem(HEAT_W_KEY);
    localStorage.removeItem(VWAP_H_KEY);
    const row = $("chart-row");
    const heatPane = $("heat-pane");
    const vwap = $("vwap-bar");
    if (row) row.style.height = "";
    if (heatPane) heatPane.style.width = "";
    if (vwap) vwap.style.height = "";
    chart.requestDraw();
  }

  function syncModules() {
    const heatPane = $("heat-pane");
    const vwap = $("vwap-bar");
    if (heatPane) heatPane.hidden = !chart.showHeat;
    if (vwap) vwap.hidden = !chart.showVwap;
    const anomalyDock = $("anomaly-dock");
    if (anomalyDock) anomalyDock.hidden = !chart.showAnomaly;
    const splitHelp = $("split-help");
    if (splitHelp) splitHelp.hidden = !chart.splitHeat;
    const mark = (id, on) => {
      const btn = $(id);
      if (!btn) return;
      btn.classList.toggle("on", on);
      btn.setAttribute("aria-pressed", on ? "true" : "false");
    };
    mark("tool-heat", chart.showHeat);
    mark("tool-split", chart.splitHeat);
    mark("tool-anomaly", chart.showAnomaly);
    const anomalyBtn = $("tool-anomaly");
    if (anomalyBtn) anomalyBtn.classList.toggle("locked", chart.member === false);
    mark("tool-vwap", chart.showVwap);
    mark("tool-layout", document.body.classList.contains("layout-on"));
  }

  function bindFrameDrag(handle, read, write) {
    if (!handle) return;
    handle.addEventListener("pointerdown", (e) => {
      if (!document.body.classList.contains("layout-on") || e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      handle.setPointerCapture(e.pointerId);
      const start = read(e);
      const move = (ev) => write(ev, start);
      const up = () => {
        handle.removeEventListener("pointermove", move);
        handle.removeEventListener("pointerup", up);
        chart.requestDraw();
      };
      handle.addEventListener("pointermove", move);
      handle.addEventListener("pointerup", up);
    });
  }

  applyFrame();
  syncModules();
  const toolHeat = $("tool-heat");
  const toolSplit = $("tool-split");
  const toolVwap = $("tool-vwap");
  const toolLayout = $("tool-layout");
  function paintAccount(data) {
    const chip = $("account-chip");
    const email = $("account-email");
    const admin = $("account-admin");
    if (email) email.textContent = (data && data.email) || chart.viewerEmail || "";
    if (chip) chip.hidden = !((data && data.email) || chart.viewerEmail);
    if (admin) admin.hidden = !(data && data.admin);
  }

  const memberModal = $("member-modal");
  if (memberModal) {
    memberModal.addEventListener("click", (event) => {
      if (event.target === memberModal || event.target.closest("[data-close]")) {
        memberModal.classList.remove("on");
      }
    });
  }
  chart.onMemberLock = () => {
    if (memberModal) memberModal.classList.add("on");
  };
  if (toolHeat) toolHeat.addEventListener("click", () => {
    chart.setShowHeat(!chart.showHeat);
    syncModules();
  });
  if (toolSplit) toolSplit.addEventListener("click", () => {
    chart.setSplitHeat(!chart.splitHeat);
    syncModules();
  });
  const toolAnomaly = $("tool-anomaly");
  if (toolAnomaly) toolAnomaly.addEventListener("click", () => {
    chart.setShowAnomaly(!chart.showAnomaly);
    syncModules();
  });
  if (toolVwap) toolVwap.addEventListener("click", () => {
    chart.setShowVwap(!chart.showVwap);
    syncModules();
  });
  if (toolLayout) toolLayout.addEventListener("click", () => {
    document.body.classList.toggle("layout-on");
    syncModules();
  });
  const layoutReset = $("layout-reset");
  if (layoutReset) layoutReset.addEventListener("click", () => resetLayout());
  bindFrameDrag(
    $("heat-split"),
    (e) => ({ x: e.clientX, w: $("heat-pane").getBoundingClientRect().width }),
    (e, start) => {
      const next = Math.min(640, Math.max(160, Math.round(start.w + e.clientX - start.x)));
      $("heat-pane").style.width = `${next}px`;
      localStorage.setItem(HEAT_W_KEY, String(next));
    },
  );
  bindFrameDrag(
    $("chart-split"),
    (e) => ({ y: e.clientY, h: $("chart-row").getBoundingClientRect().height }),
    (e, start) => {
      const next = Math.min(2000, Math.max(320, Math.round(start.h + e.clientY - start.y)));
      $("chart-row").style.height = `${next}px`;
      localStorage.setItem(CHART_H_KEY, String(next));
    },
  );
  bindFrameDrag(
    $("vwap-split"),
    (e) => ({ y: e.clientY, h: $("vwap-bar").getBoundingClientRect().height }),
    (e, start) => {
      const next = Math.min(520, Math.max(96, Math.round(start.h + e.clientY - start.y)));
      $("vwap-bar").style.height = `${next}px`;
      localStorage.setItem(VWAP_H_KEY, String(next));
    },
  );
  const fineClose = $("fine-close");
  if (fineClose) fineClose.addEventListener("click", () => chart.closeFine());
  const fineCanvas = $("fine-chart");
  if (fineCanvas) {
    fineCanvas.addEventListener("pointerdown", (e) => chart.onMinuteDown(e));
    fineCanvas.addEventListener("pointermove", (e) => chart.onMinuteMove(e));
    fineCanvas.addEventListener("pointerup", (e) => chart.onMinuteUp(e));
    fineCanvas.addEventListener("pointerleave", () => chart.onMinuteLeave());
    fineCanvas.addEventListener("wheel", (e) => chart.onMinuteWheel(e), { passive: false });
  }
  $("interval").addEventListener("change", () => {
    chart.view.autoY = true;
    loadChart(true);
  });

  fillIntervals(["1m", "5m", "15m", "1h", "4h", "1d", "1w"].map((code) => ({ code, label: code })), "15m");

  const vwapList = $("vwap-list");
  const vwapAdd = $("vwap-add");
  function weightSlider(line, key, label, title) {
    const wrap = document.createElement("label");
    wrap.className = "vwap-weight";
    wrap.title = title;
    const name = document.createElement("span");
    name.textContent = label;
    const range = document.createElement("input");
    range.type = "range";
    range.min = "0";
    range.max = String(DIY_WEIGHT_MAX);
    range.step = "1";
    range.value = String(diyWeightPct(line[key]));
    const value = document.createElement("b");
    value.textContent = String(diyWeightPct(line[key]));
    range.addEventListener("input", () => {
      const next = diyWeightPct(range.value);
      line[key] = next;
      range.value = String(next);
      value.textContent = String(next);
      chart.requestDraw();
    });
    wrap.append(name, range, value);
    return wrap;
  }
  function renderVwapRows() {
    if (!vwapList) return;
    vwapList.innerHTML = "";
    const lines = chart.vwaps;
    lines.forEach((line, index) => {
      const row = document.createElement("div");
      row.className = "vwap-row";
      const show = document.createElement("input");
      show.type = "checkbox";
      show.className = "vwap-show";
      show.checked = line.visible;
      show.title = tr("diy.show");
      show.addEventListener("change", () => {
        line.visible = show.checked;
        chart.requestDraw();
      });
      const color = document.createElement("input");
      color.type = "color";
      color.className = "vwap-color";
      color.value = line.color;
      color.title = tr("diy.color");
      color.addEventListener("input", () => {
        line.color = color.value;
        chart.requestDraw();
      });
      const main = document.createElement("div");
      main.className = "vwap-main";
      const periodName = document.createElement("em");
      periodName.textContent = tr("diy.period");
      const range = document.createElement("input");
      range.type = "range";
      range.min = "0";
      range.max = "999";
      range.value = String(line.period);
      range.title = tr("diy.periodTip");
      const number = document.createElement("input");
      number.type = "number";
      number.min = "0";
      number.max = "999";
      number.step = "1";
      number.value = String(line.period);
      const applyPeriod = (raw) => {
        const period = Math.max(0, Math.min(999, Math.round(Number(raw))));
        if (!Number.isFinite(period)) return;
        line.period = period;
        range.value = String(period);
        number.value = String(period);
        chart.requestDraw();
      };
      range.addEventListener("input", () => applyPeriod(range.value));
      number.addEventListener("input", () => {
        if (number.value === "") return;
        applyPeriod(number.value);
      });
      number.addEventListener("change", () => applyPeriod(number.value === "" ? line.period : number.value));
      const unit = document.createElement("em");
      unit.textContent = tr("diy.bars");
      main.append(periodName, range, number, unit);
      const weights = document.createElement("div");
      weights.className = "vwap-weights";
      weights.append(
        weightSlider(line, "vol", tr("diy.vol"), tr("diy.volTip")),
        weightSlider(line, "time", tr("diy.time"), tr("diy.timeTip")),
      );
      const remove = document.createElement("button");
      remove.type = "button";
      remove.textContent = tr("diy.remove");
      remove.addEventListener("click", () => {
        chart.vwaps.splice(index, 1);
        renderVwapRows();
        chart.requestDraw();
      });
      row.append(show, color, main, weights, remove);
      vwapList.appendChild(row);
    });
    if (vwapAdd) vwapAdd.disabled = chart.vwaps.length >= 10;
  }
  document.querySelectorAll("[data-explain]").forEach((root) => {
    const note = root.querySelector("[data-explain-note]");
    const btn = root.querySelector("[data-explain-btn]");
    if (!note || !btn) return;
    const placeNote = () => {
      const rect = btn.getBoundingClientRect();
      const width = Math.min(300, window.innerWidth - 16);
      let left = rect.right - width;
      if (rect.left < window.innerWidth * 0.45) left = rect.left;
      left = Math.max(8, Math.min(left, window.innerWidth - width - 8));
      note.style.left = `${left}px`;
      note.style.width = `${width}px`;
      const below = rect.bottom + 8;
      const roomBelow = window.innerHeight - below;
      if (roomBelow < 220 && rect.top > roomBelow) {
        note.style.top = "auto";
        note.style.bottom = `${window.innerHeight - rect.top}px`;
      } else {
        note.style.bottom = "auto";
        note.style.top = `${below}px`;
      }
    };
    const showNote = () => {
      document.querySelectorAll("[data-explain-note].on").forEach((el) => {
        if (el !== note) el.classList.remove("on");
      });
      placeNote();
      note.classList.add("on");
    };
    const hideNote = () => note.classList.remove("on");
    root.addEventListener("mouseenter", showNote);
    root.addEventListener("mouseleave", hideNote);
    root.addEventListener("focusin", showNote);
    root.addEventListener("focusout", (event) => {
      if (!root.contains(event.relatedTarget)) hideNote();
    });
  });
  if (vwapAdd) {
    vwapAdd.addEventListener("click", () => {
      if (chart.vwaps.length >= 10) return;
      const index = chart.vwaps.length;
      chart.vwaps.push({
        period: VWAP_PRESETS[index],
        vol: 100,
        time: 0,
        color: VWAP_COLORS[index],
        visible: true,
      });
      renderVwapRows();
      chart.requestDraw();
    });
  }

  window.addEventListener("fm:lang", () => {
    if (state.viewInfo) updateVisibleLabel(state.viewInfo);
    paintCountdown();
    paintChartMarket();
    renderVwapRows();
    chart.requestDraw();
  });

  window.FirstMap = {
    chart,
    state,
    loadChart,
    scheduleAuto,
    syncModules,
    requestJSON,
    marketDataText,
    formatPrice,
    formatVolume,
    setSymbol(code) {
      state.symbol = contractSymbol(code);
      const box = $("symbol");
      if (box && document.activeElement !== box) box.value = state.symbol;
      chart.view.autoY = true;
      return loadChart(true);
    },
    setInterval(code) {
      const box = $("interval");
      if (![...box.options].some((o) => o.value === code)) return;
      box.value = code;
      box.dispatchEvent(new Event("change"));
    },
  };

  loadChart(true);
})();
