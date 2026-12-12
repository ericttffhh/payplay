/**
 * K-Line Academy View (with custom Canvas technical illustrations) & Interactive Quiz View
 */

import { ACADEMY_CHAPTERS, PATTERN_CATALOG, QUIZ_QUESTIONS } from '../data/academyContent.js';

function prepCanvas(canvas) {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth || 320;
  const h = canvas.clientHeight || 160;
  canvas.width = Math.floor(w * dpr);
  canvas.height = Math.floor(h * dpr);
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w, h };
}

function drawMiniCandles(canvas, candles, { highlightIdx = -1, supportLine = null, resistanceLine = null } = {}) {
  const { ctx, w, h } = prepCanvas(canvas);
  ctx.fillStyle = '#0b0e11';
  ctx.fillRect(0, 0, w, h);

  let minP = Infinity;
  let maxP = -Infinity;
  for (const c of candles) {
    if (c.l < minP) minP = c.l;
    if (c.h > maxP) maxP = c.h;
  }
  if (supportLine != null) minP = Math.min(minP, supportLine);
  if (resistanceLine != null) maxP = Math.max(maxP, resistanceLine);
  const pad = (maxP - minP) * 0.16 || 5;
  minP -= pad;
  maxP += pad;

  const padX = 28;
  const padY = 18;
  const plotW = w - padX * 2;
  const plotH = h - padY * 2;
  const toY = (p) => padY + ((maxP - p) / (maxP - minP)) * plotH;
  const step = plotW / candles.length;
  const barW = Math.min(28, Math.max(8, step * 0.44));

  // Subtle horizontal grid
  ctx.strokeStyle = '#1b222c';
  ctx.lineWidth = 1;
  for (let i = 0; i <= 3; i++) {
    const gy = padY + (plotH / 3) * i;
    ctx.beginPath();
    ctx.moveTo(padX - 10, gy);
    ctx.lineTo(w - padX + 10, gy);
    ctx.stroke();
  }

  // Optional S/R lines
  if (supportLine != null) {
    const sy = toY(supportLine);
    ctx.save();
    ctx.setLineDash([5, 4]);
    ctx.strokeStyle = '#0ecb81';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(padX - 8, sy);
    ctx.lineTo(w - padX + 8, sy);
    ctx.stroke();
    ctx.fillStyle = '#0ecb81';
    ctx.font = 'bold 10px -apple-system, sans-serif';
    ctx.fillText('支撐區 Support', padX, sy - 4);
    ctx.restore();
  }
  if (resistanceLine != null) {
    const ry = toY(resistanceLine);
    ctx.save();
    ctx.setLineDash([5, 4]);
    ctx.strokeStyle = '#f6465d';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(padX - 8, ry);
    ctx.lineTo(w - padX + 8, ry);
    ctx.stroke();
    ctx.fillStyle = '#f6465d';
    ctx.font = 'bold 10px -apple-system, sans-serif';
    ctx.fillText('阻力區 Resistance', padX, ry - 4);
    ctx.restore();
  }

  candles.forEach((c, idx) => {
    const cx = padX + step * idx + step / 2;
    const isUp = c.c >= c.o;
    const col = isUp ? '#0ecb81' : '#f6465d';

    if (idx === highlightIdx) {
      ctx.fillStyle = 'rgba(240, 185, 11, 0.14)';
      ctx.strokeStyle = 'rgba(240, 185, 11, 0.7)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.roundRect(cx - barW * 0.9, padY - 4, barW * 1.8, plotH + 8, 5);
      ctx.fill();
      ctx.stroke();
    }

    ctx.strokeStyle = col;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(cx, toY(c.h));
    ctx.lineTo(cx, toY(c.l));
    ctx.stroke();

    const y1 = toY(c.o);
    const y2 = toY(c.c);
    ctx.fillStyle = col;
    ctx.fillRect(cx - barW / 2, Math.min(y1, y2), barW, Math.max(2.5, Math.abs(y2 - y1)));
  });
}

function drawLessonDiagram(canvas, type) {
  const { ctx, w, h } = prepCanvas(canvas);
  ctx.fillStyle = '#0b0e11';
  ctx.fillRect(0, 0, w, h);

  if (type === 'anatomy') {
    // Bullish candle left, Bearish candle right with full OHLC labels
    const drawAnnotated = (cx, isBull) => {
      const col = isBull ? '#0ecb81' : '#f6465d';
      const topWick = 34;
      const bodyTop = 76;
      const bodyBot = 162;
      const botWick = 204;

      ctx.strokeStyle = col;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(cx, topWick);
      ctx.lineTo(cx, botWick);
      ctx.stroke();

      ctx.fillStyle = col;
      ctx.fillRect(cx - 24, bodyTop, 48, bodyBot - bodyTop);

      ctx.font = '11.5px -apple-system, sans-serif';
      ctx.fillStyle = '#eaecef';
      const side = isBull ? 1 : 1;
      const lx = cx + 44 * side;

      const label = (y, txt, subCol = '#8f9aa9') => {
        ctx.strokeStyle = '#334155';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(cx + 26, y);
        ctx.lineTo(lx - 4, y);
        ctx.stroke();
        ctx.fillStyle = subCol;
        ctx.fillText(txt, lx, y + 4);
      };

      label(topWick, '最高價 (High) — 上影線頂端', '#eaecef');
      label(bodyTop, isBull ? '收盤價 (Close) — 多頭勝出' : '開盤價 (Open)', col);
      label((bodyTop + bodyBot) / 2, isBull ? '陽線實體 (買盤優勢)' : '陰線實體 (賣壓主導)', '#f0b90b');
      label(bodyBot, isBull ? '開盤價 (Open)' : '收盤價 (Close) — 空頭壓制', col);
      label(botWick, '最低價 (Low) — 下影線支撐', '#eaecef');

      ctx.fillStyle = col;
      ctx.font = 'bold 13px -apple-system, sans-serif';
      ctx.fillText(isBull ? '陽線 (看漲 / Bullish)' : '陰線 (看跌 / Bearish)', cx - 55, 226);
    };

    drawAnnotated(w * 0.22, true);
    drawAnnotated(w * 0.65, false);
  } else if (type === 'volume-breakout') {
    const candles = [
      { o: 52, h: 55, l: 49, c: 51, v: 25 },
      { o: 51, h: 54, l: 48, c: 53, v: 22 },
      { o: 53, h: 55, l: 50, c: 52, v: 20 },
      { o: 52, h: 56, l: 51, c: 55, v: 28 },
      { o: 55, h: 68, l: 54, c: 67, v: 88 }, // Breakout big volume
      { o: 67, h: 70, l: 61, c: 63, v: 32 }, // Low vol pullback
      { o: 63, h: 65, l: 59, c: 61, v: 24 }, // Retest support
      { o: 61, h: 78, l: 60, c: 76, v: 95 }, // Continuation surge
      { o: 76, h: 86, l: 75, c: 84, v: 78 },
    ];
    const plotH = h * 0.65;
    const volH = h * 0.25;
    const step = (w - 60) / candles.length;
    const toY = (p) => 16 + ((92 - p) / 48) * (plotH - 20);

    // Resistance turned support line
    const resY = toY(56);
    ctx.setLineDash([5, 4]);
    ctx.strokeStyle = '#f0b90b';
    ctx.beginPath();
    ctx.moveTo(20, resY);
    ctx.lineTo(w - 20, resY);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = '#f0b90b';
    ctx.font = 'bold 11px -apple-system, sans-serif';
    ctx.fillText('關鍵阻力 → 放量突破後轉為支撐 (S/R Flip)', 26, resY - 6);

    candles.forEach((c, i) => {
      const cx = 36 + i * step + step / 2;
      const col = c.c >= c.o ? '#0ecb81' : '#f6465d';
      ctx.strokeStyle = col;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(cx, toY(c.h));
      ctx.lineTo(cx, toY(c.l));
      ctx.stroke();
      ctx.fillStyle = col;
      ctx.fillRect(cx - 10, Math.min(toY(c.o), toY(c.c)), 20, Math.max(3, Math.abs(toY(c.c) - toY(c.o))));

      // Volume bar
      const vh = (c.v / 100) * volH;
      ctx.fillStyle = c.c >= c.o ? 'rgba(14,203,129,0.55)' : 'rgba(246,70,93,0.55)';
      ctx.fillRect(cx - 10, h - 14 - vh, 20, vh);
    });
    ctx.fillStyle = '#38bdf8';
    ctx.fillText('▲ 放量突破', 36 + 4 * step - 12, h - 3);
    ctx.fillStyle = '#8f9aa9';
    ctx.fillText('縮量回踩', 36 + 6 * step - 8, h - 3);
  } else if (type === 'structure') {
    const pts = [
      [0.06, 0.78, '起點'],
      [0.18, 0.52, 'HH'],
      [0.28, 0.66, 'HL'],
      [0.42, 0.34, 'HH'],
      [0.52, 0.49, 'HL (關鍵支撐)'],
      [0.64, 0.22, '假突破掃止損'],
      [0.75, 0.64, '跌破 HL (趨勢反轉 CHoCH)'],
      [0.84, 0.46, '反抽做空點 LH'],
      [0.95, 0.82, 'LL'],
    ];
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 2.5;
    ctx.beginPath();
    pts.forEach(([px, py], i) => {
      const x = w * px, y = h * py;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    ctx.stroke();

    // Draw neckline
    ctx.setLineDash([4, 4]);
    ctx.strokeStyle = '#f6465d';
    ctx.beginPath();
    ctx.moveTo(w * 0.46, h * 0.49);
    ctx.lineTo(w * 0.94, h * 0.49);
    ctx.stroke();
    ctx.setLineDash([]);

    ctx.font = 'bold 11px -apple-system, sans-serif';
    pts.forEach(([px, py, lbl], i) => {
      const x = w * px, y = h * py;
      ctx.fillStyle = i >= 6 ? '#f6465d' : '#0ecb81';
      ctx.beginPath();
      ctx.arc(x, y, 4.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#eaecef';
      ctx.fillText(lbl, Math.min(w - 110, x - 14), py < 0.45 ? y - 10 : y + 16);
    });
  } else if (type === 'boll-trend') {
    const n = 36;
    const step = (w - 40) / n;
    const mid = [], up = [], low = [], price = [];
    for (let i = 0; i < n; i++) {
      const squeeze = i < 12 ? 12 : 12 + (i - 12) * 1.9;
      const base = i < 12 ? h * 0.65 : h * 0.65 - (i - 12) * 3.8;
      mid.push(base);
      up.push(base - squeeze);
      low.push(base + squeeze);
      const wave = i < 12 ? Math.sin(i * 1.1) * 6 : Math.sin(i * 0.65) * squeeze * 0.55 - squeeze * 0.25;
      price.push(base + wave);
    }

    // Channel fill
    ctx.beginPath();
    up.forEach((y, i) => (i === 0 ? ctx.moveTo(20 + i * step, y) : ctx.lineTo(20 + i * step, y)));
    for (let i = n - 1; i >= 0; i--) ctx.lineTo(20 + i * step, low[i]);
    ctx.closePath();
    ctx.fillStyle = 'rgba(59,130,246,0.12)';
    ctx.fill();

    const drawCurve = (arr, col, width = 1.5) => {
      ctx.strokeStyle = col;
      ctx.lineWidth = width;
      ctx.beginPath();
      arr.forEach((y, i) => (i === 0 ? ctx.moveTo(20 + i * step, y) : ctx.lineTo(20 + i * step, y)));
      ctx.stroke();
    };
    drawCurve(up, '#60a5fa', 1.2);
    drawCurve(mid, '#f0b90b', 1.4);
    drawCurve(low, '#60a5fa', 1.2);
    drawCurve(price, '#0ecb81', 2.4);

    ctx.font = 'bold 11px -apple-system, sans-serif';
    ctx.fillStyle = '#f0b90b';
    ctx.fillText('1. 縮口盤整蓄勢 (Squeeze)', 28, h * 0.45);
    ctx.fillStyle = '#0ecb81';
    ctx.fillText('2. 放量開口拉升 & 回踩中軌買點', w * 0.46, h * 0.85);
  } else if (type === 'macd-div') {
    // Top half: Price making Higher High
    const pPts = [[0.06, 0.42], [0.24, 0.22], [0.38, 0.34], [0.58, 0.14], [0.72, 0.27], [0.88, 0.45]];
    ctx.strokeStyle = '#eaecef';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    pPts.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(w * x, h * y) : ctx.lineTo(w * x, h * y)));
    ctx.stroke();
    // Divergence line on price (upward)
    ctx.strokeStyle = '#0ecb81';
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(w * 0.24, h * 0.22);
    ctx.lineTo(w * 0.58, h * 0.14);
    ctx.stroke();
    ctx.fillStyle = '#0ecb81';
    ctx.font = 'bold 11px -apple-system, sans-serif';
    ctx.fillText('價格創出新高 ↑', w * 0.36, h * 0.12);

    // Bottom half: MACD making Lower High
    const mPts = [[0.06, 0.84], [0.24, 0.58], [0.38, 0.78], [0.58, 0.67], [0.72, 0.82], [0.88, 0.93]];
    ctx.setLineDash([]);
    ctx.strokeStyle = '#f0b90b';
    ctx.lineWidth = 2;
    ctx.beginPath();
    mPts.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(w * x, h * y) : ctx.lineTo(w * x, h * y)));
    ctx.stroke();

    ctx.strokeStyle = '#f6465d';
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(w * 0.24, h * 0.58);
    ctx.lineTo(w * 0.58, h * 0.67);
    ctx.stroke();
    ctx.fillStyle = '#f6465d';
    ctx.fillText('MACD 動能高點卻降低 ↓ (頂背離警訊)', w * 0.34, h * 0.56);
    ctx.setLineDash([]);
  } else if (type === 'risk-liq') {
    const items = [
      { lev: '2x', pct: 49.5, col: '#0ecb81' },
      { lev: '5x', pct: 19.5, col: '#22c55e' },
      { lev: '10x', pct: 9.5, col: '#f0b90b' },
      { lev: '20x', pct: 4.5, col: '#fb923c' },
      { lev: '50x', pct: 1.5, col: '#f6465d' },
      { lev: '100x', pct: 0.5, col: '#ef4444' },
    ];
    const rowH = (h - 32) / items.length;
    ctx.font = 'bold 12px "SF Mono", monospace';
    items.forEach((it, i) => {
      const y = 18 + i * rowH;
      ctx.fillStyle = '#eaecef';
      ctx.fillText(`${it.lev} 槓桿`, 20, y + 16);
      const barW = Math.max(10, (it.pct / 50) * (w - 230));
      ctx.fillStyle = it.col;
      ctx.beginPath();
      ctx.roundRect(105, y + 4, barW, 18, 4);
      ctx.fill();
      ctx.fillStyle = '#eaecef';
      ctx.fillText(`反向波動約 ${it.pct}% 即強制爆倉`, 115 + barW, y + 16);
    });
  } else if (type === 'rr-math') {
    const scenarios = [
      { name: '散戶扛單型 (勝率 70% / 盈虧比 0.3)', ev: 0.7 * 0.3 - 0.3 * 1, col: '#f6465d' },
      { name: '隨機硬幣型 (勝率 50% / 盈虧比 1.0)', ev: -0.05, col: '#8f9aa9' },
      { name: '紀律順勢型 (勝率 40% / 盈虧比 2.0)', ev: 0.4 * 2 - 0.6 * 1, col: '#0ecb81' },
      { name: '專業狙擊型 (勝率 45% / 盈虧比 2.5)', ev: 0.45 * 2.5 - 0.55 * 1, col: '#38bdf8' },
    ];
    const zeroX = w * 0.44;
    ctx.strokeStyle = '#334155';
    ctx.beginPath();
    ctx.moveTo(zeroX, 16);
    ctx.lineTo(zeroX, h - 16);
    ctx.stroke();

    ctx.font = '12px -apple-system, sans-serif';
    scenarios.forEach((s, i) => {
      const y = 30 + i * 50;
      ctx.fillStyle = '#eaecef';
      ctx.fillText(s.name, 18, y);
      const barLen = s.ev * 260;
      ctx.fillStyle = s.col;
      if (barLen >= 0) ctx.fillRect(zeroX, y + 8, barLen, 16);
      else ctx.fillRect(zeroX + barLen, y + 8, -barLen, 16);
      ctx.fillStyle = s.col;
      ctx.font = 'bold 11.5px "SF Mono", monospace';
      ctx.fillText(`期望值: ${s.ev >= 0 ? '+' : ''}${s.ev.toFixed(2)}R / 筆`, zeroX + (barLen >= 0 ? barLen + 8 : 8), y + 20);
      ctx.font = '12px -apple-system, sans-serif';
    });
  }
}

export class AcademyController {
  constructor({ navEl, contentEl, progressFillEl, progressTextEl, onStartScenario }) {
    this.navEl = navEl;
    this.contentEl = contentEl;
    this.progressFillEl = progressFillEl;
    this.progressTextEl = progressTextEl;
    this.onStartScenario = onStartScenario;

    this.allLessons = ACADEMY_CHAPTERS.flatMap((c) => c.lessons.map((l) => ({ ...l, chapter: c.chapter })));
    this.currentLessonId = this.allLessons[0].id;
    this.completedIds = new Set(JSON.parse(localStorage.getItem('kpulse_completed_lessons') || '[]'));

    this.render();
  }

  _saveProgress() {
    localStorage.setItem('kpulse_completed_lessons', JSON.stringify([...this.completedIds]));
  }

  render() {
    // Update progress bar
    const total = this.allLessons.length;
    const done = this.completedIds.size;
    this.progressFillEl.style.width = `${(done / total) * 100}%`;
    this.progressTextEl.textContent = `已完成 ${done} / ${total} 堂課程`;

    // Render sidebar navigation
    this.navEl.innerHTML = ACADEMY_CHAPTERS.map(
      (ch) => `
      <div class="chapter-group">
        <div class="chapter-group-title">${ch.chapter}</div>
        ${ch.lessons
          .map(
            (l) => `
          <button class="lesson-nav-item ${l.id === this.currentLessonId ? 'active' : ''}" data-lesson="${l.id}">
            <span>${l.title}</span>
            ${this.completedIds.has(l.id) ? '<span class="lesson-done-check">✓</span>' : ''}
          </button>
        `
          )
          .join('')}
      </div>
    `
    ).join('');

    this.navEl.querySelectorAll('.lesson-nav-item').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.currentLessonId = btn.dataset.lesson;
        this.render();
      });
    });

    // Render current lesson content
    const lessonIdx = this.allLessons.findIndex((l) => l.id === this.currentLessonId);
    const lesson = this.allLessons[lessonIdx] || this.allLessons[0];
    const isDone = this.completedIds.has(lesson.id);

    const isCatalog = lesson.visualType === 'pattern-catalog';

    this.contentEl.innerHTML = `
      <div class="lesson-header">
        <div>
          <span class="lesson-tag">${lesson.chapter} · ${lesson.tag}</span>
          <h1>${lesson.title}</h1>
          <p class="lesson-summary">${lesson.summary}</p>
        </div>
        <button class="btn-sm ${isDone ? 'btn-ghost' : 'btn-accent'}" id="markLessonDoneBtn">
          ${isDone ? '✓ 已完成本課' : '標記已學會'}
        </button>
      </div>

      ${
        isCatalog
          ? `
        <div class="lesson-visual-card">
          <div class="lesson-visual-header">
            <strong>${lesson.visualCaption}</strong>
            <span class="muted">黃框處為關鍵信號 K 線</span>
          </div>
          <div class="pattern-catalog-grid">
            ${PATTERN_CATALOG.map(
              (p, i) => `
              <div class="pattern-card">
                <div class="pattern-card-top">
                  <strong>${p.name}</strong>
                  <span class="side-pill ${p.bias === 'bull' ? 'long' : p.bias === 'bear' ? 'short' : ''}">${p.biasText}</span>
                </div>
                <canvas class="pattern-mini-canvas" id="patCanvas-${i}"></canvas>
                <p style="font-size:12px;color:var(--text-secondary)">${p.desc}</p>
                <p style="font-size:11.5px;color:var(--accent)">💡 實戰要點：${p.entry}</p>
              </div>
            `
            ).join('')}
          </div>
        </div>
      `
          : `
        <div class="lesson-visual-card">
          <div class="lesson-visual-header">
            <strong>${lesson.visualCaption}</strong>
          </div>
          <div class="lesson-canvas-wrap">
            <canvas id="lessonDiagramCanvas"></canvas>
          </div>
        </div>
      `
      }

      <div class="lesson-sections">
        <div class="lesson-card tip-card">
          <h3>✅ 核心看盤與交易重點</h3>
          <ul>${lesson.keyPoints.map((pt) => `<li>${pt}</li>`).join('')}</ul>
        </div>
        <div class="lesson-card warn-card">
          <h3>⚠️ 新手最常踩的實戰陷阱</h3>
          <ul>${lesson.warnings.map((w) => `<li>${w}</li>`).join('')}</ul>
          <div style="margin-top:12px;padding-top:10px;border-top:1px solid var(--border);font-size:12.5px;color:var(--text-primary)">
            <strong>🎯 練習建議：</strong>${lesson.actionTip}
          </div>
        </div>
      </div>

      <div class="lesson-footer-actions">
        <div>
          ${lessonIdx > 0 ? `<button class="btn-sm btn-ghost" id="prevLessonBtn">← 上一堂</button>` : ''}
          ${lessonIdx < total - 1 ? `<button class="btn-sm btn-ghost" id="nextLessonBtn">下一堂 →</button>` : ''}
        </div>
        <button class="btn-sm btn-accent" id="goPracticeScenarioBtn">
          🚀 載入對應實戰關卡練習
        </button>
      </div>
    `;

    // Draw visuals on next animation frame so layout dimensions are ready
    requestAnimationFrame(() => {
      if (isCatalog) {
        PATTERN_CATALOG.forEach((p, i) => {
          const cv = document.getElementById(`patCanvas-${i}`);
          if (cv) drawMiniCandles(cv, p.candles, { highlightIdx: p.highlightIdx });
        });
      } else {
        const cv = document.getElementById('lessonDiagramCanvas');
        if (cv) drawLessonDiagram(cv, lesson.visualType);
      }
    });

    document.getElementById('markLessonDoneBtn')?.addEventListener('click', () => {
      if (this.completedIds.has(lesson.id)) this.completedIds.delete(lesson.id);
      else this.completedIds.add(lesson.id);
      this._saveProgress();
      this.render();
    });

    document.getElementById('prevLessonBtn')?.addEventListener('click', () => {
      this.currentLessonId = this.allLessons[lessonIdx - 1].id;
      this.render();
    });
    document.getElementById('nextLessonBtn')?.addEventListener('click', () => {
      this.completedIds.add(lesson.id);
      this._saveProgress();
      this.currentLessonId = this.allLessons[lessonIdx + 1].id;
      this.render();
    });
    document.getElementById('goPracticeScenarioBtn')?.addEventListener('click', () => {
      this.onStartScenario(lesson.practiceScenarioId);
    });
  }
}

export class QuizController {
  constructor(containerEl) {
    this.containerEl = containerEl;
    const saved = JSON.parse(localStorage.getItem('kpulse_quiz_stats') || '{}');
    this.score = saved.score || 0;
    this.answered = saved.answered || 0;
    this.streak = saved.streak || 0;
    this.currentIdx = 0;
    this.selectedOpt = null;
    this.render();
  }

  _save() {
    localStorage.setItem('kpulse_quiz_stats', JSON.stringify({ score: this.score, answered: this.answered, streak: this.streak }));
  }

  _getRank() {
    if (this.score >= 120) return '🏆 傳奇操盤手';
    if (this.score >= 70) return '🥇 黃金交易員';
    if (this.score >= 30) return '🥈 白銀看盤師';
    return '🥉 青銅見習生';
  }

  render() {
    const q = QUIZ_QUESTIONS[this.currentIdx];
    const isAnswered = this.selectedOpt !== null;

    this.containerEl.innerHTML = `
      <div class="quiz-header-bar">
        <div>
          <h2 style="font-size:17px">🎯 K 線形態與合約風控實戰測驗</h2>
          <span class="muted">透過真實感 K 線結構圖強化盤感，答對每題獲得 +10 積分</span>
        </div>
        <div class="quiz-stats-group mono">
          <span>段位：<b class="accent">${this._getRank()}</b></span>
          <span>積分：<b>${this.score}</b></span>
          <span>連勝：<b class="up">${this.streak} 🔥</b></span>
          <span>題號：<b>${this.currentIdx + 1} / ${QUIZ_QUESTIONS.length}</b></span>
        </div>
      </div>

      <div class="quiz-card">
        <div style="font-size:15px;font-weight:700">${q.title}</div>
        <div class="quiz-chart-box">
          <canvas id="quizCanvas"></canvas>
        </div>

        <div class="quiz-options">
          ${q.options
            .map((opt, idx) => {
              let cls = '';
              if (isAnswered) {
                if (idx === q.correctIdx) cls = 'correct';
                else if (idx === this.selectedOpt) cls = 'wrong';
              }
              return `<button class="quiz-opt-btn ${cls}" data-opt="${idx}" ${isAnswered ? 'disabled' : ''}>
                ${String.fromCharCode(65 + idx)}. ${opt}
              </button>`;
            })
            .join('')}
        </div>

        ${
          isAnswered
            ? `
          <div class="quiz-explanation">
            <div style="font-weight:700;margin-bottom:4px;color:${this.selectedOpt === q.correctIdx ? 'var(--up)' : 'var(--down)'}">
              ${this.selectedOpt === q.correctIdx ? '✅ 回答正確！(+10 積分)' : '❌ 回答錯誤，來看看解析：'}
            </div>
            <div>${q.explanation}</div>
            <div style="margin-top:12px;display:flex;justify-content:flex-end">
              <button class="btn-sm btn-accent" id="quizNextBtn">
                ${this.currentIdx < QUIZ_QUESTIONS.length - 1 ? '下一題 →' : '重新開始新一輪測驗 ↺'}
              </button>
            </div>
          </div>
        `
            : ''
        }
      </div>
    `;

    requestAnimationFrame(() => {
      const cv = document.getElementById('quizCanvas');
      if (cv) {
        drawMiniCandles(cv, q.candles, {
          highlightIdx: q.highlightIdx,
          supportLine: q.supportLine ?? null,
          resistanceLine: q.resistanceLine ?? null,
        });
      }
    });

    this.containerEl.querySelectorAll('.quiz-opt-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (this.selectedOpt !== null) return;
        const optIdx = Number(btn.dataset.opt);
        this.selectedOpt = optIdx;
        this.answered++;
        if (optIdx === q.correctIdx) {
          this.score += 10;
          this.streak++;
        } else {
          this.streak = 0;
        }
        this._save();
        this.render();
      });
    });

    document.getElementById('quizNextBtn')?.addEventListener('click', () => {
      this.currentIdx = (this.currentIdx + 1) % QUIZ_QUESTIONS.length;
      this.selectedOpt = null;
      this.render();
    });
  }
}

