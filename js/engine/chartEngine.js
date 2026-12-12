/**
 * High-DPI Interactive HTML5 Canvas K-Line Chart Engine
 * Features:
 * - Candlesticks + Pan/Zoom + Crosshair
 * - Main Overlays: MA(7,25,99), EMA(12,26), BOLL(20,2), Auto Pattern Badges
 * - Dynamic Sub-panes: VOL, MACD, RSI, KDJ
 * - Live Trade Lines: Entry, TP, SL, Liquidation, Pending Orders
 * - Interactive Drawing Tools: Horizontal S/R, Trendline, Fibonacci Retracement, Risk:Reward Box
 */

import { formatPrice } from '../data/marketData.js';

const COLORS = {
  bg: '#12161c',
  grid: '#1d232d',
  axisText: '#7c8798',
  up: '#0ecb81',
  down: '#f6465d',
  crosshair: 'rgba(234, 236, 239, 0.35)',
  ma7: '#f0b90b',
  ma25: '#e879f9',
  ma99: '#38bdf8',
  ema12: '#22d3ee',
  ema26: '#fb923c',
  bollBand: 'rgba(147, 197, 253, 0.72)',
  bollFill: 'rgba(59, 130, 246, 0.06)',
  macdDif: '#f0b90b',
  macdDea: '#a855f7',
  rsi6: '#f0b90b',
  rsi14: '#38bdf8',
  kdjK: '#f0b90b',
  kdjD: '#38bdf8',
  kdjJ: '#e879f9',
};

function fmtTime(ms) {
  const d = new Date(ms);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${mm}-${dd} ${hh}:${mi}`;
}

export class KlineChartEngine {
  constructor(canvas, { onHoverCandle, onDrawHint } = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.onHoverCandle = onHoverCandle || (() => {});
    this.onDrawHint = onDrawHint || (() => {});

    this.symbol = 'BTCUSDT';
    this.candles = [];
    this.indicators = null;
    this.positions = [];
    this.openOrders = [];

    // Viewport state
    this.candleSpacing = 11; // px per bar
    this.rightOffsetBars = 8; // empty padding bars to the right
    this.scrollOffset = 0; // how many bars shifted left from latest

    // Toggles
    this.overlays = { ma: true, ema: false, boll: false, patterns: true };
    this.subPanes = { vol: true, macd: true, rsi: false, kdj: false };

    // Drawing state
    this.drawTool = 'cursor'; // 'cursor' | 'hline' | 'trendline' | 'fib' | 'rr'
    this.drawings = [];
    this.pendingPoint = null;

    // Mouse interaction state
    this.mouseX = null;
    this.mouseY = null;
    this.isDragging = false;
    this.dragStartX = 0;
    this.dragStartScroll = 0;

    // Cached layout geometry for mouse mapping
    this.layout = null;

    this._bindEvents();
    this.resize();
  }

  _bindEvents() {
    window.addEventListener('resize', () => this.resize());

    this.canvas.addEventListener('mousemove', (e) => {
      const rect = this.canvas.getBoundingClientRect();
      this.mouseX = e.clientX - rect.left;
      this.mouseY = e.clientY - rect.top;

      if (this.isDragging && this.drawTool === 'cursor') {
        const dx = this.mouseX - this.dragStartX;
        const barDelta = Math.round(dx / this.candleSpacing);
        this.scrollOffset = Math.max(0, Math.min(Math.max(0, this.candles.length - 15), this.dragStartScroll + barDelta));
      }
      this.render();
    });

    this.canvas.addEventListener('mouseleave', () => {
      this.mouseX = null;
      this.mouseY = null;
      this.isDragging = false;
      this.render();
    });

    this.canvas.addEventListener('mousedown', (e) => {
      const rect = this.canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;

      if (this.drawTool === 'cursor') {
        this.isDragging = true;
        this.dragStartX = x;
        this.dragStartScroll = this.scrollOffset;
        return;
      }

      // Handle interactive drawing placement in main chart area
      const pt = this._xyToDataPoint(x, y);
      if (!pt) return;

      if (this.drawTool === 'hline') {
        this.drawings.push({ type: 'hline', price: pt.price });
        this.onDrawHint(null);
        this.render();
      } else if (this.drawTool === 'trendline' || this.drawTool === 'fib' || this.drawTool === 'rr') {
        if (!this.pendingPoint) {
          this.pendingPoint = pt;
          const labels = {
            trendline: '已設定起點 — 請點擊第二個點完成趨勢線',
            fib: '已設定波段起點 — 請點擊波段終點繪製斐波那契回撤',
            rr: '已設定進場價 — 請點擊「止損價」位置自動繪製 1:2 盈虧尺',
          };
          this.onDrawHint(labels[this.drawTool]);
        } else {
          this.drawings.push({
            type: this.drawTool,
            p1: this.pendingPoint,
            p2: pt,
          });
          this.pendingPoint = null;
          this.onDrawHint(null);
        }
        this.render();
      }
    });

    window.addEventListener('mouseup', () => {
      this.isDragging = false;
    });

    this.canvas.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const factor = e.deltaY < 0 ? 1.12 : 0.89;
        this.candleSpacing = Math.max(4, Math.min(34, this.candleSpacing * factor));
        this.render();
      },
      { passive: false }
    );

    // Mobile Touch Support: 1-finger pan / tap-draw, 2-finger pinch-to-zoom
    let touchPinchDist = null;
    let touchBaseSpacing = this.candleSpacing;
    const getPinchDist = (t1, t2) => Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);

    this.canvas.addEventListener(
      'touchstart',
      (e) => {
        const rect = this.canvas.getBoundingClientRect();
        if (e.touches.length === 2) {
          touchPinchDist = getPinchDist(e.touches[0], e.touches[1]);
          touchBaseSpacing = this.candleSpacing;
          this.isDragging = false;
          return;
        }
        if (e.touches.length === 1) {
          const x = e.touches[0].clientX - rect.left;
          const y = e.touches[0].clientY - rect.top;
          this.mouseX = x;
          this.mouseY = y;

          if (this.drawTool === 'cursor') {
            this.isDragging = true;
            this.dragStartX = x;
            this.dragStartScroll = this.scrollOffset;
          } else {
            const pt = this._xyToDataPoint(x, y);
            if (!pt) return;
            if (this.drawTool === 'hline') {
              this.drawings.push({ type: 'hline', price: pt.price });
              this.onDrawHint(null);
            } else if (!this.pendingPoint) {
              this.pendingPoint = pt;
              this.onDrawHint('已設定起點 — 請再點擊第二個點完成');
            } else {
              this.drawings.push({ type: this.drawTool, p1: this.pendingPoint, p2: pt });
              this.pendingPoint = null;
              this.onDrawHint(null);
            }
          }
          this.render();
        }
      },
      { passive: true }
    );

    this.canvas.addEventListener(
      'touchmove',
      (e) => {
        e.preventDefault();
        const rect = this.canvas.getBoundingClientRect();
        if (e.touches.length === 2 && touchPinchDist) {
          const dist = getPinchDist(e.touches[0], e.touches[1]);
          this.candleSpacing = Math.max(4, Math.min(34, touchBaseSpacing * (dist / touchPinchDist)));
          this.render();
          return;
        }
        if (e.touches.length === 1) {
          const x = e.touches[0].clientX - rect.left;
          const y = e.touches[0].clientY - rect.top;
          this.mouseX = x;
          this.mouseY = y;
          if (this.isDragging && this.drawTool === 'cursor') {
            const dx = x - this.dragStartX;
            const barDelta = Math.round(dx / this.candleSpacing);
            this.scrollOffset = Math.max(0, Math.min(Math.max(0, this.candles.length - 15), this.dragStartScroll + barDelta));
          }
          this.render();
        }
      },
      { passive: false }
    );

    this.canvas.addEventListener('touchend', () => {
      this.isDragging = false;
      touchPinchDist = null;
    });
  }

  resize() {
    const parent = this.canvas.parentElement;
    if (!parent) return;
    const w = parent.clientWidth;
    const h = parent.clientHeight;
    if (w <= 0 || h <= 0) return;
    const dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.floor(w * dpr);
    this.canvas.height = Math.floor(h * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.width = w;
    this.height = h;
    this.render();
  }

  setData({ symbol, candles, indicators, positions, openOrders }) {
    if (symbol) this.symbol = symbol;
    if (candles) this.candles = candles;
    if (indicators !== undefined) this.indicators = indicators;
    if (positions !== undefined) this.positions = positions;
    if (openOrders !== undefined) this.openOrders = openOrders;
    this.render();
  }

  setTool(tool) {
    this.drawTool = tool;
    this.pendingPoint = null;
    if (tool === 'cursor') {
      this.onDrawHint(null);
    } else {
      const hints = {
        hline: '水平支撐/阻力工具：點擊主圖任意價位放置水平線',
        trendline: '趨勢線工具：依序點擊兩個高/低點連線',
        fib: '斐波那契工具：點擊波段起點與終點自動標示 0.382 / 0.5 / 0.618',
        rr: '盈虧比尺工具：先點擊進場價，再點擊止損價（自動顯示 2R 目標位）',
      };
      this.onDrawHint(hints[tool] || null);
    }
    this.render();
  }

  clearDrawings() {
    this.drawings = [];
    this.pendingPoint = null;
    this.onDrawHint(null);
    this.render();
  }

  resetZoom() {
    this.candleSpacing = 11;
    this.scrollOffset = 0;
    this.render();
  }

  _xyToDataPoint(x, y) {
    if (!this.layout) return null;
    const { mainTop, mainHeight, plotWidth, startIdx, minP, maxP, rightIdx } = this.layout;
    if (y < mainTop || y > mainTop + mainHeight || x > plotWidth) return null;
    const price = maxP - ((y - mainTop) / mainHeight) * (maxP - minP);
    const barsFromRight = (plotWidth - x) / this.candleSpacing;
    const idx = Math.round(rightIdx - barsFromRight);
    return { idx, price };
  }

  render() {
    if (!this.width || !this.height) return;
    const ctx = this.ctx;
    const W = this.width;
    const H = this.height;

    ctx.fillStyle = COLORS.bg;
    ctx.fillRect(0, 0, W, H);

    if (!this.candles.length) return;

    const rightAxisW = 74;
    const bottomAxisH = 22;
    const plotWidth = W - rightAxisW;
    const topPad = 48; // leave space for HUD

    // Determine active sub-panes
    const activeSubs = ['vol', 'macd', 'rsi', 'kdj'].filter((k) => this.subPanes[k]);
    const subCount = activeSubs.length;
    const usableH = H - topPad - bottomAxisH;
    const subRatio = subCount === 0 ? 0 : Math.min(0.46, subCount * 0.17);
    const mainHeight = Math.max(120, Math.floor(usableH * (1 - subRatio)));
    const eachSubH = subCount > 0 ? Math.floor((usableH - mainHeight) / subCount) : 0;

    // Determine visible candle range
    const visibleBars = Math.ceil(plotWidth / this.candleSpacing);
    const total = this.candles.length;
    const rightIdx = total - 1 + this.rightOffsetBars - this.scrollOffset;
    const startIdx = Math.max(0, Math.floor(rightIdx - visibleBars));
    const endIdx = Math.min(total - 1, Math.ceil(rightIdx));

    // Calculate price min/max in visible range
    let minP = Infinity;
    let maxP = -Infinity;
    for (let i = startIdx; i <= endIdx; i++) {
      const c = this.candles[i];
      if (!c) continue;
      if (c.low < minP) minP = c.low;
      if (c.high > maxP) maxP = c.high;
      if (this.overlays.boll && this.indicators?.boll) {
        const u = this.indicators.boll.upper[i];
        const l = this.indicators.boll.lower[i];
        if (u != null && u > maxP) maxP = u;
        if (l != null && l < minP) minP = l;
      }
    }
    if (!Number.isFinite(minP) || !Number.isFinite(maxP) || maxP <= minP) {
      minP = this.candles[total - 1].close * 0.99;
      maxP = this.candles[total - 1].close * 1.01;
    }
    const padP = (maxP - minP) * 0.1;
    minP -= padP;
    maxP += padP;

    const mainTop = topPad;
    const priceToY = (p) => mainTop + ((maxP - p) / (maxP - minP)) * mainHeight;
    const idxToX = (idx) => plotWidth - (rightIdx - idx) * this.candleSpacing;

    this.layout = { mainTop, mainHeight, plotWidth, startIdx, endIdx, minP, maxP, rightIdx, rightAxisW, bottomAxisH };

    // 1. Grid lines & Right Price Axis
    this._drawMainGrid(ctx, plotWidth, rightAxisW, mainTop, mainHeight, minP, maxP);

    // 2. BOLL Overlay (behind candles)
    if (this.overlays.boll && this.indicators?.boll) {
      this._drawBoll(ctx, startIdx, endIdx, idxToX, priceToY);
    }

    // 3. Candlesticks
    const candleW = Math.max(2, Math.floor(this.candleSpacing * 0.66));
    for (let i = startIdx; i <= endIdx; i++) {
      const c = this.candles[i];
      const x = idxToX(i);
      if (x < -candleW || x > plotWidth + candleW) continue;
      const isUp = c.close >= c.open;
      const color = isUp ? COLORS.up : COLORS.down;
      const yOpen = priceToY(c.open);
      const yClose = priceToY(c.close);
      const yHigh = priceToY(c.high);
      const yLow = priceToY(c.low);

      ctx.strokeStyle = color;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(Math.round(x) + 0.5, yHigh);
      ctx.lineTo(Math.round(x) + 0.5, yLow);
      ctx.stroke();

      const bodyTop = Math.min(yOpen, yClose);
      const bodyH = Math.max(1.5, Math.abs(yClose - yOpen));
      ctx.fillStyle = color;
      ctx.fillRect(Math.round(x - candleW / 2), bodyTop, candleW, bodyH);
    }

    // 4. MA & EMA Overlays
    if (this.overlays.ma && this.indicators) {
      this._drawLineSeries(ctx, this.indicators.ma7, startIdx, endIdx, idxToX, priceToY, COLORS.ma7);
      this._drawLineSeries(ctx, this.indicators.ma25, startIdx, endIdx, idxToX, priceToY, COLORS.ma25);
      this._drawLineSeries(ctx, this.indicators.ma99, startIdx, endIdx, idxToX, priceToY, COLORS.ma99);
    }
    if (this.overlays.ema && this.indicators) {
      this._drawLineSeries(ctx, this.indicators.ema12, startIdx, endIdx, idxToX, priceToY, COLORS.ema12);
      this._drawLineSeries(ctx, this.indicators.ema26, startIdx, endIdx, idxToX, priceToY, COLORS.ema26);
    }

    // 5. Auto Pattern Annotations
    if (this.overlays.patterns && this.indicators?.patterns) {
      this._drawPatternBadges(ctx, startIdx, endIdx, idxToX, priceToY);
    }

    // 6. User Drawings (H-Line, Trendline, Fib, R:R)
    this._drawUserDrawings(ctx, idxToX, priceToY, plotWidth, rightAxisW);

    // 7. Live Position & Pending Order Lines
    this._drawPositionLines(ctx, plotWidth, rightAxisW, mainTop, mainHeight, priceToY);

    // 8. Current Price Horizontal Tag
    const lastC = this.candles[total - 1];
    const lastY = priceToY(lastC.close);
    if (lastY >= mainTop && lastY <= mainTop + mainHeight) {
      const col = lastC.close >= lastC.open ? COLORS.up : COLORS.down;
      ctx.save();
      ctx.setLineDash([3, 3]);
      ctx.strokeStyle = col;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, lastY);
      ctx.lineTo(plotWidth, lastY);
      ctx.stroke();
      ctx.restore();
      this._drawPriceTag(ctx, plotWidth, rightAxisW, lastY, formatPrice(lastC.close, this.symbol), col, '#0b0e11');
    }

    // 9. Sub-Panes (VOL, MACD, RSI, KDJ)
    let curSubTop = mainTop + mainHeight;
    for (const subKey of activeSubs) {
      this._drawSubPane(ctx, subKey, curSubTop, eachSubH, plotWidth, rightAxisW, startIdx, endIdx, idxToX, candleW);
      curSubTop += eachSubH;
    }

    // 10. Bottom Time Axis
    this._drawTimeAxis(ctx, plotWidth, H - bottomAxisH, bottomAxisH, startIdx, endIdx, idxToX);

    // 11. Right Axis Vertical Border
    ctx.strokeStyle = COLORS.grid;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(plotWidth + 0.5, 0);
    ctx.lineTo(plotWidth + 0.5, H - bottomAxisH);
    ctx.stroke();

    // 12. Crosshair + Hover HUD
    let hoverIdx = total - 1;
    if (this.mouseX != null && this.mouseY != null && this.mouseX < plotWidth && this.mouseY < H - bottomAxisH) {
      const barsFromRight = (plotWidth - this.mouseX) / this.candleSpacing;
      const idx = Math.max(0, Math.min(total - 1, Math.round(rightIdx - barsFromRight)));
      hoverIdx = idx;
      const snapX = idxToX(idx);

      ctx.save();
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = COLORS.crosshair;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(snapX + 0.5, 0);
      ctx.lineTo(snapX + 0.5, H - bottomAxisH);
      ctx.moveTo(0, this.mouseY + 0.5);
      ctx.lineTo(plotWidth, this.mouseY + 0.5);
      ctx.stroke();
      ctx.restore();

      if (this.mouseY >= mainTop && this.mouseY <= mainTop + mainHeight) {
        const hoverPrice = maxP - ((this.mouseY - mainTop) / mainHeight) * (maxP - minP);
        this._drawPriceTag(ctx, plotWidth, rightAxisW, this.mouseY, formatPrice(hoverPrice, this.symbol), '#364152', '#eaecef');
      }

      // Time tag on bottom axis
      const tStr = fmtTime(this.candles[idx].time);
      const tw = 88;
      const tx = Math.max(2, Math.min(plotWidth - tw - 2, snapX - tw / 2));
      ctx.fillStyle = '#364152';
      ctx.fillRect(tx, H - bottomAxisH + 1, tw, bottomAxisH - 2);
      ctx.fillStyle = '#eaecef';
      ctx.font = '10px "SF Mono", monospace';
      ctx.textAlign = 'center';
      ctx.fillText(tStr, tx + tw / 2, H - 7);
    }

    this.onHoverCandle(this.candles[hoverIdx], hoverIdx, this.indicators);
  }

  _drawMainGrid(ctx, plotW, axisW, top, h, minP, maxP) {
    const rows = 5;
    ctx.strokeStyle = COLORS.grid;
    ctx.lineWidth = 1;
    ctx.font = '10.5px "SF Mono", monospace';
    ctx.fillStyle = COLORS.axisText;
    ctx.textAlign = 'left';

    for (let r = 0; r <= rows; r++) {
      const y = Math.round(top + (h / rows) * r) + 0.5;
      const price = maxP - ((maxP - minP) / rows) * r;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(plotW, y);
      ctx.stroke();
      ctx.fillText(formatPrice(price, this.symbol), plotW + 6, y + 3.5);
    }
  }

  _drawLineSeries(ctx, series, startIdx, endIdx, idxToX, valToY, color, width = 1.2) {
    if (!series) return;
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath();
    let started = false;
    for (let i = startIdx; i <= endIdx; i++) {
      const v = series[i];
      if (v == null) continue;
      const x = idxToX(i);
      const y = valToY(v);
      if (!started) {
        ctx.moveTo(x, y);
        started = true;
      } else {
        ctx.lineTo(x, y);
      }
    }
    ctx.stroke();
  }

  _drawBoll(ctx, startIdx, endIdx, idxToX, priceToY) {
    const { upper, mid, lower } = this.indicators.boll;
    // Shaded channel
    ctx.beginPath();
    const ptsU = [];
    const ptsL = [];
    for (let i = startIdx; i <= endIdx; i++) {
      if (upper[i] != null && lower[i] != null) {
        ptsU.push([idxToX(i), priceToY(upper[i])]);
        ptsL.push([idxToX(i), priceToY(lower[i])]);
      }
    }
    if (ptsU.length > 1) {
      ctx.moveTo(ptsU[0][0], ptsU[0][1]);
      for (const p of ptsU) ctx.lineTo(p[0], p[1]);
      for (let i = ptsL.length - 1; i >= 0; i--) ctx.lineTo(ptsL[i][0], ptsL[i][1]);
      ctx.closePath();
      ctx.fillStyle = COLORS.bollFill;
      ctx.fill();
    }
    this._drawLineSeries(ctx, upper, startIdx, endIdx, idxToX, priceToY, COLORS.bollBand, 1);
    this._drawLineSeries(ctx, mid, startIdx, endIdx, idxToX, priceToY, '#f0b90b', 1.1);
    this._drawLineSeries(ctx, lower, startIdx, endIdx, idxToX, priceToY, COLORS.bollBand, 1);
  }

  _drawPatternBadges(ctx, startIdx, endIdx, idxToX, priceToY) {
    ctx.font = 'bold 9.5px -apple-system, sans-serif';
    ctx.textAlign = 'center';
    for (const p of this.indicators.patterns) {
      if (p.index < startIdx || p.index > endIdx) continue;
      const c = this.candles[p.index];
      const x = idxToX(p.index);
      const isBull = p.bias === 'bull';
      const isBear = p.bias === 'bear';
      const y = isBull ? priceToY(c.low) + 14 : priceToY(c.high) - 10;

      const bg = isBull ? 'rgba(14,203,129,0.22)' : isBear ? 'rgba(246,70,93,0.22)' : 'rgba(240,185,11,0.22)';
      const fg = isBull ? COLORS.up : isBear ? COLORS.down : COLORS.ma7;
      const tw = ctx.measureText(p.code).width + 8;

      ctx.fillStyle = bg;
      ctx.strokeStyle = fg;
      ctx.lineWidth = 0.8;
      ctx.beginPath();
      ctx.roundRect(x - tw / 2, y - 9, tw, 13, 3);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = fg;
      ctx.fillText(p.code, x, y + 1);
    }
  }

  _drawUserDrawings(ctx, idxToX, priceToY, plotW, axisW) {
    const allDrawings = [...this.drawings];
    // Live preview if pending second point
    if (this.pendingPoint && this.mouseX != null && this.mouseY != null) {
      const curPt = this._xyToDataPoint(this.mouseX, this.mouseY);
      if (curPt) allDrawings.push({ type: this.drawTool, p1: this.pendingPoint, p2: curPt, preview: true });
    }

    for (const d of allDrawings) {
      ctx.save();
      if (d.type === 'hline') {
        const y = priceToY(d.price);
        ctx.strokeStyle = '#f0b90b';
        ctx.lineWidth = 1.2;
        ctx.setLineDash([5, 4]);
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(plotW, y);
        ctx.stroke();
        this._drawPriceTag(ctx, plotW, axisW, y, formatPrice(d.price, this.symbol), '#f0b90b', '#0b0e11');
      } else if (d.type === 'trendline') {
        const x1 = idxToX(d.p1.idx), y1 = priceToY(d.p1.price);
        const x2 = idxToX(d.p2.idx), y2 = priceToY(d.p2.price);
        ctx.strokeStyle = '#38bdf8';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
        ctx.fillStyle = '#38bdf8';
        ctx.beginPath();
        ctx.arc(x1, y1, 3, 0, Math.PI * 2);
        ctx.arc(x2, y2, 3, 0, Math.PI * 2);
        ctx.fill();
      } else if (d.type === 'fib') {
        const x1 = Math.min(idxToX(d.p1.idx), idxToX(d.p2.idx));
        const x2 = Math.max(idxToX(d.p1.idx), idxToX(d.p2.idx), x1 + 80);
        const diff = d.p2.price - d.p1.price;
        const levels = [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1];
        const fibColors = ['#94a3b8', '#f87171', '#fbbf24', '#34d399', '#38bdf8', '#c084fc', '#94a3b8'];
        ctx.font = '10px "SF Mono", monospace';
        levels.forEach((lv, k) => {
          const p = d.p2.price - diff * lv;
          const y = priceToY(p);
          ctx.strokeStyle = fibColors[k];
          ctx.lineWidth = lv === 0.618 || lv === 0.5 ? 1.3 : 0.9;
          ctx.beginPath();
          ctx.moveTo(x1, y);
          ctx.lineTo(x2, y);
          ctx.stroke();
          ctx.fillStyle = fibColors[k];
          ctx.textAlign = 'left';
          ctx.fillText(`${(lv * 100).toFixed(1)}% (${formatPrice(p, this.symbol)})`, x1 + 4, y - 3);
        });
      } else if (d.type === 'rr') {
        // Entry = p1.price, Stop = p2.price, Auto Target 2R = p1 + 2*(p1 - p2)
        const entry = d.p1.price;
        const sl = d.p2.price;
        const risk = entry - sl;
        if (Math.abs(risk) > 0) {
          const tp = entry + risk * 2;
          const xStart = idxToX(d.p1.idx);
          const boxW = Math.max(90, Math.abs(idxToX(d.p2.idx) - xStart) + 60);
          const yEntry = priceToY(entry);
          const ySl = priceToY(sl);
          const yTp = priceToY(tp);

          // Risk zone (red)
          ctx.fillStyle = 'rgba(246, 70, 93, 0.16)';
          ctx.fillRect(xStart, Math.min(yEntry, ySl), boxW, Math.abs(ySl - yEntry));
          // Reward zone (green)
          ctx.fillStyle = 'rgba(14, 203, 129, 0.16)';
          ctx.fillRect(xStart, Math.min(yEntry, yTp), boxW, Math.abs(yTp - yEntry));

          ctx.strokeStyle = '#eaecef';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(xStart, yEntry);
          ctx.lineTo(xStart + boxW, yEntry);
          ctx.stroke();

          const slPct = (Math.abs(risk) / entry) * 100;
          ctx.font = 'bold 10px "SF Mono", monospace';
          ctx.textAlign = 'left';
          ctx.fillStyle = COLORS.up;
          ctx.fillText(`目標 2R: ${formatPrice(tp, this.symbol)} (+${(slPct * 2).toFixed(2)}%)`, xStart + 5, yTp + (risk > 0 ? 12 : -4));
          ctx.fillStyle = COLORS.down;
          ctx.fillText(`止損 1R: ${formatPrice(sl, this.symbol)} (-${slPct.toFixed(2)}%)`, xStart + 5, ySl + (risk > 0 ? -4 : 12));
        }
      }
      ctx.restore();
    }
  }

  _drawPositionLines(ctx, plotW, axisW, mainTop, mainHeight, priceToY) {
    const drawLabeledLine = (price, label, color, dash = []) => {
      if (!price) return;
      const y = priceToY(price);
      if (y < mainTop || y > mainTop + mainHeight) return;
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.2;
      ctx.setLineDash(dash);
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(plotW, y);
      ctx.stroke();
      ctx.setLineDash([]);

      ctx.font = 'bold 10px -apple-system, sans-serif';
      const tw = ctx.measureText(label).width + 12;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.roundRect(10, y - 9, tw, 17, 3);
      ctx.fill();
      ctx.fillStyle = '#0b0e11';
      ctx.textAlign = 'left';
      ctx.fillText(label, 16, y + 3);
      ctx.restore();
    };

    for (const pos of this.positions) {
      if (pos.symbol !== this.symbol) continue;
      const sideTxt = pos.side === 'long' ? '多' : '空';
      const entryCol = pos.side === 'long' ? COLORS.up : COLORS.down;
      drawLabeledLine(pos.entryPrice, `持倉${sideTxt} ${pos.leverage}x @ ${formatPrice(pos.entryPrice, this.symbol)}`, entryCol);
      if (pos.tpPrice) drawLabeledLine(pos.tpPrice, `止盈 TP ${formatPrice(pos.tpPrice, this.symbol)}`, '#34d399', [5, 3]);
      if (pos.slPrice) drawLabeledLine(pos.slPrice, `止損 SL ${formatPrice(pos.slPrice, this.symbol)}`, '#fb7185', [5, 3]);
      if (pos.liqPrice) drawLabeledLine(pos.liqPrice, `強平 LIQ ${formatPrice(pos.liqPrice, this.symbol)}`, '#f59e0b', [2, 3]);
    }

    for (const ord of this.openOrders) {
      if (ord.symbol !== this.symbol) continue;
      const p = ord.orderType === 'stop' ? ord.triggerPrice : ord.limitPrice;
      const lbl = `${ord.orderType === 'stop' ? '條件' : '限價'}${ord.side === 'long' ? '多' : '空'} @ ${formatPrice(p, this.symbol)}`;
      drawLabeledLine(p, lbl, '#60a5fa', [4, 4]);
    }
  }

  _drawSubPane(ctx, key, top, h, plotW, axisW, startIdx, endIdx, idxToX, candleW) {
    // Separator line
    ctx.strokeStyle = COLORS.grid;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, top + 0.5);
    ctx.lineTo(plotW + axisW, top + 0.5);
    ctx.stroke();

    const innerTop = top + 16;
    const innerH = Math.max(20, h - 22);

    ctx.font = '10px "SF Mono", monospace';
    ctx.textAlign = 'left';

    if (key === 'vol') {
      let maxV = 0;
      for (let i = startIdx; i <= endIdx; i++) {
        if (this.candles[i].volume > maxV) maxV = this.candles[i].volume;
      }
      if (maxV <= 0) maxV = 1;
      for (let i = startIdx; i <= endIdx; i++) {
        const c = this.candles[i];
        const x = idxToX(i);
        const bh = (c.volume / maxV) * innerH;
        ctx.fillStyle = c.close >= c.open ? 'rgba(14,203,129,0.52)' : 'rgba(246,70,93,0.52)';
        ctx.fillRect(Math.round(x - candleW / 2), innerTop + innerH - bh, candleW, Math.max(1, bh));
      }
      ctx.fillStyle = COLORS.axisText;
      ctx.fillText(`VOL (${this.candles[endIdx]?.volume.toFixed(0) ?? ''})`, 8, top + 12);
      ctx.fillText(maxV.toFixed(0), plotW + 6, innerTop + 8);
    } else if (key === 'macd' && this.indicators?.macd) {
      const { dif, dea, hist } = this.indicators.macd;
      let maxAbs = 0.0001;
      for (let i = startIdx; i <= endIdx; i++) {
        [dif[i], dea[i], hist[i]].forEach((v) => {
          if (v != null && Math.abs(v) > maxAbs) maxAbs = Math.abs(v);
        });
      }
      const valToY = (v) => innerTop + innerH / 2 - (v / maxAbs) * (innerH / 2);
      const zeroY = valToY(0);

      ctx.strokeStyle = 'rgba(255,255,255,0.08)';
      ctx.beginPath();
      ctx.moveTo(0, zeroY);
      ctx.lineTo(plotW, zeroY);
      ctx.stroke();

      for (let i = startIdx; i <= endIdx; i++) {
        const hv = hist[i];
        if (hv == null) continue;
        const x = idxToX(i);
        const y = valToY(hv);
        ctx.fillStyle = hv >= 0 ? 'rgba(14,203,129,0.65)' : 'rgba(246,70,93,0.65)';
        ctx.fillRect(Math.round(x - candleW / 2), Math.min(zeroY, y), candleW, Math.max(1, Math.abs(y - zeroY)));
      }
      this._drawLineSeries(ctx, dif, startIdx, endIdx, idxToX, valToY, COLORS.macdDif, 1.1);
      this._drawLineSeries(ctx, dea, startIdx, endIdx, idxToX, valToY, COLORS.macdDea, 1.1);

      const lastDif = dif[endIdx]?.toFixed(2) ?? '--';
      const lastDea = dea[endIdx]?.toFixed(2) ?? '--';
      ctx.fillStyle = COLORS.axisText;
      ctx.fillText(`MACD(12,26,9)  DIF:${lastDif}  DEA:${lastDea}`, 8, top + 12);
    } else if (key === 'rsi' && this.indicators) {
      const valToY = (v) => innerTop + ((100 - v) / 100) * innerH;
      // 70 / 30 guide lines
      [70, 30].forEach((lv) => {
        const y = valToY(lv);
        ctx.save();
        ctx.setLineDash([3, 3]);
        ctx.strokeStyle = 'rgba(148,163,184,0.22)';
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(plotW, y);
        ctx.stroke();
        ctx.restore();
        ctx.fillStyle = COLORS.axisText;
        ctx.fillText(String(lv), plotW + 6, y + 3);
      });
      this._drawLineSeries(ctx, this.indicators.rsi6, startIdx, endIdx, idxToX, valToY, COLORS.rsi6, 1.1);
      this._drawLineSeries(ctx, this.indicators.rsi14, startIdx, endIdx, idxToX, valToY, COLORS.rsi14, 1.2);

      ctx.fillStyle = COLORS.axisText;
      ctx.fillText(
        `RSI(6): ${this.indicators.rsi6[endIdx]?.toFixed(1) ?? '--'}  RSI(14): ${this.indicators.rsi14[endIdx]?.toFixed(1) ?? '--'}`,
        8,
        top + 12
      );
    } else if (key === 'kdj' && this.indicators?.kdj) {
      const valToY = (v) => innerTop + ((100 - Math.max(-10, Math.min(110, v))) / 120) * innerH;
      this._drawLineSeries(ctx, this.indicators.kdj.k, startIdx, endIdx, idxToX, valToY, COLORS.kdjK, 1.1);
      this._drawLineSeries(ctx, this.indicators.kdj.d, startIdx, endIdx, idxToX, valToY, COLORS.kdjD, 1.1);
      this._drawLineSeries(ctx, this.indicators.kdj.j, startIdx, endIdx, idxToX, valToY, COLORS.kdjJ, 1.1);
      ctx.fillStyle = COLORS.axisText;
      ctx.fillText(
        `KDJ(9,3,3)  K:${this.indicators.kdj.k[endIdx]?.toFixed(1) ?? '--'}  D:${this.indicators.kdj.d[endIdx]?.toFixed(1) ?? '--'}  J:${this.indicators.kdj.j[endIdx]?.toFixed(1) ?? '--'}`,
        8,
        top + 12
      );
    }
  }

  _drawTimeAxis(ctx, plotW, yTop, h, startIdx, endIdx, idxToX) {
    ctx.strokeStyle = COLORS.grid;
    ctx.beginPath();
    ctx.moveTo(0, yTop + 0.5);
    ctx.lineTo(plotW, yTop + 0.5);
    ctx.stroke();

    ctx.fillStyle = COLORS.axisText;
    ctx.font = '10px "SF Mono", monospace';
    ctx.textAlign = 'center';

    const stepBars = Math.max(4, Math.floor(95 / this.candleSpacing));
    for (let i = startIdx; i <= endIdx; i += stepBars) {
      const x = idxToX(i);
      if (x < 38 || x > plotW - 38) continue;
      ctx.fillText(fmtTime(this.candles[i].time), x, yTop + 14);
    }
  }

  _drawPriceTag(ctx, plotW, axisW, y, text, bg, fg) {
    ctx.fillStyle = bg;
    ctx.fillRect(plotW + 1, y - 9, axisW - 2, 18);
    ctx.fillStyle = fg;
    ctx.font = 'bold 10.5px "SF Mono", monospace';
    ctx.textAlign = 'left';
    ctx.fillText(text, plotW + 6, y + 3.5);
  }
}

