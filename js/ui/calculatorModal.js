/**
 * Perpetual Futures Risk & Position Sizing Calculator Modal
 * Tabs:
 * 1. 以損定倉 (Risk-based Position Sizer) — with 1-click apply to order panel
 * 2. 強平價試算 (Liquidation Price Estimator)
 * 3. 收益與手續費試算 (Target PnL / ROE)
 */

import { estimateLiquidationPrice, TAKER_FEE } from '../engine/tradingEngine.js';

export class CalculatorModalController {
  constructor({ modalEl, bodyEl, closeBtnEl, getContext, onApplyToOrder }) {
    this.modalEl = modalEl;
    this.bodyEl = bodyEl;
    this.getContext = getContext;
    this.onApplyToOrder = onApplyToOrder;
    this.activeTab = 'sizing'; // 'sizing' | 'liq' | 'pnl'

    closeBtnEl.addEventListener('click', () => this.close());
    modalEl.addEventListener('click', (e) => {
      if (e.target === modalEl) this.close();
    });
  }

  open() {
    this.modalEl.classList.remove('hidden');
    this.render();
  }

  close() {
    this.modalEl.classList.add('hidden');
  }

  render() {
    const ctx = this.getContext();
    const curPrice = ctx.currentPrice || 94000;
    const equity = Math.round(ctx.equity || 10000);
    const defaultSl = +(curPrice * 0.98).toFixed(2);
    const defaultTp = +(curPrice * 1.04).toFixed(2);

    this.bodyEl.innerHTML = `
      <div class="calc-tabs">
        <button class="calc-tab-btn ${this.activeTab === 'sizing' ? 'active' : ''}" data-ctab="sizing">🎯 以損定倉 (推薦)</button>
        <button class="calc-tab-btn ${this.activeTab === 'liq' ? 'active' : ''}" data-ctab="liq">⚠️ 強平價計算</button>
        <button class="calc-tab-btn ${this.activeTab === 'pnl' ? 'active' : ''}" data-ctab="pnl">💰 目標盈虧試算</button>
      </div>
      <div id="calcTabContent"></div>
    `;

    this.bodyEl.querySelectorAll('.calc-tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.activeTab = btn.dataset.ctab;
        this.render();
      });
    });

    const content = document.getElementById('calcTabContent');

    if (this.activeTab === 'sizing') {
      content.innerHTML = `
        <p class="muted" style="font-size:12px;margin-bottom:10px">
          專業交易員鉄律：先找好 K 線止損位，再根據「可承受最大虧損 %」反推應投入的保證金，確保絕不重傷！
        </p>
        <div class="calc-grid">
          <div class="input-group">
            <label>帳戶總本金 (USDT)</label>
            <div class="input-box"><input type="number" id="cEq" value="${equity}" /></div>
          </div>
          <div class="input-group">
            <label>單筆最大風險 (%)</label>
            <div class="input-box"><input type="number" id="cRiskPct" value="2" step="0.5" min="0.1" max="20" /><span class="unit">%</span></div>
          </div>
          <div class="input-group">
            <label>計畫進場價 (${ctx.symbol})</label>
            <div class="input-box"><input type="number" step="any" id="cEntry" value="${curPrice}" /></div>
          </div>
          <div class="input-group">
            <label>技術止損價 (SL)</label>
            <div class="input-box"><input type="number" step="any" id="cSl" value="${defaultSl}" /></div>
          </div>
          <div class="input-group">
            <label>預計使用槓桿 (x)</label>
            <div class="input-box"><input type="number" id="cLev" value="${ctx.leverage || 10}" min="1" max="125" /><span class="unit">x</span></div>
          </div>
          <div class="input-group">
            <label>目標盈虧比 (R:R)</label>
            <div class="input-box"><input type="number" id="cRR" value="2" step="0.5" min="0.5" /><span class="unit">R</span></div>
          </div>
        </div>
        <div class="calc-result-box mono" id="sizingResult" style="margin-top:12px"></div>
        <button class="btn-sm btn-accent full-w" id="applySizingBtn" style="margin-top:10px">✨ 一鍵套用建議保證金與槓桿到下單面板</button>
      `;

      let lastCalc = null;
      const recalc = () => {
        const eq = parseFloat(document.getElementById('cEq').value) || 0;
        const riskPct = parseFloat(document.getElementById('cRiskPct').value) || 0;
        const entry = parseFloat(document.getElementById('cEntry').value) || 0;
        const sl = parseFloat(document.getElementById('cSl').value) || 0;
        const lev = Math.max(1, parseFloat(document.getElementById('cLev').value) || 1);
        const rr = Math.max(0.5, parseFloat(document.getElementById('cRR').value) || 2);

        const slDistPct = entry > 0 ? Math.abs(entry - sl) / entry : 0;
        const maxLossUsd = eq * (riskPct / 100);
        const notional = slDistPct > 0 ? maxLossUsd / slDistPct : 0;
        const reqMargin = notional / lev;
        const qty = entry > 0 ? notional / entry : 0;
        const side = sl < entry ? 'long' : 'short';
        const tpPrice = side === 'long' ? entry + Math.abs(entry - sl) * rr : entry - Math.abs(entry - sl) * rr;
        const slRoePct = slDistPct * lev * 100;
        const tpRoePct = slRoePct * rr;

        lastCalc = { margin: reqMargin, leverage: lev, slRoePct, tpRoePct };

        document.getElementById('sizingResult').innerHTML = `
          <div class="calc-res-row"><span>判斷方向 / 止損距離</span><b class="${side === 'long' ? 'up' : 'down'}">${side === 'long' ? '做多 Long' : '做空 Short'} (${(slDistPct * 100).toFixed(2)}%)</b></div>
          <div class="calc-res-row"><span>單筆最大允許虧損</span><b class="down">-${maxLossUsd.toFixed(2)} USDT</b></div>
          <div class="calc-res-row"><span>建議倉位名義價值</span><b>${notional.toFixed(2)} USDT (${qty.toFixed(4)} 顆)</b></div>
          <div class="calc-res-row"><span>建議投入保證金 (${lev}x)</span><b class="accent">${reqMargin.toFixed(2)} USDT</b></div>
          <div class="calc-res-row"><span>對應 ${rr}R 止盈參考價</span><b class="up">${tpPrice.toFixed(2)} (+${(maxLossUsd * rr).toFixed(2)} USDT)</b></div>
        `;
      };
      ['cEq', 'cRiskPct', 'cEntry', 'cSl', 'cLev', 'cRR'].forEach((id) => {
        document.getElementById(id).addEventListener('input', recalc);
      });
      recalc();

      document.getElementById('applySizingBtn').addEventListener('click', () => {
        if (lastCalc && lastCalc.margin >= 10) {
          this.onApplyToOrder({
            margin: +lastCalc.margin.toFixed(2),
            leverage: Math.min(125, Math.max(1, Math.round(lastCalc.leverage))),
            tpPct: +Math.min(500, lastCalc.tpRoePct).toFixed(1),
            slPct: +Math.min(95, lastCalc.slRoePct).toFixed(1),
          });
          this.close();
        }
      });
    } else if (this.activeTab === 'liq') {
      content.innerHTML = `
        <div class="calc-grid">
          <div class="input-group">
            <label>方向</label>
            <select id="lSide" class="symbol-select" style="width:100%">
              <option value="long">做多 (Long)</option>
              <option value="short">做空 (Short)</option>
            </select>
          </div>
          <div class="input-group">
            <label>保證金模式</label>
            <select id="lMode" class="symbol-select" style="width:100%">
              <option value="isolated">逐倉 (Isolated)</option>
              <option value="cross">全倉 (Cross)</option>
            </select>
          </div>
          <div class="input-group">
            <label>開倉價</label>
            <div class="input-box"><input type="number" step="any" id="lEntry" value="${curPrice}" /></div>
          </div>
          <div class="input-group">
            <label>槓桿倍數 (1~125x)</label>
            <div class="input-box"><input type="number" id="lLev" value="20" min="1" max="125" /></div>
          </div>
          <div class="input-group">
            <label>投入保證金 (USDT)</label>
            <div class="input-box"><input type="number" id="lMargin" value="500" /></div>
          </div>
          <div class="input-group">
            <label>錢包總餘額 (全倉用)</label>
            <div class="input-box"><input type="number" id="lWallet" value="${equity}" /></div>
          </div>
        </div>
        <div class="calc-result-box mono" id="liqResult" style="margin-top:12px"></div>
      `;

      const recalcLiq = () => {
        const side = document.getElementById('lSide').value;
        const marginMode = document.getElementById('lMode').value;
        const entryPrice = parseFloat(document.getElementById('lEntry').value) || 0;
        const leverage = Math.max(1, Math.min(125, parseFloat(document.getElementById('lLev').value) || 1));
        const margin = parseFloat(document.getElementById('lMargin').value) || 100;
        const walletBalance = parseFloat(document.getElementById('lWallet').value) || equity;

        const liq = estimateLiquidationPrice({ side, entryPrice, leverage, marginMode, walletBalance, margin });
        const distPct = entryPrice > 0 ? (Math.abs(entryPrice - liq) / entryPrice) * 100 : 0;

        document.getElementById('liqResult').innerHTML = `
          <div class="calc-res-row"><span>預估強平價格</span><b class="accent" style="font-size:16px">${liq.toFixed(2)} USDT</b></div>
          <div class="calc-res-row"><span>距離強平波動幅度</span><b class="${distPct < 3 ? 'down' : 'up'}">${distPct.toFixed(2)}%</b></div>
          <div class="calc-res-row"><span>風險提示</span><span style="font-size:12px;color:${distPct < 3 ? 'var(--down)' : 'var(--text-secondary)'}">${distPct < 3 ? '極高爆倉風險！一根 5m 插針即可清零！' : '請依然於強平價之前設定明確止損位。'}</span></div>
        `;
      };
      ['lSide', 'lMode', 'lEntry', 'lLev', 'lMargin', 'lWallet'].forEach((id) => {
        document.getElementById(id).addEventListener('input', recalcLiq);
        document.getElementById(id).addEventListener('change', recalcLiq);
      });
      recalcLiq();
    } else {
      content.innerHTML = `
        <div class="calc-grid">
          <div class="input-group">
            <label>方向</label>
            <select id="pSide" class="symbol-select" style="width:100%">
              <option value="long">做多 (Long)</option>
              <option value="short">做空 (Short)</option>
            </select>
          </div>
          <div class="input-group">
            <label>槓桿倍數</label>
            <div class="input-box"><input type="number" id="pLev" value="10" min="1" max="125" /></div>
          </div>
          <div class="input-group">
            <label>開倉價</label>
            <div class="input-box"><input type="number" step="any" id="pEntry" value="${curPrice}" /></div>
          </div>
          <div class="input-group">
            <label>目標平倉價</label>
            <div class="input-box"><input type="number" step="any" id="pExit" value="${defaultTp}" /></div>
          </div>
          <div class="input-group">
            <label>投入保證金 (USDT)</label>
            <div class="input-box"><input type="number" id="pMargin" value="500" /></div>
          </div>
        </div>
        <div class="calc-result-box mono" id="pnlResult" style="margin-top:12px"></div>
      `;

      const recalcPnl = () => {
        const side = document.getElementById('pSide').value;
        const lev = Math.max(1, parseFloat(document.getElementById('pLev').value) || 1);
        const entry = parseFloat(document.getElementById('pEntry').value) || 1;
        const exit = parseFloat(document.getElementById('pExit').value) || 1;
        const margin = parseFloat(document.getElementById('pMargin').value) || 100;
        const notional = margin * lev;
        const qty = notional / entry;
        const gross = (side === 'long' ? exit - entry : entry - exit) * qty;
        const fees = notional * TAKER_FEE * 2;
        const net = gross - fees;
        const roe = (net / margin) * 100;

        document.getElementById('pnlResult').innerHTML = `
          <div class="calc-res-row"><span>倉位名義價值</span><b>${notional.toFixed(2)} USDT</b></div>
          <div class="calc-res-row"><span>雙邊預估手續費 (Taker)</span><span class="muted">-${fees.toFixed(2)} USDT</span></div>
          <div class="calc-res-row"><span>預估淨盈虧</span><b class="${net >= 0 ? 'up' : 'down'}" style="font-size:15px">${net >= 0 ? '+' : ''}${net.toFixed(2)} USDT</b></div>
          <div class="calc-res-row"><span>預估回報率 (ROE%)</span><b class="${roe >= 0 ? 'up' : 'down'}">${roe >= 0 ? '+' : ''}${roe.toFixed(2)}%</b></div>
        `;
      };
      ['pSide', 'pLev', 'pEntry', 'pExit', 'pMargin'].forEach((id) => {
        document.getElementById(id).addEventListener('input', recalcPnl);
        document.getElementById(id).addEventListener('change', recalcPnl);
      });
      recalcPnl();
    }
  }
}

