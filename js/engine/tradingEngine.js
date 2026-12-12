/**
 * Perpetual Futures Trading Engine
 * - Supports Cross & Isolated margin modes
 * - Dynamic Leverage (1x - 125x) with realistic Maintenance Margin Rate (MMR)
 * - Market / Limit / Stop-Trigger orders with Maker (0.02%) & Taker (0.05%) fees
 * - Automatic TP / SL & Liquidation triggers evaluated against candle High/Low
 * - Equity Curve tracking, Trade Journal & Behavioral Diagnostics
 */

export const TAKER_FEE = 0.0005; // 0.05%
export const MAKER_FEE = 0.0002; // 0.02%

export function getMaintenanceMarginRate(leverage) {
  if (leverage <= 10) return 0.004;
  if (leverage <= 25) return 0.005;
  if (leverage <= 50) return 0.0065;
  if (leverage <= 100) return 0.01;
  return 0.015;
}

export function estimateLiquidationPrice({ side, entryPrice, leverage, marginMode = 'isolated', walletBalance = 10000, margin = 500 }) {
  const mmr = getMaintenanceMarginRate(leverage);
  if (!entryPrice || entryPrice <= 0) return 0;
  const notional = margin * leverage;
  const effectiveMargin = marginMode === 'cross' ? Math.max(margin, walletBalance) : margin;
  const qty = notional / entryPrice;
  const maintMargin = notional * mmr;

  if (side === 'long') {
    const liq = entryPrice - (effectiveMargin - maintMargin) / qty;
    return Math.max(0.01, liq);
  } else {
    const liq = entryPrice + (effectiveMargin - maintMargin) / qty;
    return liq;
  }
}

export class TradingEngine {
  constructor(initialBalance = 10000) {
    this.initialBalance = initialBalance;
    this.reset(initialBalance);
  }

  reset(initialBalance = 10000) {
    this.initialBalance = initialBalance;
    this.walletBalance = initialBalance; // Realized cash balance (excluding unrealized PnL, excluding locked margin? We'll track walletBalance as total realized balance and lockedMargin separately!)
    this.positions = []; // Open positions
    this.openOrders = []; // Pending limit / stop orders
    this.tradeHistory = []; // Closed trade journal
    this.equityCurve = [{ time: Date.now(), equity: initialBalance }];
    this.peakEquity = initialBalance;
    this.maxDrawdownPct = 0;
    this.liquidationCount = 0;
    this.nextId = 1;
  }

  serialize() {
    return {
      initialBalance: this.initialBalance,
      walletBalance: this.walletBalance,
      positions: this.positions,
      openOrders: this.openOrders,
      tradeHistory: this.tradeHistory,
      equityCurve: this.equityCurve.slice(-200),
      peakEquity: this.peakEquity,
      maxDrawdownPct: this.maxDrawdownPct,
      liquidationCount: this.liquidationCount,
      nextId: this.nextId,
    };
  }

  deserialize(data) {
    if (!data || typeof data.walletBalance !== 'number') return;
    this.initialBalance = data.initialBalance ?? 10000;
    this.walletBalance = data.walletBalance;
    this.positions = Array.isArray(data.positions) ? data.positions : [];
    this.openOrders = Array.isArray(data.openOrders) ? data.openOrders : [];
    this.tradeHistory = Array.isArray(data.tradeHistory) ? data.tradeHistory : [];
    this.equityCurve = Array.isArray(data.equityCurve) && data.equityCurve.length
      ? data.equityCurve
      : [{ time: Date.now(), equity: this.walletBalance }];
    this.peakEquity = data.peakEquity ?? this.initialBalance;
    this.maxDrawdownPct = data.maxDrawdownPct ?? 0;
    this.liquidationCount = data.liquidationCount ?? 0;
    this.nextId = data.nextId ?? 1;
  }

  getUsedMargin() {
    const posMargin = this.positions.reduce((s, p) => s + p.margin, 0);
    const ordMargin = this.openOrders.reduce((s, o) => s + o.margin, 0);
    return posMargin + ordMargin;
  }

  getAvailableBalance(priceMap = {}) {
    // Available = walletBalance - locked margins + min(0, cross unrealized PnL)
    let crossUnrealized = 0;
    for (const p of this.positions) {
      if (p.marginMode === 'cross') {
        const mark = priceMap[p.symbol] ?? p.entryPrice;
        crossUnrealized += this.calcUnrealizedPnl(p, mark);
      }
    }
    return Math.max(0, this.walletBalance - this.getUsedMargin() + Math.min(0, crossUnrealized));
  }

  calcUnrealizedPnl(pos, markPrice) {
    if (!pos || !markPrice) return 0;
    const diff = pos.side === 'long' ? markPrice - pos.entryPrice : pos.entryPrice - markPrice;
    return diff * pos.qty;
  }

  getAccountSummary(priceMap = {}) {
    let unrealizedPnl = 0;
    let totalMaintMargin = 0;
    for (const p of this.positions) {
      const mark = priceMap[p.symbol] ?? p.entryPrice;
      unrealizedPnl += this.calcUnrealizedPnl(p, mark);
      totalMaintMargin += p.qty * mark * getMaintenanceMarginRate(p.leverage);
    }
    const equity = Math.max(0, this.walletBalance + unrealizedPnl);
    const usedMargin = this.getUsedMargin();
    const available = this.getAvailableBalance(priceMap);
    const totalPnlPct = ((equity - this.initialBalance) / this.initialBalance) * 100;
    const marginRatio = equity > 0 ? (totalMaintMargin / equity) * 100 : 0;

    if (equity > this.peakEquity) this.peakEquity = equity;
    const ddPct = this.peakEquity > 0 ? ((this.peakEquity - equity) / this.peakEquity) * 100 : 0;
    if (ddPct > this.maxDrawdownPct) this.maxDrawdownPct = ddPct;

    return {
      walletBalance: this.walletBalance,
      unrealizedPnl,
      equity,
      usedMargin,
      available,
      totalPnlPct,
      marginRatio,
      maxDrawdownPct: this.maxDrawdownPct,
    };
  }

  /**
   * Place Market / Limit / Stop order
   */
  placeOrder({
    symbol,
    side, // 'long' | 'short'
    orderType, // 'market' | 'limit' | 'stop'
    margin, // USDT initial margin
    leverage,
    marginMode = 'isolated',
    limitPrice = null,
    triggerPrice = null,
    tpPrice = null,
    slPrice = null,
    currentPrice,
    candleTime = Date.now(),
  }) {
    const avail = this.getAvailableBalance({ [symbol]: currentPrice });
    if (!margin || margin < 10) {
      return { ok: false, error: '最低投入保證金需大於 10 USDT' };
    }
    if (margin > avail + 0.01) {
      return { ok: false, error: `可用保證金不足（目前可用 ${avail.toFixed(2)} USDT）` };
    }
    if (leverage < 1 || leverage > 125) {
      return { ok: false, error: '槓桿倍數須介於 1x ~ 125x' };
    }

    if (orderType === 'market') {
      // Tiny realistic slippage (0.01%)
      const slip = side === 'long' ? 1.0001 : 0.9999;
      const fillPrice = currentPrice * slip;
      return this._executeFill({
        symbol,
        side,
        fillPrice,
        margin,
        leverage,
        marginMode,
        tpPrice,
        slPrice,
        isMaker: false,
        time: candleTime,
      });
    }

    if (orderType === 'limit') {
      if (!limitPrice || limitPrice <= 0) return { ok: false, error: '請輸入有效委託價格' };
      // If limit price is immediately marketable, fill immediately as taker
      const immediatelyCrosses =
        (side === 'long' && limitPrice >= currentPrice) ||
        (side === 'short' && limitPrice <= currentPrice);
      if (immediatelyCrosses) {
        return this._executeFill({
          symbol,
          side,
          fillPrice: currentPrice,
          margin,
          leverage,
          marginMode,
          tpPrice,
          slPrice,
          isMaker: false,
          time: candleTime,
        });
      }
      const order = {
        id: `ORD-${this.nextId++}`,
        symbol,
        side,
        orderType: 'limit',
        margin,
        leverage,
        marginMode,
        limitPrice,
        triggerPrice: null,
        tpPrice,
        slPrice,
        qty: (margin * leverage) / limitPrice,
        createdAt: candleTime,
      };
      this.openOrders.push(order);
      return { ok: true, pending: true, order, message: `限價${side === 'long' ? '開多' : '開空'}掛單成功 @ ${limitPrice}` };
    }

    if (orderType === 'stop') {
      if (!triggerPrice || triggerPrice <= 0) return { ok: false, error: '請輸入有效觸發價格' };
      const execPrice = limitPrice && limitPrice > 0 ? limitPrice : triggerPrice;
      const triggerDir = triggerPrice >= currentPrice ? 'above' : 'below';
      const order = {
        id: `ORD-${this.nextId++}`,
        symbol,
        side,
        orderType: 'stop',
        margin,
        leverage,
        marginMode,
        limitPrice: execPrice,
        triggerPrice,
        triggerDir,
        tpPrice,
        slPrice,
        qty: (margin * leverage) / execPrice,
        createdAt: candleTime,
      };
      this.openOrders.push(order);
      return { ok: true, pending: true, order, message: `條件單已建立，觸發價 ${triggerPrice}` };
    }

    return { ok: false, error: '不支援的委託類型' };
  }

  _executeFill({ symbol, side, fillPrice, margin, leverage, marginMode, tpPrice, slPrice, isMaker, time }) {
    const notional = margin * leverage;
    const qty = notional / fillPrice;
    const fee = notional * (isMaker ? MAKER_FEE : TAKER_FEE);
    this.walletBalance -= fee;

    // Check if an existing position in same symbol & same side exists -> merge (average entry)
    const existing = this.positions.find((p) => p.symbol === symbol && p.side === side && p.marginMode === marginMode);
    if (existing) {
      const totalQty = existing.qty + qty;
      const avgEntry = (existing.entryPrice * existing.qty + fillPrice * qty) / totalQty;
      existing.qty = totalQty;
      existing.entryPrice = avgEntry;
      existing.margin += margin;
      existing.leverage = Math.round((totalQty * avgEntry) / existing.margin);
      existing.openFee += fee;
      existing.guardCandleTime = time;
      if (tpPrice) existing.tpPrice = tpPrice;
      if (slPrice) {
        existing.slPrice = slPrice;
        existing.hadStopLoss = true;
      }
      existing.liqPrice = estimateLiquidationPrice({
        side: existing.side,
        entryPrice: existing.entryPrice,
        leverage: existing.leverage,
        marginMode: existing.marginMode,
        walletBalance: this.walletBalance,
        margin: existing.margin,
      });
      this._recordEquityPoint(time, { [symbol]: fillPrice });
      return { ok: true, position: existing, message: `加倉成功！最新開倉均價 ${avgEntry.toFixed(2)}` };
    }

    const liqPrice = estimateLiquidationPrice({
      side,
      entryPrice: fillPrice,
      leverage,
      marginMode,
      walletBalance: this.walletBalance,
      margin,
    });

    const pos = {
      id: `POS-${this.nextId++}`,
      symbol,
      side,
      marginMode,
      leverage,
      margin,
      qty,
      entryPrice: fillPrice,
      liqPrice,
      tpPrice: tpPrice || null,
      slPrice: slPrice || null,
      hadStopLoss: Boolean(slPrice),
      openFee: fee,
      openedAt: time,
      guardCandleTime: time,
    };

    this.positions.push(pos);
    this._recordEquityPoint(time, { [symbol]: fillPrice });
    return {
      ok: true,
      position: pos,
      message: `${side === 'long' ? '開多' : '開空'}成交 ${symbol} (${leverage}x) @ ${fillPrice.toFixed(2)}`,
    };
  }

  cancelOrder(orderId) {
    const idx = this.openOrders.findIndex((o) => o.id === orderId);
    if (idx === -1) return false;
    this.openOrders.splice(idx, 1);
    return true;
  }

  updatePositionTpSl(posId, tpPrice, slPrice) {
    const pos = this.positions.find((p) => p.id === posId);
    if (!pos) return false;
    pos.tpPrice = tpPrice && tpPrice > 0 ? tpPrice : null;
    pos.slPrice = slPrice && slPrice > 0 ? slPrice : null;
    if (pos.slPrice) pos.hadStopLoss = true;
    return true;
  }

  closePosition(posId, closePrice, ratio = 1, reason = '手動平倉', time = Date.now()) {
    const idx = this.positions.findIndex((p) => p.id === posId);
    if (idx === -1) return null;
    const pos = this.positions[idx];
    const closeRatio = Math.min(1, Math.max(0.05, ratio));
    const closeQty = pos.qty * closeRatio;
    const closedMargin = pos.margin * closeRatio;

    const rawPnl = (pos.side === 'long' ? closePrice - pos.entryPrice : pos.entryPrice - closePrice) * closeQty;
    const closeFee = closeQty * closePrice * TAKER_FEE;
    const proportionalOpenFee = pos.openFee * closeRatio;
    let netPnl = rawPnl - closeFee;

    // Isolated mode caps loss to isolated margin
    if (reason === '強制平倉 (爆倉)' && pos.marginMode === 'isolated') {
      netPnl = -closedMargin;
      this.liquidationCount++;
    } else if (reason === '強制平倉 (爆倉)') {
      this.liquidationCount++;
    }

    this.walletBalance = Math.max(0, this.walletBalance + netPnl);

    const record = {
      id: `TRD-${this.nextId++}`,
      symbol: pos.symbol,
      side: pos.side,
      marginMode: pos.marginMode,
      leverage: pos.leverage,
      entryPrice: pos.entryPrice,
      closePrice,
      qty: closeQty,
      margin: closedMargin,
      fee: proportionalOpenFee + closeFee,
      pnl: netPnl - proportionalOpenFee, // True total trade net PnL including open fee
      roePct: closedMargin > 0 ? ((netPnl - proportionalOpenFee) / closedMargin) * 100 : 0,
      hadStopLoss: pos.hadStopLoss,
      reason,
      openedAt: pos.openedAt,
      closedAt: time,
    };

    this.tradeHistory.unshift(record);

    if (closeRatio >= 0.999) {
      this.positions.splice(idx, 1);
    } else {
      pos.qty -= closeQty;
      pos.margin -= closedMargin;
      pos.openFee -= proportionalOpenFee;
    }

    this._recordEquityPoint(time, { [pos.symbol]: closePrice });
    return record;
  }

  closeAllPositions(priceMap = {}, time = Date.now()) {
    const closed = [];
    const copy = [...this.positions];
    for (const p of copy) {
      const price = priceMap[p.symbol] ?? p.entryPrice;
      const rec = this.closePosition(p.id, price, 1, '一鍵全平', time);
      if (rec) closed.push(rec);
    }
    return closed;
  }

  /**
   * Called on every market tick / candle update to check:
   * 1. Pending Limit / Stop orders execution
   * 2. Liquidation triggers
   * 3. TP / SL triggers
   */
  onMarketCandle(symbol, candle) {
    const events = [];
    const { high, low, close, time } = candle;
    const justFilledPosIds = new Set();

    // 1. Check Open Orders
    // For orders created on this exact candle, evaluate against live `close` (not historical candle high/low)
    for (let i = this.openOrders.length - 1; i >= 0; i--) {
      const o = this.openOrders[i];
      if (o.symbol !== symbol) continue;
      const checkHigh = o.createdAt === time ? close : high;
      const checkLow = o.createdAt === time ? close : low;

      if (o.orderType === 'limit') {
        const hit = (o.side === 'long' && checkLow <= o.limitPrice) || (o.side === 'short' && checkHigh >= o.limitPrice);
        if (hit) {
          this.openOrders.splice(i, 1);
          const res = this._executeFill({
            symbol: o.symbol,
            side: o.side,
            fillPrice: o.limitPrice,
            margin: o.margin,
            leverage: o.leverage,
            marginMode: o.marginMode,
            tpPrice: o.tpPrice,
            slPrice: o.slPrice,
            isMaker: true,
            time,
          });
          if (res.ok) {
            if (res.position) justFilledPosIds.add(res.position.id);
            events.push({ type: 'fill', text: `限價單成交：${o.symbol} ${o.side === 'long' ? '多單' : '空單'} @ ${o.limitPrice}` });
          }
        }
      } else if (o.orderType === 'stop') {
        const triggered =
          (o.triggerDir === 'above' && checkHigh >= o.triggerPrice) ||
          (o.triggerDir === 'below' && checkLow <= o.triggerPrice);
        if (triggered) {
          this.openOrders.splice(i, 1);
          const res = this._executeFill({
            symbol: o.symbol,
            side: o.side,
            fillPrice: o.limitPrice || o.triggerPrice,
            margin: o.margin,
            leverage: o.leverage,
            marginMode: o.marginMode,
            tpPrice: o.tpPrice,
            slPrice: o.slPrice,
            isMaker: false,
            time,
          });
          if (res.ok) {
            if (res.position) justFilledPosIds.add(res.position.id);
            events.push({ type: 'fill', text: `條件單觸發成交：${o.symbol} @ ${o.triggerPrice}` });
          }
        }
      }
    }

    // 2. Check Open Positions (Liquidation first, then SL, then TP — conservative order)
    // For positions opened/added on the current forming candle, evaluate against live `close`
    // so historical wicks from before entry never falsely trigger SL/TP/Liquidation.
    for (let i = this.positions.length - 1; i >= 0; i--) {
      const p = this.positions[i];
      if (p.symbol !== symbol || justFilledPosIds.has(p.id)) continue;

      const evalHigh = p.guardCandleTime === time ? close : high;
      const evalLow = p.guardCandleTime === time ? close : low;

      // Recompute cross liq price dynamically
      p.liqPrice = estimateLiquidationPrice({
        side: p.side,
        entryPrice: p.entryPrice,
        leverage: p.leverage,
        marginMode: p.marginMode,
        walletBalance: this.walletBalance,
        margin: p.margin,
      });

      const liqHit =
        (p.side === 'long' && evalLow <= p.liqPrice) ||
        (p.side === 'short' && evalHigh >= p.liqPrice);

      if (liqHit) {
        const rec = this.closePosition(p.id, p.liqPrice, 1, '強制平倉 (爆倉)', time);
        if (rec) {
          events.push({
            type: 'liquidation',
            text: `💥 觸發強制平倉！${p.symbol} ${p.side === 'long' ? '多單' : '空單'} (${p.leverage}x) @ ${p.liqPrice.toFixed(2)}`,
          });
        }
        continue;
      }

      if (p.slPrice) {
        const slHit =
          (p.side === 'long' && evalLow <= p.slPrice) ||
          (p.side === 'short' && evalHigh >= p.slPrice);
        if (slHit) {
          const rec = this.closePosition(p.id, p.slPrice, 1, '觸發止損 (SL)', time);
          if (rec) {
            events.push({
              type: 'sl',
              text: `🛡 止損保護觸發：${p.symbol} 平倉 @ ${p.slPrice.toFixed(2)} (${rec.pnl >= 0 ? '+' : ''}${rec.pnl.toFixed(2)} USDT)`,
            });
          }
          continue;
        }
      }

      if (p.tpPrice) {
        const tpHit =
          (p.side === 'long' && evalHigh >= p.tpPrice) ||
          (p.side === 'short' && evalLow <= p.tpPrice);
        if (tpHit) {
          const rec = this.closePosition(p.id, p.tpPrice, 1, '觸發止盈 (TP)', time);
          if (rec) {
            events.push({
              type: 'tp',
              text: `🎯 止盈目標達成！${p.symbol} 平倉 @ ${p.tpPrice.toFixed(2)} (+${rec.pnl.toFixed(2)} USDT)`,
            });
          }
          continue;
        }
      }
    }

    // Track peak & drawdown passively
    this.getAccountSummary({ [symbol]: close });
    return events;
  }

  _recordEquityPoint(time, priceMap = {}) {
    const summary = this.getAccountSummary(priceMap);
    this.equityCurve.push({ time, equity: +summary.equity.toFixed(2) });
    if (this.equityCurve.length > 250) this.equityCurve.shift();
  }

  /**
   * Compute full performance analytics & behavioral diagnostics
   */
  getAnalytics(priceMap = {}) {
    const summary = this.getAccountSummary(priceMap);
    const trades = this.tradeHistory;
    const totalTrades = trades.length;
    const wins = trades.filter((t) => t.pnl > 0);
    const losses = trades.filter((t) => t.pnl <= 0);
    const winRate = totalTrades ? (wins.length / totalTrades) * 100 : 0;

    const grossProfit = wins.reduce((s, t) => s + t.pnl, 0);
    const grossLoss = Math.abs(losses.reduce((s, t) => s + t.pnl, 0));
    const profitFactor = grossLoss > 0 ? grossProfit / grossLoss : grossProfit > 0 ? 9.99 : 0;

    const avgWin = wins.length ? grossProfit / wins.length : 0;
    const avgLoss = losses.length ? grossLoss / losses.length : 0;
    const rrRatio = avgLoss > 0 ? avgWin / avgLoss : 0;
    const totalFees = trades.reduce((s, t) => s + t.fee, 0);

    const avgLeverage = totalTrades ? trades.reduce((s, t) => s + t.leverage, 0) / totalTrades : 0;
    const slUsagePct = totalTrades ? (trades.filter((t) => t.hadStopLoss).length / totalTrades) * 100 : 0;

    const longTrades = trades.filter((t) => t.side === 'long');
    const shortTrades = trades.filter((t) => t.side === 'short');

    // Behavioral Diagnosis Engine
    const diagnostics = [];
    if (totalTrades === 0) {
      diagnostics.push({
        level: 'info',
        title: '尚未累積平倉紀錄',
        body: '建議先在交易練習台完成 3~5 筆模擬合約交易，系統將自動為你分析勝率、盈虧比、槓桿習慣與止損紀律。',
      });
    } else {
      if (slUsagePct < 70) {
        diagnostics.push({
          level: 'bad',
          title: `止損設置率偏低 (${slUsagePct.toFixed(0)}%)`,
          body: '裸奔不設止損是合約爆倉最大風險源！請養成每筆開倉同時設定技術止損位的習慣。',
        });
      } else {
        diagnostics.push({
          level: 'good',
          title: `優秀的止損紀律 (${slUsagePct.toFixed(0)}%)`,
          body: '你絕大多數交易都有搭配止損保護，這是穩定度過極端插針行情的基石。',
        });
      }

      if (avgLeverage > 25) {
        diagnostics.push({
          level: 'warn',
          title: `平均槓桿過高 (${avgLeverage.toFixed(1)}x)`,
          body: '高槓桿不僅使強平距離極窄，也會讓開平倉手續費佔本金比重暴增。實戰練習建議控制在 3x ~ 15x。',
        });
      } else {
        diagnostics.push({
          level: 'good',
          title: `穩健的槓桿控制 (平均 ${avgLeverage.toFixed(1)}x)`,
          body: '你的槓桿倍數合理，留給 K 線正常雜訊波動足夠的呼吸空間。',
        });
      }

      if (rrRatio > 0 && rrRatio < 1.2 && winRate < 55) {
        diagnostics.push({
          level: 'bad',
          title: `盈虧比偏低 (1 : ${rrRatio.toFixed(2)}) — 疑似「賺小錢、虧大錢」`,
          body: '你可能太早止盈卻放任虧損擴大。嘗試使用圖表的「R:R 盈虧尺」，只做潛在收益 ≥ 1.5 倍止損距離的單子。',
        });
      } else if (rrRatio >= 1.5) {
        diagnostics.push({
          level: 'good',
          title: `極佳的盈虧比結構 (平均賺虧比 ${rrRatio.toFixed(2)} : 1)`,
          body: '即使勝率在 45% 左右，這樣的盈虧比結構依然能帶來正期望值複利成長！',
        });
      }

      if (this.liquidationCount > 0) {
        diagnostics.push({
          level: 'bad',
          title: `曾發生 ${this.liquidationCount} 次強制平倉 (爆倉)`,
          body: '請立即檢視「風控計算機」的以損定倉功能，確保任何單筆止損虧損不超過總本金的 2%。',
        });
      }
    }

    return {
      summary,
      totalTrades,
      winCount: wins.length,
      lossCount: losses.length,
      winRate,
      profitFactor,
      avgWin,
      avgLoss,
      rrRatio,
      totalFees,
      avgLeverage,
      slUsagePct,
      longCount: longTrades.length,
      shortCount: shortTrades.length,
      longPnl: longTrades.reduce((s, t) => s + t.pnl, 0),
      shortPnl: shortTrades.reduce((s, t) => s + t.pnl, 0),
      diagnostics,
      equityCurve: this.equityCurve,
    };
  }
}

