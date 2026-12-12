/**
 * Technical Indicators, Automatic K-Line Pattern Detector, and Live Coach Engine
 */

export function calcSMA(candles, period) {
  const res = new Array(candles.length).fill(null);
  let sum = 0;
  for (let i = 0; i < candles.length; i++) {
    sum += candles[i].close;
    if (i >= period) sum -= candles[i - period].close;
    if (i >= period - 1) res[i] = sum / period;
  }
  return res;
}

export function calcEMA(values, period) {
  const res = new Array(values.length).fill(null);
  const k = 2 / (period + 1);
  let ema = null;
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (v == null) continue;
    if (ema === null) {
      ema = v;
    } else {
      ema = v * k + ema * (1 - k);
    }
    if (i >= period - 1) res[i] = ema;
  }
  return res;
}

export function calcBOLL(candles, period = 20, mult = 2) {
  const mid = calcSMA(candles, period);
  const upper = new Array(candles.length).fill(null);
  const lower = new Array(candles.length).fill(null);

  for (let i = period - 1; i < candles.length; i++) {
    let sqSum = 0;
    for (let j = i - period + 1; j <= i; j++) {
      const diff = candles[j].close - mid[i];
      sqSum += diff * diff;
    }
    const std = Math.sqrt(sqSum / period);
    upper[i] = mid[i] + mult * std;
    lower[i] = mid[i] - mult * std;
  }
  return { upper, mid, lower };
}

export function calcMACD(candles, fast = 12, slow = 26, signal = 9) {
  const closes = candles.map((c) => c.close);
  const emaFast = calcEMA(closes, fast);
  const emaSlow = calcEMA(closes, slow);
  const dif = closes.map((_, i) =>
    emaFast[i] != null && emaSlow[i] != null ? emaFast[i] - emaSlow[i] : null
  );
  const dea = calcEMA(dif, signal);
  const hist = dif.map((v, i) => (v != null && dea[i] != null ? (v - dea[i]) * 2 : null));
  return { dif, dea, hist };
}

export function calcRSI(candles, period = 14) {
  const res = new Array(candles.length).fill(null);
  if (candles.length <= period) return res;
  let avgGain = 0;
  let avgLoss = 0;

  for (let i = 1; i <= period; i++) {
    const chg = candles[i].close - candles[i - 1].close;
    if (chg >= 0) avgGain += chg;
    else avgLoss -= chg;
  }
  avgGain /= period;
  avgLoss /= period;
  res[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);

  for (let i = period + 1; i < candles.length; i++) {
    const chg = candles[i].close - candles[i - 1].close;
    const gain = chg > 0 ? chg : 0;
    const loss = chg < 0 ? -chg : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    res[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return res;
}

export function calcKDJ(candles, period = 9) {
  const kArr = new Array(candles.length).fill(null);
  const dArr = new Array(candles.length).fill(null);
  const jArr = new Array(candles.length).fill(null);
  let k = 50;
  let d = 50;

  for (let i = 0; i < candles.length; i++) {
    if (i < period - 1) continue;
    let highest = -Infinity;
    let lowest = Infinity;
    for (let j = i - period + 1; j <= i; j++) {
      if (candles[j].high > highest) highest = candles[j].high;
      if (candles[j].low < lowest) lowest = candles[j].low;
    }
    const rsv = highest === lowest ? 50 : ((candles[i].close - lowest) / (highest - lowest)) * 100;
    k = (2 / 3) * k + (1 / 3) * rsv;
    d = (2 / 3) * d + (1 / 3) * k;
    const jVal = 3 * k - 2 * d;
    kArr[i] = k;
    dArr[i] = d;
    jArr[i] = jVal;
  }
  return { k: kArr, d: dArr, j: jArr };
}

/**
 * Automatic K-Line Pattern Detector
 * Returns an array of detected patterns mapped to candle index
 */
export function detectPatterns(candles) {
  const patterns = [];
  if (candles.length < 10) return patterns;

  // Compute local trend helper via short MA
  const ma10 = calcSMA(candles, 10);

  for (let i = 3; i < candles.length; i++) {
    const c = candles[i];
    const p1 = candles[i - 1];
    const p2 = candles[i - 2];

    const range = c.high - c.low;
    if (range <= 0) continue;

    const body = Math.abs(c.close - c.open);
    const upperWick = c.high - Math.max(c.open, c.close);
    const lowerWick = Math.min(c.open, c.close) - c.low;
    const isBull = c.close >= c.open;

    const p1Body = Math.abs(p1.close - p1.open);
    const p1Bull = p1.close >= p1.open;
    const p2Body = Math.abs(p2.close - p2.open);
    const p2Bull = p2.close >= p2.open;

    const inDowntrend = ma10[i] != null && c.close < ma10[i] * 0.998;
    const inUptrend = ma10[i] != null && c.close > ma10[i] * 1.002;

    // 1. Morning Star (3 candles)
    if (
      !p2Bull &&
      p2Body > range * 0.45 &&
      p1Body < p2Body * 0.35 &&
      isBull &&
      c.close > (p2.open + p2.close) / 2 &&
      inDowntrend
    ) {
      patterns.push({ index: i, code: '晨星', name: '早晨之星', bias: 'bull' });
      continue;
    }

    // 2. Evening Star (3 candles)
    if (
      p2Bull &&
      p2Body > range * 0.45 &&
      p1Body < p2Body * 0.35 &&
      !isBull &&
      c.close < (p2.open + p2.close) / 2 &&
      inUptrend
    ) {
      patterns.push({ index: i, code: '昏星', name: '黃昏之星', bias: 'bear' });
      continue;
    }

    // 3. Bullish Engulfing
    if (
      !p1Bull &&
      isBull &&
      body > p1Body * 1.15 &&
      c.open <= p1.close * 1.001 &&
      c.close >= p1.open * 0.999 &&
      p1Body > range * 0.22
    ) {
      patterns.push({ index: i, code: '多吞', name: '看漲吞沒', bias: 'bull' });
      continue;
    }

    // 4. Bearish Engulfing
    if (
      p1Bull &&
      !isBull &&
      body > p1Body * 1.15 &&
      c.open >= p1.close * 0.999 &&
      c.close <= p1.open * 1.001 &&
      p1Body > range * 0.22
    ) {
      patterns.push({ index: i, code: '空吞', name: '看跌吞沒', bias: 'bear' });
      continue;
    }

    // 5. Hammer (at local downtrend)
    if (lowerWick >= body * 2.1 && upperWick <= body * 0.6 && body / range >= 0.08 && inDowntrend) {
      patterns.push({ index: i, code: '錘子', name: '錘子線', bias: 'bull' });
      continue;
    }

    // 6. Shooting Star (at local uptrend)
    if (upperWick >= body * 2.1 && lowerWick <= body * 0.6 && body / range >= 0.08 && inUptrend) {
      patterns.push({ index: i, code: '流星', name: '射擊之星', bias: 'bear' });
      continue;
    }

    // 7. Three White Soldiers
    if (
      isBull &&
      p1Bull &&
      p2Bull &&
      c.close > p1.close &&
      p1.close > p2.close &&
      body > range * 0.55 &&
      p1Body > (p1.high - p1.low) * 0.5
    ) {
      patterns.push({ index: i, code: '紅三', name: '紅三兵', bias: 'bull' });
      continue;
    }

    // 8. Three Black Crows
    if (
      !isBull &&
      !p1Bull &&
      !p2Bull &&
      c.close < p1.close &&
      p1.close < p2.close &&
      body > range * 0.55 &&
      p1Body > (p1.high - p1.low) * 0.5
    ) {
      patterns.push({ index: i, code: '三鴉', name: '三隻烏鴉', bias: 'bear' });
      continue;
    }

    // 9. Doji (only if extreme range relative to body)
    if (body / range < 0.08 && upperWick > range * 0.28 && lowerWick > range * 0.28) {
      // Avoid crowding consecutive dojis
      const prevPat = patterns[patterns.length - 1];
      if (!prevPat || i - prevPat.index > 4) {
        patterns.push({ index: i, code: '十字', name: '十字星', bias: 'neutral' });
      }
    }
  }

  return patterns;
}

/**
 * Compute full indicator bundle once per candle update
 */
export function computeAllIndicators(candles) {
  const closes = candles.map((c) => c.close);
  return {
    ma7: calcSMA(candles, 7),
    ma25: calcSMA(candles, 25),
    ma99: calcSMA(candles, 99),
    ema12: calcEMA(closes, 12),
    ema26: calcEMA(closes, 26),
    boll: calcBOLL(candles, 20, 2),
    macd: calcMACD(candles, 12, 26, 9),
    rsi6: calcRSI(candles, 6),
    rsi14: calcRSI(candles, 14),
    kdj: calcKDJ(candles, 9),
    patterns: detectPatterns(candles),
  };
}

/**
 * Real-time Live Chart Coach Analyzer
 * Produces structured educational commentary on trend, momentum, and recent patterns
 */
export function analyzeMarketForCoach(candles, ind) {
  const n = candles.length;
  if (n < 30) {
    return {
      trendTitle: '數據載入中',
      trendBias: 'neutral',
      trendDetail: '等待更多 K 線以計算完整均線與動能結構。',
      momentumTitle: '--',
      momentumDetail: '--',
      recentPatterns: [],
      srLevels: { support: 0, resistance: 0 },
    };
  }

  const last = candles[n - 1];
  const ma7 = ind.ma7[n - 1];
  const ma25 = ind.ma25[n - 1];
  const ma99 = ind.ma99[n - 1];
  const rsi14 = ind.rsi14[n - 1];
  const dif = ind.macd.dif[n - 1];
  const dea = ind.macd.dea[n - 1];
  const hist = ind.macd.hist[n - 1];
  const prevHist = ind.macd.hist[n - 2];
  const bollUp = ind.boll.upper[n - 1];
  const bollMid = ind.boll.mid[n - 1];
  const bollLow = ind.boll.lower[n - 1];

  // 1. Trend diagnosis
  let trendTitle = '區間震盪整理';
  let trendBias = 'neutral';
  let trendDetail = '短中期均線交織，方向尚未明確，建議在支撐/阻力邊界高拋低吸或等待放量突破。';

  if (ma7 > ma25 && (ma99 == null || ma25 > ma99) && last.close > ma7) {
    trendTitle = '多頭排列（上升趨勢）';
    trendBias = 'bull';
    trendDetail = 'MA7 > MA25 且價格站穩均線上方，多頭結構清晰。策略以回踩 MA7 / 布林中軌止跌做多為主，切忌輕易逆勢猜頂。';
  } else if (ma7 < ma25 && (ma99 == null || ma25 < ma99) && last.close < ma7) {
    trendTitle = '空頭排列（下降趨勢）';
    trendBias = 'bear';
    trendDetail = 'MA7 < MA25 且價格受制於均線下方，空頭主導盤面。策略以反彈阻力位受阻做空為主，抄底務必等待明確止跌形態與嚴格止損。';
  } else if (last.close > ma25 && ma7 < ma25) {
    trendTitle = '上升後的短期回調';
    trendBias = 'bull';
    trendDetail = '中期趨勢仍偏多，短線正在回踩均線測試支撐。可留意下影線承接或縮量企穩信號。';
  } else if (last.close < ma25 && ma7 > ma25) {
    trendTitle = '下跌後的弱勢反彈';
    trendBias = 'bear';
    trendDetail = '價格反彈測試中期均線壓力，若出現長上影線或看跌吞沒，可能延續空頭波段。';
  }

  // 2. Momentum & Oscillator diagnosis
  const notes = [];
  if (dif != null && dea != null) {
    if (dif > dea && hist > prevHist) {
      notes.push('MACD 處於金叉且多頭動能柱放大');
    } else if (dif > dea && hist <= prevHist) {
      notes.push('MACD 雖在金叉區但動能柱縮短，注意上漲乏力');
    } else if (dif < dea && hist < prevHist) {
      notes.push('MACD 處於死叉且空頭動能增強');
    } else {
      notes.push('MACD 空頭柱開始收斂，下跌動能放緩');
    }
  }

  if (rsi14 != null) {
    if (rsi14 >= 72) notes.push(`RSI(14) 達 ${rsi14.toFixed(1)} 進入超買區，切勿盲目追高`);
    else if (rsi14 <= 28) notes.push(`RSI(14) 降至 ${rsi14.toFixed(1)} 進入超賣區，留意超跌反彈`);
    else notes.push(`RSI(14) 為 ${rsi14.toFixed(1)} 處於中性健康區間`);
  }

  if (bollUp && bollLow) {
    const bandWidth = ((bollUp - bollLow) / bollMid) * 100;
    if (bandWidth < 1.6) notes.push('布林通道極度收口，變盤突破行情一觸即發');
    else if (last.close >= bollUp * 0.998) notes.push('價格緊貼布林上軌，屬強勢或短線偏離中軌');
    else if (last.close <= bollLow * 1.002) notes.push('價格觸及布林下軌，關注支撐反彈或跌破風險');
  }

  // 3. Key recent Support & Resistance (last 40 bars)
  const lookback = candles.slice(-40);
  let resistance = -Infinity;
  let support = Infinity;
  for (const c of lookback) {
    if (c.high > resistance) resistance = c.high;
    if (c.low < support) support = c.low;
  }

  // 4. Recent patterns (last 20 candles)
  const recentPatterns = ind.patterns
    .filter((p) => p.index >= n - 20)
    .slice(-4)
    .reverse()
    .map((p) => ({
      ...p,
      barsAgo: n - 1 - p.index,
      price: candles[p.index].close,
    }));

  return {
    trendTitle,
    trendBias,
    trendDetail,
    momentumTitle: rsi14 != null ? `RSI ${rsi14.toFixed(1)} | MACD ${hist >= 0 ? '多方柱' : '空方柱'}` : '動能分析',
    momentumDetail: notes.join('；') + '。',
    recentPatterns,
    srLevels: { support, resistance },
  };
}

