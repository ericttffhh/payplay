/**
 * Trade Journal & Behavioral Analytics View
 * Renders Equity Curve Canvas, KPI cards, Behavioral Diagnostics, and JSON Export
 */

import { formatPrice } from '../data/marketData.js';
import { ACHIEVEMENTS, loadUnlockedBadges } from './funFx.js';

function drawEquityCurve(canvas, points, initialBalance) {
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth || 600;
  const h = canvas.clientHeight || 220;
  canvas.width = Math.floor(w * dpr);
  canvas.height = Math.floor(h * dpr);
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

  ctx.fillStyle = '#0b0e11';
  ctx.fillRect(0, 0, w, h);

  const data = points.length >= 2 ? points : [{ equity: initialBalance }, { equity: initialBalance }];
  let minE = Math.min(initialBalance, ...data.map((d) => d.equity));
  let maxE = Math.max(initialBalance, ...data.map((d) => d.equity));
  const pad = Math.max((maxE - minE) * 0.18, initialBalance * 0.02);
  minE -= pad;
  maxE += pad;

  const padL = 62, padR = 16, padT = 18, padB = 24;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const toY = (v) => padT + ((maxE - v) / (maxE - minE)) * plotH;
  const toX = (i) => padL + (i / (data.length - 1)) * plotW;

  // Grid & Y labels
  ctx.strokeStyle = '#1b222c';
  ctx.font = '10.5px "SF Mono", monospace';
  ctx.fillStyle = '#7c8798';
  ctx.textAlign = 'right';
  for (let i = 0; i <= 4; i++) {
    const val = maxE - ((maxE - minE) / 4) * i;
    const y = padT + (plotH / 4) * i;
    ctx.beginPath();
    ctx.moveTo(padL, y);
    ctx.lineTo(w - padR, y);
    ctx.stroke();
    ctx.fillText(val.toFixed(0), padL - 8, y + 3.5);
  }

  // Initial balance reference line
  const baseY = toY(initialBalance);
  ctx.save();
  ctx.setLineDash([4, 4]);
  ctx.strokeStyle = 'rgba(240, 185, 11, 0.45)';
  ctx.beginPath();
  ctx.moveTo(padL, baseY);
  ctx.lineTo(w - padR, baseY);
  ctx.stroke();
  ctx.restore();

  const lastEq = data[data.length - 1].equity;
  const strokeCol = lastEq >= initialBalance ? '#0ecb81' : '#f6465d';
  const fillCol = lastEq >= initialBalance ? 'rgba(14,203,129,0.14)' : 'rgba(246,70,93,0.14)';

  // Area fill
  ctx.beginPath();
  data.forEach((pt, i) => {
    const x = toX(i), y = toY(pt.equity);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.lineTo(toX(data.length - 1), h - padB);
  ctx.lineTo(padL, h - padB);
  ctx.closePath();
  ctx.fillStyle = fillCol;
  ctx.fill();

  // Line
  ctx.beginPath();
  ctx.strokeStyle = strokeCol;
  ctx.lineWidth = 2.2;
  data.forEach((pt, i) => {
    const x = toX(i), y = toY(pt.equity);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.stroke();
}

export function renderAnalyticsView(containerEl, tradingEngine, priceMap, { onExport }) {
  const stats = tradingEngine.getAnalytics(priceMap);
  const { summary } = stats;
  const pnlCls = summary.totalPnlPct >= 0 ? 'up' : 'down';
  const unlocked = loadUnlockedBadges();

  containerEl.innerHTML = `
    <div class="section-hero">
      <div>
        <h1>📊 合約交易績效複盤與行為診斷</h1>
        <p>量化檢視你的勝率、盈虧比、回撤控制與風控紀律，找出隱性虧損習慣。</p>
      </div>
      <div style="display:flex;gap:8px">
        <button class="btn-sm btn-ghost" id="exportJournalBtn">⬇ 匯出 JSON 交易紀錄</button>
      </div>
    </div>

    <div class="kpi-grid">
      <div class="kpi-card">
        <div class="kpi-label">帳戶總權益</div>
        <div class="kpi-value mono ${pnlCls}">${summary.equity.toFixed(2)} <span style="font-size:12px">USDT</span></div>
        <div class="mono ${pnlCls}" style="font-size:11.5px;margin-top:2px">${summary.totalPnlPct >= 0 ? '+' : ''}${summary.totalPnlPct.toFixed(2)}%</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">勝率 (Win Rate)</div>
        <div class="kpi-value mono">${stats.winRate.toFixed(1)}%</div>
        <div class="muted mono" style="font-size:11.5px;margin-top:2px">${stats.winCount} 勝 / ${stats.lossCount} 負 (共 ${stats.totalTrades} 筆)</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">獲利因子 (Profit Factor)</div>
        <div class="kpi-value mono ${stats.profitFactor >= 1.2 ? 'up' : ''}">${stats.profitFactor.toFixed(2)}</div>
        <div class="muted mono" style="font-size:11.5px;margin-top:2px">平均賺虧比 ${stats.rrRatio.toFixed(2)} : 1</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">最大回撤 (Max Drawdown)</div>
        <div class="kpi-value mono ${summary.maxDrawdownPct > 15 ? 'down' : 'accent'}">-${summary.maxDrawdownPct.toFixed(2)}%</div>
        <div class="muted mono" style="font-size:11.5px;margin-top:2px">累計爆倉次數：${tradingEngine.liquidationCount}</div>
      </div>
      <div class="kpi-card">
        <div class="kpi-label">止損紀律率 / 平均槓桿</div>
        <div class="kpi-value mono">${stats.slUsagePct.toFixed(0)}% / ${stats.avgLeverage.toFixed(1)}x</div>
        <div class="muted mono" style="font-size:11.5px;margin-top:2px">累計手續費：${stats.totalFees.toFixed(2)} USDT</div>
      </div>
    </div>

    <div class="analytics-split">
      <div class="panel-card">
        <h3>
          <span>帳戶權益曲線 (Equity Curve)</span>
          <span class="muted mono" style="font-size:11.5px">初始本金 ${tradingEngine.initialBalance.toLocaleString()} USDT</span>
        </h3>
        <div class="equity-canvas-box">
          <canvas id="equityCurveCanvas"></canvas>
        </div>
        <div style="display:flex;gap:18px;margin-top:12px;font-size:12px" class="mono">
          <span>做多統計：<b>${stats.longCount} 筆</b> (<span class="${stats.longPnl >= 0 ? 'up' : 'down'}">${stats.longPnl >= 0 ? '+' : ''}${stats.longPnl.toFixed(2)} U</span>)</span>
          <span>做空統計：<b>${stats.shortCount} 筆</b> (<span class="${stats.shortPnl >= 0 ? 'up' : 'down'}">${stats.shortPnl >= 0 ? '+' : ''}${stats.shortPnl.toFixed(2)} U</span>)</span>
        </div>
      </div>

      <div class="panel-card">
        <h3>🧠 智能交易行為診斷</h3>
        <div class="diag-list">
          ${stats.diagnostics
            .map(
              (d) => `
            <div class="diag-item ${d.level}">
              <div style="font-weight:700;margin-bottom:3px">${d.title}</div>
              <div class="muted">${d.body}</div>
            </div>
          `
            )
            .join('')}
        </div>
      </div>
    </div>

    <div class="panel-card">
      <h3>
        <span>🏅 交易員榮譽成就徽章</span>
        <span class="mono accent" style="font-size:12px">已解鎖 ${unlocked.size} / ${ACHIEVEMENTS.length}</span>
      </h3>
      <div class="badges-grid">
        ${ACHIEVEMENTS.map((b) => {
          const isOn = unlocked.has(b.id);
          return `
            <div class="badge-card ${isOn ? 'unlocked' : ''}">
              <span class="badge-icon">${b.icon}</span>
              <div>
                <div style="font-weight:700;font-size:13px">${b.title} ${isOn ? '<span class="up" style="font-size:11px">✓</span>' : ''}</div>
                <div class="muted" style="font-size:11.5px">${b.desc}</div>
              </div>
            </div>
          `;
        }).join('')}
      </div>
    </div>

    <div class="panel-card">
      <h3>📜 完整歷史平倉日誌 (共 ${tradingEngine.tradeHistory.length} 筆)</h3>
      <div class="table-wrap" style="max-height:300px;overflow-y:auto">
        <table class="data-table">
          <thead>
            <tr>
              <th>平倉時間</th>
              <th>合約</th>
              <th>方向 / 槓桿</th>
              <th>開倉均價</th>
              <th>平倉均價</th>
              <th>保證金</th>
              <th>手續費</th>
              <th>淨盈虧 (ROE%)</th>
              <th>是否設止損</th>
              <th>平倉原因</th>
            </tr>
          </thead>
          <tbody>
            ${
              tradingEngine.tradeHistory.length === 0
                ? '<tr class="empty-row"><td colspan="10">目前尚未有平倉紀錄，快到「交易練習台」或「實戰劇本關卡」演練吧！</td></tr>'
                : tradingEngine.tradeHistory
                    .map((t) => {
                      const cls = t.pnl >= 0 ? 'up' : 'down';
                      return `
                        <tr class="mono">
                          <td>${new Date(t.closedAt).toLocaleTimeString('zh-TW', { hour12: false })}</td>
                          <td><b>${t.symbol}</b></td>
                          <td><span class="side-pill ${t.side}">${t.side === 'long' ? '多' : '空'} ${t.leverage}x</span></td>
                          <td>${formatPrice(t.entryPrice, t.symbol)}</td>
                          <td>${formatPrice(t.closePrice, t.symbol)}</td>
                          <td>${t.margin.toFixed(2)} U</td>
                          <td class="muted">${t.fee.toFixed(2)} U</td>
                          <td class="${cls}"><b>${t.pnl >= 0 ? '+' : ''}${t.pnl.toFixed(2)}</b> (${t.roePct >= 0 ? '+' : ''}${t.roePct.toFixed(1)}%)</td>
                          <td>${t.hadStopLoss ? '<span class="up">✓ 有</span>' : '<span class="down">✕ 無</span>'}</td>
                          <td>${t.reason}</td>
                        </tr>
                      `;
                    })
                    .join('')
            }
          </tbody>
        </table>
      </div>
    </div>
  `;

  requestAnimationFrame(() => {
    const cv = document.getElementById('equityCurveCanvas');
    if (cv) drawEquityCurve(cv, stats.equityCurve, tradingEngine.initialBalance);
  });

  document.getElementById('exportJournalBtn')?.addEventListener('click', () => onExport());
}

