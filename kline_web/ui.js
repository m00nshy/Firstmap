(() => {
  "use strict";

  const SM = window.FirstMap;
  if (!SM) return;
  const { chart } = SM;
  const $ = (id) => document.getElementById(id);
  function tr(key, vars) {
    return window.FM ? window.FM.tf(key, vars) : key;
  }
  function intervalShort(code) {
    const key = `iv.${code}`;
    const text = tr(key);
    return text === key ? (INTERVAL_SHORT[code] || code) : text;
  }

  const WATCH_KEY = "firstmap_watchlist";
  const LINES_KEY = "firstmap_price_lines";
  const RECENT_KEY = "firstmap_recent";
  const SIDE_KEY = "firstmap_side_off";
  const WELCOME_KEY = "firstmap_welcomed";
  const DEFAULT_WATCH = ["BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT", "XRPUSDT", "DOGEUSDT"];
  const LINE_COLORS = ["#4fc3f7", "#f5d76e", "#e57bff", "#81c784", "#ff8a65", "#90caf9"];
  const INTERVAL_SHORT = {
    "1m": "1分",
    "3m": "3分",
    "5m": "5分",
    "15m": "15分",
    "30m": "30分",
    "1h": "1时",
    "2h": "2时",
    "4h": "4时",
    "6h": "6时",
    "8h": "8时",
    "12h": "12时",
    "1d": "日",
    "3d": "3日",
    "1w": "周",
    "1M": "月",
  };
  const ui = {
    code: "BTCUSDT",
    name: "",
    market: { state: "open", label: "U本位 · 24小时" },
    quotes: new Map(),
    quoteUnavailable: new Set(),
    lastPrices: new Map(),
    sparks: new Map(),
    sparkRequests: new Map(),
    watch: [],
    lines: loadJson(LINES_KEY, {}),
    quoteTimer: 0,
    quoteRequest: null,
    quoteFailures: 0,
    indexTimer: 0,
    sparkTimer: 0,
    sparkDrawSeq: 0,
    intradayTimer: 0,
    intradaySeq: 0,
  };

  function checkpointDelayMs(market) {
    const raw = Number(market && market.next_checkpoint_ms);
    if (Number.isFinite(raw) && raw > 0 && raw <= 60_000) return raw;
    if (Number.isFinite(raw) && raw > 0) return Math.min(raw + 45_000, 6 * 60 * 60 * 1000);
    return 8000;
  }

  function loadJson(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (_err) {
      return fallback;
    }
  }

  function saveJson(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch (_err) {
      /* ignore */
    }
  }

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }

  const api = SM.requestJSON;

  const tone = (v) => (v > 0 ? "up" : v < 0 ? "down" : "flat");
  const sign = (v) => (v > 0 ? "+" : "");
  const fix = (v, d) => {
    if (!Number.isFinite(v)) return "--";
    const digits = d != null ? d : (Math.abs(v) >= 100 ? 2 : Math.abs(v) >= 1 ? 4 : 6);
    return v.toFixed(digits);
  };
  const pct = (v) => (Number.isFinite(v) ? `${sign(v)}${v.toFixed(2)}%` : "--");

  function big(v, unit = "") {
    if (!Number.isFinite(v) || v === 0) return "--";
    const n = Math.abs(v);
    if (window.FM && window.FM.lang === "en") {
      if (n >= 1e12) return `${(v / 1e12).toFixed(2)}T${unit}`;
      if (n >= 1e9) return `${(v / 1e9).toFixed(2)}B${unit}`;
      if (n >= 1e6) return `${(v / 1e6).toFixed(2)}M${unit}`;
      if (n >= 1e3) return `${(v / 1e3).toFixed(2)}K${unit}`;
      return `${Math.round(v)}${unit}`;
    }
    if (n >= 1e12) return `${(v / 1e12).toFixed(2)}万亿${unit}`;
    if (n >= 1e8) return `${(v / 1e8).toFixed(2)}亿${unit}`;
    if (n >= 1e4) return `${(v / 1e4).toFixed(2)}万${unit}`;
    return `${Math.round(v)}${unit}`;
  }

  const hands = (shares) => big(shares / 100, "手");

  function codeOf(symbol) {
    const text = String(symbol || "").toUpperCase();
    const match = text.match(/[A-Z0-9]+USDT/);
    return match ? match[0] : text.split(/\s+/)[0];
  }

  /* ---------- Toast 与提醒 ---------- */

  function toast(message, kind = "info", ms = 3200) {
    const box = $("toasts");
    const icons = { info: "ℹ", ok: "✓", warn: "⏰", err: "!" };
    const node = el("div", `toast ${kind}`);
    node.append(el("b", "", icons[kind] || "ℹ"), el("span", "", message));
    box.appendChild(node);
    requestAnimationFrame(() => requestAnimationFrame(() => node.classList.add("in")));
    const close = () => {
      node.classList.remove("in");
      setTimeout(() => node.remove(), 380);
    };
    node.addEventListener("click", close);
    setTimeout(close, ms);
    while (box.children.length > 5) box.firstChild.remove();
  }

  let audio = null;
  function beep() {
    try {
      audio = audio || new (window.AudioContext || window.webkitAudioContext)();
      const now = audio.currentTime;
      [0, 0.18].forEach((delay, index) => {
        const osc = audio.createOscillator();
        const gain = audio.createGain();
        osc.frequency.value = index ? 1046 : 784;
        gain.gain.setValueAtTime(0.0001, now + delay);
        gain.gain.exponentialRampToValueAtTime(0.18, now + delay + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + delay + 0.16);
        osc.connect(gain).connect(audio.destination);
        osc.start(now + delay);
        osc.stop(now + delay + 0.18);
      });
    } catch (_err) {
      /* ignore */
    }
  }

  function notify(title, body) {
    if (!("Notification" in window) || Notification.permission !== "granted") return;
    try {
      new Notification(title, { body });
    } catch (_err) {
      /* ignore */
    }
  }

  window.addEventListener("sm:error", (e) => toast(e.detail.message, "err", 5000));

  /* ---------- 时钟与市场状态 ---------- */

  const clockFmt = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    hour12: false,
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  function tickClock() {
    $("clock").textContent = `${tr("clock.prefix")} ${clockFmt.format(new Date())}`;
  }
  tickClock();
  setInterval(tickClock, 1000);

  function setMarket(market) {
    if (!market) return;
    const prev = ui.market.state;
    const changed = prev !== market.state;
    ui.market = market;
    window.__smMarket = market;
    const badge = $("market-badge");
    badge.className = `market-badge ${market.state}`;
    $("market-label").textContent = tr("market.live");
    if (changed) {
      scheduleQuotes();
      scheduleIndices();
      if (["break", "after"].includes(market.state) && ["open", "auction"].includes(prev)) {
        loadQuotes();
        loadIndices();
        if (typeof SM.loadChart === "function") SM.loadChart(false);
      }
    }
  }

  /* ---------- 指数滚动条 ---------- */

  const tickNodes = new Map();
  function renderIndices(items) {
    const track = $("ticker-track");
    if (!tickNodes.size) {
      track.innerHTML = "";
      for (let copy = 0; copy < 2; copy += 1) {
        for (const item of items) {
          const node = el("div", "tick");
          node.append(el("span", "", item.name), el("b", "num"), el("span", "num"));
          node.title = "打开这张图";
          node.addEventListener("click", () => switchSymbol(item.symbol));
          track.appendChild(node);
          if (!tickNodes.has(item.symbol)) tickNodes.set(item.symbol, []);
          tickNodes.get(item.symbol).push(node);
        }
      }
      track.style.animationDuration = `${Math.max(30, items.length * 7)}s`;
    }
    for (const item of items) {
      for (const node of tickNodes.get(item.symbol) || []) {
        const [, price, change] = node.children;
        const prev = Number(price.dataset.v);
        price.textContent = fix(item.price);
        price.dataset.v = String(item.price);
        price.className = `num ${tone(item.pct)}`;
        change.textContent = `${sign(item.change)}${fix(item.change)}  ${pct(item.pct)}`;
        change.className = `num ${tone(item.pct)}`;
        if (Number.isFinite(prev) && prev !== item.price) flash(node, item.price > prev);
      }
    }
  }

  async function loadIndices() {
    try {
      const data = await api("/api/indices");
      setMarket(data.market);
      renderIndices(data.indices || []);
    } catch (_err) {
      /* 指数是锦上添花，失败不打扰 */
    }
    scheduleIndices();
  }

  function scheduleIndices() {
    clearTimeout(ui.indexTimer);
    ui.indexTimer = setTimeout(loadIndices, checkpointDelayMs(ui.market));
  }

  function flash(node, up) {
    node.classList.remove("flash-up", "flash-down");
    void node.offsetWidth;
    node.classList.add(up ? "flash-up" : "flash-down");
  }

  /* ---------- 行情卡与详情 ---------- */

  function quoteMarket(code, quote) {
    if (ui.quoteUnavailable.has(code)) {
      return { ...quote, state: quote ? "delayed" : "offline", source: quote ? "cache" : null };
    }
    if (quote && Date.now() - Number(quote.updated_at || 0) >= Math.max(30_000, 3 * checkpointDelayMs(ui.market))) {
      return { ...quote, state: "delayed", source: "cache" };
    }
    return quote;
  }

  function renderQuote() {
    const q = ui.quotes.get(ui.code);
    const market = quoteMarket(ui.code, q);
    $("q-code").textContent = ui.code;
    $("q-name").textContent = (q && q.name) || ui.name || "—";
    const star = $("q-star");
    const watched = ui.watch.includes(ui.code);
    star.textContent = watched ? "★" : "☆";
    star.classList.toggle("on", watched);
    star.title = watched ? tr("star.remove") : tr("star.add");
    const price = $("q-price");
    const prev = price.dataset.v ? Number(price.dataset.v) : NaN;
    price.textContent = fix(q?.price);
    price.dataset.v = q ? String(q.price) : "";
    price.dataset.state = market?.state || "waiting";
    price.className = `quote-price ${tone(q?.change)}`;
    if (q && Number.isFinite(prev) && prev !== q.price && price.dataset.code === ui.code) flash(price, q.price > prev);
    price.dataset.code = ui.code;
    const chg = $("q-chg");
    chg.className = `quote-chg ${tone(q?.change)}`;
    chg.children[0].textContent = q ? `${sign(q.change)}${fix(q.change)}` : "--";
    chg.children[1].textContent = pct(q?.pct);
    const limit = $("q-limit");
    const atUp = q?.limit_up && Math.abs(q.price - q.limit_up) < 1e-6;
    const atDown = q?.limit_down && Math.abs(q.price - q.limit_down) < 1e-6;
    limit.textContent = atUp ? "涨停" : "跌停";
    limit.className = `tag-limit${atUp || atDown ? " on" : ""}${atDown ? " down-limit" : ""}`;
    document.title = q ? `${q.name} ${fix(q.price)} ${pct(q.pct)} · FirstMap` : `${ui.code} · FirstMap`;
    const feed = $("quote-feed");
    feed.dataset.state = market?.state || "waiting";
    feed.textContent = tr("feed.quote", { detail: SM.marketDataText(market) });
    renderStats(q || {});
  }

  function renderStats(q) {
    const prev = q.prev_close;
    const cell = (label, value, cls = "") => {
      const row = el("div");
      row.append(el("span", "", label), el("b", cls, value));
      return row;
    };
    const vs = (v) => (Number.isFinite(v) && prev ? tone(v - prev) : "");
    const box = $("stats");
    box.replaceChildren(
      cell(tr("stats.open"), fix(q.open), vs(q.open)),
      cell(tr("stats.high"), fix(q.high), "up"),
      cell(tr("stats.low"), fix(q.low), "down"),
      cell(tr("stats.amp"), Number.isFinite(q.amplitude) ? `${q.amplitude.toFixed(2)}%` : "--"),
      cell(tr("stats.vol"), big(q.volume)),
      cell(tr("stats.amount"), big(q.amount)),
    );
    $("q-time").textContent = tr("stats.time");
  }

  function quoteCodes() {
    const codes = new Set([ui.code, ...ui.watch]);
    for (const [code, lines] of Object.entries(ui.lines)) {
      if (lines.some((line) => line.alert)) codes.add(code);
    }
    return [...codes].filter(Boolean).slice(0, 60);
  }

  async function loadQuotes() {
    clearTimeout(ui.quoteTimer);
    const codes = quoteCodes();
    const key = codes.join(",");
    if (ui.quoteRequest?.key === key) return;
    const request = { key, controller: new AbortController() };
    ui.quoteRequest?.controller.abort();
    ui.quoteRequest = request;
    try {
      const data = await api(`/api/quote?codes=${encodeURIComponent(key)}`, { signal: request.controller.signal });
      if (ui.quoteRequest !== request) return;
      setMarket(data.market);
      const incoming = new Map((data.quotes || []).map((q) => [q.code, q]));
      ui.quoteFailures = incoming.has(ui.code) ? 0 : ui.quoteFailures + 1;
      for (const code of codes) {
        const quote = incoming.get(code);
        if (!quote) {
          ui.quoteUnavailable.add(code);
          ui.lastPrices.delete(code);
          continue;
        }
        ui.quoteUnavailable.delete(code);
        ui.quotes.set(code, quote);
        const market = quoteMarket(code, quote);
        if (market.state === "live" || market.source === "rest") checkAlerts(quote);
        else ui.lastPrices.delete(code);
      }
    } catch (_err) {
      if (ui.quoteRequest !== request) return;
      ui.quoteFailures += 1;
      for (const code of codes) {
        ui.quoteUnavailable.add(code);
        ui.lastPrices.delete(code);
      }
    } finally {
      if (ui.quoteRequest === request) {
        ui.quoteRequest = null;
        renderQuote();
        renderWatch();
        renderLines();
        scheduleQuotes();
      }
    }
  }

  function scheduleQuotes() {
    clearTimeout(ui.quoteTimer);
    const base = checkpointDelayMs(ui.market);
    const delay = ui.quoteFailures ? Math.max(base, Math.min(30_000, base * (2 ** Math.min(ui.quoteFailures, 3)))) : base;
    ui.quoteTimer = setTimeout(loadQuotes, delay);
  }

  /* ---------- 分时与迷你走势 ---------- */

  async function spark(code, force = false) {
    const cached = ui.sparks.get(code);
    if (!force && cached && Date.now() - cached.at < checkpointDelayMs(ui.market)) return cached.data;
    if (ui.sparkRequests.has(code)) return ui.sparkRequests.get(code);
    const request = fetchSpark(code, cached);
    ui.sparkRequests.set(code, request);
    try {
      return await request;
    } finally {
      ui.sparkRequests.delete(code);
    }
  }

  async function fetchSpark(code, cached) {
    try {
      const data = await api(`/api/spark?code=${encodeURIComponent(code)}`);
      ui.sparks.set(code, { at: Date.now(), data });
      return data;
    } catch (_err) {
      const data = cached?.data.p?.length
        ? { ...cached.data, market_data: { ...cached.data.market_data, source: "cache", state: "delayed" } }
        : { p: [], market_data: { state: "offline" } };
      ui.sparks.set(code, { at: Date.now(), data });
      return data;
    }
  }

  function fitCanvas(canvas) {
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth;
    const h = canvas.clientHeight;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    return { ctx, w, h };
  }

  function drawLine(canvas, prices, base, opts = {}) {
    const { ctx, w, h } = fitCanvas(canvas);
    if (!prices || prices.length < 2) {
      if (opts.empty) {
        ctx.fillStyle = "#5d6878";
        ctx.font = "11px Microsoft YaHei UI, sans-serif";
        ctx.textAlign = "center";
        ctx.fillText(opts.empty, w / 2, h / 2);
      }
      return;
    }
    const pad = opts.pad ?? 2;
    const ref = Number.isFinite(base) ? base : prices[0];
    let lo = Math.min(ref, ...prices);
    let hi = Math.max(ref, ...prices);
    if (opts.symmetric) {
      const span = Math.max(Math.abs(hi - ref), Math.abs(ref - lo), ref * 0.002);
      lo = ref - span;
      hi = ref + span;
    }
    if (hi - lo < 1e-9) {
      hi += 1;
      lo -= 1;
    }
    const total = Math.max(prices.length, opts.slots || prices.length);
    const xOf = (i) => (i / Math.max(1, total - 1)) * (w - pad * 2) + pad;
    const yOf = (v) => h - pad - ((v - lo) / (hi - lo)) * (h - pad * 2);
    const last = prices[prices.length - 1];
    const color = last >= ref ? "#26a69a" : "#ef5350";
    ctx.setLineDash([2, 3]);
    ctx.strokeStyle = "rgba(139,151,168,0.45)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(pad, yOf(ref));
    ctx.lineTo(w - pad, yOf(ref));
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.beginPath();
    prices.forEach((v, i) => (i ? ctx.lineTo(xOf(i), yOf(v)) : ctx.moveTo(xOf(i), yOf(v))));
    ctx.strokeStyle = color;
    ctx.lineWidth = opts.width || 1.2;
    ctx.lineJoin = "round";
    ctx.stroke();
    const grad = ctx.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, last >= ref ? "rgba(38,166,154,0.28)" : "rgba(239,83,80,0.28)");
    grad.addColorStop(1, "rgba(0,0,0,0)");
    ctx.lineTo(xOf(prices.length - 1), h - pad);
    ctx.lineTo(xOf(0), h - pad);
    ctx.closePath();
    ctx.fillStyle = grad;
    ctx.fill();
    if (opts.axis) {
      ctx.font = "10px Microsoft YaHei UI, sans-serif";
      ctx.fillStyle = "#8b97a8";
      ctx.textBaseline = "top";
      ctx.fillText(fix(hi), 4, 2);
      ctx.textBaseline = "bottom";
      ctx.fillText(fix(lo), 4, h - 2);
      ctx.textAlign = "right";
      ctx.textBaseline = "top";
      ctx.fillStyle = "#26a69a";
      ctx.fillText(pct(((hi - ref) / ref) * 100), w - 4, 2);
      ctx.textBaseline = "bottom";
      ctx.fillStyle = "#ef5350";
      ctx.fillText(pct(((lo - ref) / ref) * 100), w - 4, h - 2);
      ctx.textAlign = "center";
      ctx.fillStyle = "#5d6878";
      ["09:30", "11:30/13:00", "15:00"].forEach((label, i) => {
        ctx.fillText(label, [26, w / 2, w - 18][i], h - 2);
      });
    }
    if (opts.dot) {
      const x = xOf(prices.length - 1);
      const y = yOf(last);
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.arc(x, y, 2.6, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  function drawIntraday(data) {
    const code = ui.code;
    const q = ui.quotes.get(code);
    const canvas = $("intraday");
    const prices = data?.p || [];
    drawLine(canvas, prices, q ? q.prev_close : NaN, {
      symmetric: true,
      axis: false,
      dot: true,
      pad: 4,
      width: 1.4,
      slots: prices.length,
      empty: tr("path.empty"),
    });
    const note = $("intraday-note");
    const meta = data?.market_data;
    const state = meta?.state || "waiting";
    note.dataset.state = state;
    note.textContent = prices.length && state === "live" ? tr("path.note") : tr(`feed.state.${state}`);
    note.title = meta ? SM.marketDataText(meta) : "";
  }

  async function renderIntraday(force = false) {
    clearTimeout(ui.intradayTimer);
    const code = ui.code;
    const seq = ++ui.intradaySeq;
    drawIntraday(ui.sparks.get(code)?.data);
    const data = await spark(code, force);
    if (seq !== ui.intradaySeq || code !== ui.code) return;
    drawIntraday(data);
    ui.intradayTimer = setTimeout(() => renderIntraday(true), checkpointDelayMs(ui.market));
  }

  /* ---------- 自选股 ---------- */

  const WATCH_OWNER_KEY = "firstmap_watch_owner";
  let watchSeq = 0;

  function cleanWatch(list) {
    const out = [];
    const seen = new Set();
    for (const item of list || []) {
      let code = String(item || "").trim().toUpperCase().replace(/\s+/g, "");
      if (!code) continue;
      if (!code.endsWith("USDT")) code += "USDT";
      if (!/^[A-Z0-9]{2,24}$/.test(code) || seen.has(code)) continue;
      seen.add(code);
      out.push(code);
      if (out.length >= 60) break;
    }
    return out;
  }

  function saveWatch() {
    const seq = ++watchSeq;
    const symbols = ui.watch.slice();
    saveJson(WATCH_KEY, symbols);
    api("/api/watchlist", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ symbols }),
    }).then((data) => {
      if (seq !== watchSeq || !Array.isArray(data.symbols)) return;
      const next = cleanWatch(data.symbols);
      if (next.join() !== ui.watch.join()) {
        ui.watch = next;
        renderWatch(true);
      }
    }).catch(() => {
      if (seq === watchSeq) toast(tr("watch.saveFail"), "info");
    });
  }

  async function loadWatch() {
    const seq = watchSeq;
    try {
      const [me, remote] = await Promise.all([api("/api/me"), api("/api/watchlist")]);
      if (seq !== watchSeq) return;
      if (remote.saved) {
        ui.watch = cleanWatch(remote.symbols);
        if (!localStorage.getItem(WATCH_OWNER_KEY)) localStorage.setItem(WATCH_OWNER_KEY, me.email);
      } else {
        const owner = localStorage.getItem(WATCH_OWNER_KEY);
        let seed = DEFAULT_WATCH.slice();
        if (!owner || owner === me.email) {
          const local = loadJson(WATCH_KEY, null);
          if (Array.isArray(local) && local.length) seed = cleanWatch(local);
        }
        ui.watch = seed.length ? seed : DEFAULT_WATCH.slice();
        if (!owner) localStorage.setItem(WATCH_OWNER_KEY, me.email);
        saveWatch();
      }
    } catch (_err) {
      if (seq !== watchSeq) return;
      ui.watch = cleanWatch(loadJson(WATCH_KEY, DEFAULT_WATCH));
      if (!ui.watch.length) ui.watch = DEFAULT_WATCH.slice();
    }
    saveJson(WATCH_KEY, ui.watch);
    renderWatch(true);
    loadQuotes();
  }

  function toggleWatch(code = ui.code) {
    const index = ui.watch.indexOf(code);
    const q = ui.quotes.get(code);
    const name = (q && q.name) || (code === ui.code ? ui.name : code);
    if (index >= 0) {
      ui.watch.splice(index, 1);
      toast(tr("watch.removed", { name }), "info");
    } else {
      ui.watch.unshift(code);
      toast(tr("watch.added", { name }), "ok");
      const star = $("q-star");
      star.classList.remove("bump");
      void star.offsetWidth;
      star.classList.add("bump");
    }
    saveWatch();
    renderQuote();
    renderWatch(true);
    loadQuotes();
  }

  let watchKey = "";
  function renderWatch(rebuild = false) {
    const box = $("watch-list");
    $("watch-count").textContent = tr("watch.count", { n: ui.watch.length });
    const key = ui.watch.join(",");
    if (rebuild || key !== watchKey) {
      watchKey = key;
      box.innerHTML = "";
      if (!ui.watch.length) {
        box.appendChild(el("div", "empty", tr("watch.empty")));
        return;
      }
      ui.watch.forEach((code, index) => {
        const row = el("div", "watch-row");
        row.dataset.code = code;
        row.style.animationDelay = `${index * 0.03}s`;
        const name = el("div", "watch-name");
        name.append(el("b", "", code), el("span", "", code));
        const canvas = el("canvas");
        const quote = el("div", "watch-quote");
        quote.append(el("b", "num", "--"), el("span", "pill", "--"));
        const del = el("button", "watch-del", "×");
        del.type = "button";
        del.title = tr("star.remove");
        del.addEventListener("click", (e) => {
          e.stopPropagation();
          toggleWatch(code);
        });
        row.append(name, canvas, quote, del);
        row.addEventListener("click", () => switchSymbol(code));
        box.appendChild(row);
      });
      drawSparks();
    }
    for (const row of box.querySelectorAll(".watch-row")) {
      const code = row.dataset.code;
      const q = ui.quotes.get(code);
      row.classList.toggle("active", code === ui.code);
      if (!q) continue;
      row.querySelector(".watch-name b").textContent = q.name;
      const price = row.querySelector(".watch-quote b");
      const prev = Number(price.dataset.v);
      price.textContent = fix(q.price);
      price.dataset.v = String(q.price);
      price.className = `num ${tone(q.change)}`;
      if (Number.isFinite(prev) && prev !== q.price) flash(row, q.price > prev);
      const pill = row.querySelector(".pill");
      pill.textContent = pct(q.pct);
      pill.className = `pill ${tone(q.pct)}`;
    }
  }

  async function drawSparks() {
    clearTimeout(ui.sparkTimer);
    const seq = ++ui.sparkDrawSeq;
    const rows = [...$("watch-list").querySelectorAll(".watch-row")];
    for (let i = 0; i < rows.length; i += 4) {
      const batch = rows.slice(i, i + 4);
      const results = await Promise.all(batch.map((row) => spark(row.dataset.code)));
      if (seq !== ui.sparkDrawSeq) return;
      for (const [index, row] of batch.entries()) {
        const q = ui.quotes.get(row.dataset.code);
        const canvas = row.querySelector("canvas");
        if (canvas && results[index]) drawLine(canvas, results[index].p, q ? q.prev_close : NaN, { dot: true });
      }
    }
    ui.sparkTimer = setTimeout(drawSparks, Math.max(30_000, checkpointDelayMs(ui.market)));
  }

  $("q-star").addEventListener("click", () => toggleWatch());
  $("watch-sort").addEventListener("click", () => {
    ui.watch.sort((a, b) => ((ui.quotes.get(b) || {}).pct || 0) - ((ui.quotes.get(a) || {}).pct || 0));
    saveWatch();
    renderWatch(true);
    toast(tr("watch.sorted"), "ok", 1800);
  });

  function switchSymbol(code) {
    if (!code) return;
    const recent = loadJson(RECENT_KEY, []).filter((c) => c !== code);
    recent.unshift(code);
    saveJson(RECENT_KEY, recent.slice(0, 8));
    SM.setSymbol(code);
  }

  /* ---------- 价位线与预警 ---------- */

  function linesOf(code = ui.code) {
    if (!Array.isArray(ui.lines[code])) ui.lines[code] = [];
    return ui.lines[code];
  }

  function saveLines() {
    for (const [code, lines] of Object.entries(ui.lines)) {
      if (!lines.length) delete ui.lines[code];
    }
    saveJson(LINES_KEY, ui.lines);
  }

  function addLine(price) {
    const lines = linesOf();
    if (lines.length >= 12) {
      toast(tr("line.max"), "warn");
      return;
    }
    const used = new Set(lines.map((l) => l.color));
    const color = LINE_COLORS.find((c) => !used.has(c)) || LINE_COLORS[lines.length % LINE_COLORS.length];
    const span = chart.view.y1 - chart.view.y0;
    const digits = span >= 100 ? 2 : span >= 1 ? 4 : 6;
    lines.push({ id: Date.now().toString(36), price: Number(price.toFixed(digits)), color, alert: true, note: "" });
    chart.priceLines = lines;
    saveLines();
    renderLines(true);
    setDrawMode(false);
    chart.requestDraw();
    toast(tr("line.added", { price: fix(price, digits) }), "ok");
    if ("Notification" in window && Notification.permission === "default") Notification.requestPermission();
  }

  function setDrawMode(on) {
    chart.drawMode = on;
    document.body.classList.toggle("draw-on", on);
    $("tool-draw").classList.toggle("on", on);
  }

  chart.onAddLine = (price) => addLine(price);
  chart.onLinesChanged = () => {
    saveLines();
    renderLines(true);
  };
  window.addEventListener("sm:drawmode", (e) => setDrawMode(e.detail.on));
  $("tool-draw").addEventListener("click", () => setDrawMode(!chart.drawMode));
  $("line-add").addEventListener("click", () => {
    const q = ui.quotes.get(ui.code);
    const last = chart.bars[chart.bars.length - 1];
    const price = q ? q.price : last ? last.c : NaN;
    if (Number.isFinite(price)) addLine(price);
  });

  function renderLines(rebuild = false) {
    const box = $("line-list");
    const lines = linesOf();
    const q = ui.quotes.get(ui.code);
    if (rebuild || box.childElementCount !== Math.max(1, lines.length)) {
      box.innerHTML = "";
      if (!lines.length) {
        box.appendChild(el("div", "empty", tr("line.empty")));
        return;
      }
      lines
        .slice()
        .sort((a, b) => b.price - a.price)
        .forEach((line) => {
          const row = el("div", "line-row");
          row.dataset.id = line.id;
          const dot = el("i", "dot");
          dot.style.background = line.color;
          const info = el("div");
          const price = el("b", "", fix(line.price, line.price < 10 ? 3 : 2));
          const dist = el("em", "line-dist", "");
          const note = el("input");
          note.placeholder = tr("line.note");
          note.value = line.note || "";
          note.addEventListener("input", () => {
            line.note = note.value.slice(0, 12);
            saveLines();
            chart.requestDraw();
          });
          info.append(price, " ", dist, note);
          const bell = el("button", line.alert ? "on" : "", line.alert ? tr("line.on") : tr("line.off"));
          bell.type = "button";
          bell.title = tr("line.bell");
          bell.addEventListener("click", () => {
            line.alert = !line.alert;
            saveLines();
            renderLines(true);
            chart.requestDraw();
          });
          const del = el("button", "", tr("line.delete"));
          del.type = "button";
          del.addEventListener("click", () => {
            const list = linesOf();
            list.splice(list.indexOf(line), 1);
            saveLines();
            renderLines(true);
            chart.requestDraw();
          });
          row.append(dot, info, bell, del);
          box.appendChild(row);
        });
    }
    if (!q) return;
    for (const row of box.querySelectorAll(".line-row")) {
      const line = lines.find((l) => l.id === row.dataset.id);
      const dist = row.querySelector(".line-dist");
      if (!line || !dist) continue;
      const gap = ((line.price - q.price) / q.price) * 100;
      dist.textContent = tr("line.dist", { pct: pct(gap) });
    }
  }

  function checkAlerts(q) {
    const prev = ui.lastPrices.get(q.code);
    ui.lastPrices.set(q.code, q.price);
    if (!Number.isFinite(prev) || prev === q.price) return;
    const lines = ui.lines[q.code] || [];
    let hit = false;
    for (const line of lines) {
      if (!line.alert) continue;
      const crossedUp = prev < line.price && q.price >= line.price;
      const crossedDown = prev > line.price && q.price <= line.price;
      if (!crossedUp && !crossedDown) continue;
      line.alert = false;
      hit = true;
      const msg = tr("alert.cross", {
        name: q.name,
        dir: crossedUp ? tr("alert.up") : tr("alert.down"),
        note: line.note || tr("alert.note"),
        price: fix(line.price),
        now: fix(q.price),
      });
      toast(msg, "warn", 9000);
      notify(tr("alert.title"), msg);
      beep();
    }
    if (hit) {
      saveLines();
      if (q.code === ui.code) {
        renderLines(true);
        chart.requestDraw();
      }
    }
  }

  /* ---------- 周期标签 ---------- */

  function movePill(seg) {
    const pill = seg.querySelector(".seg-pill");
    const on = seg.querySelector("button.on");
    if (!pill || !on) return;
    pill.style.width = `${on.offsetWidth}px`;
    pill.style.transform = `translateX(${on.offsetLeft}px)`;
  }

  let intervalKey = "";
  function renderIntervalTabs() {
    const select = $("interval");
    const seg = $("interval-seg");
    const options = [...select.options];
    const key = options.map((o) => o.value).join(",");
    if (key !== intervalKey) {
      intervalKey = key;
      seg.querySelectorAll("button").forEach((b) => b.remove());
      options.forEach((option, index) => {
        const btn = el("button", "", intervalShort(option.value));
        btn.type = "button";
        btn.dataset.code = option.value;
        btn.title = `${option.textContent}  (${index + 1})`;
        btn.addEventListener("click", () => SM.setInterval(option.value));
        seg.appendChild(btn);
      });
    }
    seg.querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.code === select.value));
    movePill(seg);
  }

  $("interval").addEventListener("change", renderIntervalTabs);
  window.addEventListener("resize", () => {
    movePill($("interval-seg"));
    renderIntraday();
  });

  /* ---------- 搜索 ---------- */

  const search = { items: [], active: 0, timer: 0, seq: 0 };
  const input = $("symbol");
  const pop = $("search-pop");

  function highlight(text, query) {
    const frag = document.createDocumentFragment();
    const at = query ? text.toLowerCase().indexOf(query.toLowerCase()) : -1;
    if (at < 0) {
      frag.append(text);
      return frag;
    }
    frag.append(text.slice(0, at), el("mark", "", text.slice(at, at + query.length)), text.slice(at + query.length));
    return frag;
  }

  function renderSearch(query, groups) {
    pop.innerHTML = "";
    search.items = [];
    for (const [title, items] of groups) {
      if (!items.length) continue;
      pop.appendChild(el("div", "search-group", title));
      for (const item of items) {
        const index = search.items.length;
        search.items.push(item);
        const row = el("div", "search-item");
        const code = el("span", "code");
        code.appendChild(highlight(item.code, query));
        const name = el("span");
        name.appendChild(highlight(item.name || "", query));
        if (ui.watch.includes(item.code)) name.append(" ★");
        const py = el("span", "py");
        py.appendChild(highlight(item.py || "", query));
        row.append(code, name, py, el("span", `ex-tag ${item.exchange || ""}`, item.exchange || ""));
        row.addEventListener("mousedown", (e) => {
          e.preventDefault();
          pick(item);
        });
        row.addEventListener("mousemove", () => {
          if (search.active !== index) {
            search.active = index;
            markActive();
          }
        });
        pop.appendChild(row);
      }
    }
    if (!search.items.length) pop.appendChild(el("div", "search-empty", query ? tr("search.none") : tr("search.empty")));
    search.active = 0;
    markActive();
    pop.classList.add("on");
  }

  function markActive() {
    pop.querySelectorAll(".search-item").forEach((row, i) => {
      row.classList.toggle("active", i === search.active);
      if (i === search.active) row.scrollIntoView({ block: "nearest" });
    });
  }

  function quickGroups() {
    const known = (code) => {
      const q = ui.quotes.get(code);
      return { code, name: q ? q.name : code.replace(/USDT$/, ""), py: "", exchange: "USDT" };
    };
    const recent = loadJson(RECENT_KEY, []).filter((c) => c !== ui.code).slice(0, 5).map(known);
    const watch = ui.watch.filter((c) => !recent.some((r) => r.code === c)).slice(0, 8).map(known);
    return [
      [tr("search.recent"), recent],
      [tr("search.watch"), watch],
    ];
  }

  async function runSearch() {
    const query = input.value.trim();
    if (!query) {
      renderSearch("", quickGroups());
      return;
    }
    const seq = (search.seq += 1);
    try {
      const data = await api(`/api/search?q=${encodeURIComponent(query)}&limit=12`);
      if (seq !== search.seq) return;
      renderSearch(query, [[tr("search.results"), data.items || []]]);
    } catch (_err) {
      /* ignore */
    }
  }

  function pick(item) {
    pop.classList.remove("on");
    input.value = `${item.code} ${item.name || ""}`.trim();
    input.blur();
    switchSymbol(item.code);
  }

  function closeSearch() {
    pop.classList.remove("on");
    input.value = ui.name ? `${ui.code} ${ui.name}` : ui.code;
  }

  let selectOnUp = false;
  input.addEventListener("focus", () => {
    input.select();
    selectOnUp = true;
    renderSearch("", quickGroups());
  });
  input.addEventListener("mouseup", (e) => {
    if (!selectOnUp) return;
    selectOnUp = false;
    e.preventDefault();
    input.select();
  });
  input.addEventListener("input", () => {
    clearTimeout(search.timer);
    search.timer = setTimeout(runSearch, 120);
  });
  input.addEventListener("blur", () => setTimeout(closeSearch, 120));
  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!search.items.length) return;
      search.active = (search.active + (e.key === "ArrowDown" ? 1 : -1) + search.items.length) % search.items.length;
      markActive();
    } else if (e.key === "Enter") {
      e.preventDefault();
      const item = search.items[search.active];
      const raw = input.value.trim();
      if (item) pick(item);
      else if (raw) {
        const code = raw.toUpperCase().endsWith("USDT") ? raw.toUpperCase() : `${raw.toUpperCase()}USDT`;
        pick({ code, name: code.replace(/USDT$/, "") });
      }
    } else if (e.key === "Escape") {
      e.preventDefault();
      input.blur();
    }
  });

  /* ---------- 截图 ---------- */

  function screenshot() {
    const main = $("chart");
    const heat = $("heat");
    const withHeat = chart.showHeat && heat && heat.width > 0 && !$("heat-pane").hidden;
    const dpr = window.devicePixelRatio || 1;
    const gap = Math.round(8 * dpr);
    const head = Math.round(46 * dpr);
    const width = main.width + (withHeat ? gap + heat.width : 0);
    const height = head + Math.max(main.height, withHeat ? heat.height : 0);
    const out = document.createElement("canvas");
    out.width = width;
    out.height = height;
    const ctx = out.getContext("2d");
    ctx.fillStyle = "#10141c";
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(main, 0, head);
    if (withHeat) ctx.drawImage(heat, main.width + gap, head);
    ctx.scale(dpr, dpr);
    const q = ui.quotes.get(ui.code);
    const interval = $("interval");
    const label = interval.options[interval.selectedIndex] ? interval.options[interval.selectedIndex].textContent : "";
    ctx.font = "bold 17px Microsoft YaHei UI, sans-serif";
    ctx.fillStyle = "#e8edf4";
    ctx.textBaseline = "middle";
    const title = `${(q && q.name) || ui.name} ${ui.code}  ${label}`;
    ctx.fillText(title, 14, 23);
    let x = 14 + ctx.measureText(title).width + 16;
    if (q) {
      ctx.fillStyle = q.change >= 0 ? "#26a69a" : "#ef5350";
      const text = `${fix(q.price)}  ${sign(q.change)}${fix(q.change)}  ${pct(q.pct)}`;
      ctx.fillText(text, x, 23);
      x += ctx.measureText(text).width + 16;
    }
    ctx.font = "12px Microsoft YaHei UI, sans-serif";
    ctx.fillStyle = "#8b97a8";
    ctx.fillText(clockFmt.format(new Date()), x, 24);
    ctx.textAlign = "right";
    ctx.font = "bold 14px Microsoft YaHei UI, sans-serif";
    ctx.fillStyle = "#d4a017";
    ctx.fillText("FirstMap", width / dpr - 14, 23);
    ctx.globalAlpha = 0.06;
    ctx.font = "bold 64px Microsoft YaHei UI, sans-serif";
    ctx.textAlign = "center";
    ctx.fillStyle = "#ffffff";
    ctx.fillText("FirstMap", main.width / dpr / 2, head / dpr + main.height / dpr / 2);
    ctx.globalAlpha = 1;
    out.toBlob(async (blob) => {
      if (!blob) return;
      const stamp = new Date().toISOString().slice(0, 19).replace(/[-:T]/g, "");
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `FirstMap_${ui.code}_${interval.value}_${stamp}.png`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      let copied = false;
      try {
        if (navigator.clipboard && window.ClipboardItem) {
          await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
          copied = true;
        }
      } catch (_err) {
        copied = false;
      }
      toast(copied ? tr("shot.copied") : tr("shot.saved"), "ok");
    }, "image/png");
    const pane = $("main-pane");
    pane.animate([{ filter: "brightness(1.8)" }, { filter: "none" }], { duration: 380, easing: "ease-out" });
  }

  $("tool-shot").addEventListener("click", screenshot);

  /* ---------- 弹窗：数据中心 / 快捷键 ---------- */

  function openModal(id) {
    $(id).classList.add("on");
    if (id === "data-modal") loadStore();
  }

  function closeModals() {
    let closed = false;
    document.querySelectorAll(".modal-mask.on").forEach((m) => {
      m.classList.remove("on");
      closed = true;
    });
    return closed;
  }

  document.querySelectorAll(".modal-mask").forEach((mask) => {
    mask.addEventListener("mousedown", (e) => {
      if (e.target === mask) closeModals();
    });
    mask.querySelectorAll("[data-close]").forEach((btn) => btn.addEventListener("click", closeModals));
  });
  $("tool-data").addEventListener("click", () => openModal("data-modal"));
  $("tool-help").addEventListener("click", () => openModal("help-modal"));

  const syncPolls = new Map();
  let storeIntervals = [];

  async function loadStore() {
    const head = el("tr");
    head.append(el("th", "", tr("data.col")));
    $("store-head").replaceChildren(head);
    const body = $("store-body");
    body.innerHTML = "";
    const row = el("tr");
    row.append(el("td", "", tr("data.note")));
    body.appendChild(row);
    $("store-summary").textContent = tr("data.live");
  }

  async function startSync(code) {
    if (syncPolls.has(code)) return;
    try {
      const job = await api("/api/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ symbol: code }),
      });
      toast(`开始下载 ${job.code} 全部周期…`, "info");
      pollSync(job.code);
    } catch (err) {
      toast(`下载失败：${err.message}`, "err");
    }
  }

  function pollSync(code) {
    const tick = async () => {
      let job;
      try {
        job = await api(`/api/sync?symbol=${code}`);
      } catch (_err) {
        syncPolls.delete(code);
        return;
      }
      const row = document.querySelector(`#store-body tr[data-code="${code}"]`);
      if (row) {
        const progress = row.querySelector(".progress");
        progress.hidden = false;
        progress.firstChild.style.width = `${(job.done / Math.max(1, job.total)) * 100}%`;
        progress.title = job.current ? `正在下载 ${INTERVAL_SHORT[job.current] || job.current}` : "";
      }
      if (job.state === "running") {
        syncPolls.set(code, setTimeout(tick, 800));
        return;
      }
      syncPolls.delete(code);
      if (job.errors && job.errors.length) toast(`${code} 部分周期失败：${job.errors[0]}`, "warn", 6000);
      else toast(`${code} 已下载完成`, "ok");
      if ($("data-modal").classList.contains("on")) loadStore();
    };
    syncPolls.set(code, setTimeout(tick, 400));
  }

  $("store-sync").addEventListener("click", () => {
    const raw = $("store-code").value.trim();
    const code = codeOf(raw);
    if (!code) {
      toast(tr("data.needCode"), "warn");
      return;
    }
    $("store-code").value = "";
    closeModals();
    switchSymbol(code.endsWith("USDT") ? code : `${code}USDT`);
  });
  $("store-code").addEventListener("keydown", (e) => {
    if (e.key === "Enter") $("store-sync").click();
  });
  $("store-export").addEventListener("click", () => {
    toast(tr("data.noExport"), "info");
  });

  /* ---------- 侧栏、均线开关 ---------- */

  function syncSide() {
    const off = localStorage.getItem(SIDE_KEY) === "1";
    const narrow = window.matchMedia("(max-width: 1280px)").matches;
    document.body.classList.toggle("side-off", off);
    document.body.classList.toggle("side-force", !off && narrow && document.body.dataset.sideForce === "1");
    $("tool-side").classList.toggle("on", narrow ? document.body.classList.contains("side-force") : !off);
  }

  $("tool-side").addEventListener("click", () => {
    const narrow = window.matchMedia("(max-width: 1280px)").matches;
    if (narrow) {
      document.body.dataset.sideForce = document.body.dataset.sideForce === "1" ? "0" : "1";
      localStorage.setItem(SIDE_KEY, "0");
    } else {
      localStorage.setItem(SIDE_KEY, localStorage.getItem(SIDE_KEY) === "1" ? "0" : "1");
    }
    syncSide();
    setTimeout(() => {
      chart.requestDraw();
      renderIntraday();
      drawSparks();
    }, 340);
  });

  /* ---------- 快捷键 ---------- */

  function stepWatch(delta) {
    if (!ui.watch.length) return;
    const at = ui.watch.indexOf(ui.code);
    const next = ui.watch[(at + delta + ui.watch.length) % ui.watch.length];
    switchSymbol(next);
  }

  window.addEventListener(
    "keydown",
    (e) => {
      if (e.key === "Escape" && closeModals()) e.stopImmediatePropagation();
    },
    true,
  );

  window.addEventListener("keydown", (e) => {
    const typing = e.target && ["INPUT", "SELECT", "TEXTAREA"].includes(e.target.tagName);
    if (typing || e.ctrlKey || e.metaKey || e.altKey) return;
    const key = e.key;
    if (key === "/") {
      e.preventDefault();
      input.focus();
    } else if (/^[1-7]$/.test(key)) {
      const option = $("interval").options[Number(key) - 1];
      if (option) SM.setInterval(option.value);
    } else if (key === "?" ) {
      openModal("help-modal");
    } else if (key === "l" || key === "L") {
      setDrawMode(!chart.drawMode);
    } else if (key === "a" || key === "A") {
      toggleWatch();
    } else if (key === "s" || key === "S") {
      screenshot();
    } else if (key === "d" || key === "D") {
      openModal("data-modal");
    } else if (key === "p" || key === "P") {
      $("tool-side").click();
    } else if (key === "[") {
      stepWatch(-1);
    } else if (key === "]") {
      stepWatch(1);
    }
  });

  /* ---------- 跟随主图 ---------- */

  function selectQuote(code) {
    if (!code || code === ui.code) return;
    ui.code = code;
    ui.name = "";
    chart.priceLines = linesOf(code);
    renderQuote();
    renderWatch();
    renderLines(true);
    ui.quoteFailures = 0;
    loadQuotes();
    renderIntraday(true);
  }

  window.addEventListener("sm:selection", (e) => selectQuote(codeOf(e.detail.symbol)));
  window.addEventListener("sm:chart", (e) => {
    if (!e.detail.replaced) return;
    const code = codeOf(e.detail.data.symbol) || ui.code;
    selectQuote(code);
    chart.priceLines = linesOf(code);
    renderIntervalTabs();
  });

  chart.priceLines = linesOf(ui.code);
  syncSide();
  renderIntervalTabs();
  renderQuote();
  renderLines(true);
  loadIndices();
  loadWatch();
  renderIntraday(true);

  if (!localStorage.getItem(WELCOME_KEY)) {
    localStorage.setItem(WELCOME_KEY, "1");
    setTimeout(() => toast(tr("welcome"), "info", 6500), 900);
  }

  window.addEventListener("fm:lang", () => {
    intervalKey = "";
    renderIntervalTabs();
    setMarket(ui.market);
    renderQuote();
    renderWatch(true);
    renderLines(true);
    renderIntraday();
    if ($("data-modal").classList.contains("on")) loadStore();
  });
})();
