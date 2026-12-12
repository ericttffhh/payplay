/**
 * K-Pulse Pro — Main Application Controller
 * Connects Market Simulator / Live Feed, Technical Indicator Engine,
 * Interactive Canvas Chart, Perpetual Futures Engine, Academy, Quiz, Scenarios & Analytics.
 */

import { MarketSimulator, BinanceLiveFeed, formatPrice, roundPrice } from './data/marketData.js';
import { SCENARIOS } from './data/scenarios.js';
import { computeAllIndicators, analyzeMarketForCoach } from './engine/indicators.js';
import { TradingEngine, estimateLiquidationPrice, TAKER_FEE, MAKER_FEE } from './engine/tradingEngine.js';
import { KlineChartEngine } from './engine/chartEngine.js';
import { AcademyController, QuizController } from './ui/academyView.js';
import { renderAnalyticsView } from './ui/analyticsView.js';
import { CalculatorModalController } from './ui/calculatorModal.js';
import { MultiplayerClient } from './net/multiplayerClient.js';
import { BattleViewController } from './ui/battleView.js';
import { AuthClient } from './net/authClient.js';
import { SoundEngine } from './audio/soundEngine.js';
import { launchConfetti, triggerLiqShake, evaluateAchievements, BATTLE_TAUNTS, LIQ_QUOTES } from './ui/funFx.js';

const STORAGE_KEY_TRADING = 'kpulse_trading_state_v1';
const STORAGE_KEY_SCENARIOS = 'kpulse_scenario_grades_v1';

class KPulseApp {
  constructor() {
    this.symbol = 'BTCUSDT';
    this.timeframe = '15m';
    this.feedMode = 'sim'; // 'sim' | 'live'
    this.isPlaying = true;
    this.playbackSpeed = 1; // 1, 2, 5, 10
    this.marginMode = 'isolated'; // 'isolated' | 'cross'
    this.leverage = 10;
    this.orderType = 'market'; // 'market' | 'limit' | 'stop'
    this.recentTrades = [];
    this.activeScenario = null;
    this.scenarioSnapshot = null; // Backup user's main account during scenario challenge
    this.scenarioGrades = JSON.parse(localStorage.getItem(STORAGE_KEY_SCENARIOS) || '{}');
    this.inBattle = false;
    this.battleSnapshot = null;
    this.battleState = null;
    this.winStreak = 0;
    this.sound = new SoundEngine();

    // Engines
    this.market = new MarketSimulator(this.symbol, this.timeframe);
    this.liveFeed = new BinanceLiveFeed();
    this.trading = new TradingEngine(10000);
    this._loadPersistedAccount();

    this.indicators = computeAllIndicators(this.market.candles);

    // Chart Engine
    this.chart = new KlineChartEngine(document.getElementById('klineCanvas'), {
      onHoverCandle: (c, idx, ind) => this._updateChartHud(c, idx, ind),
      onDrawHint: (msg) => {
        const el = document.getElementById('drawHint');
        if (!msg) el.classList.add('hidden');
        else {
          el.textContent = msg;
          el.classList.remove('hidden');
        }
      },
    });

    // Sub-view controllers
    this.academy = new AcademyController({
      navEl: document.getElementById('academyNavList'),
      contentEl: document.getElementById('academyContent'),
      progressFillEl: document.getElementById('academyProgressFill'),
      progressTextEl: document.getElementById('academyProgressText'),
      onStartScenario: (scId) => this.startScenario(scId),
    });

    this.quiz = new QuizController(document.getElementById('quizContainer'));

    this.calcModal = new CalculatorModalController({
      modalEl: document.getElementById('calcModal'),
      bodyEl: document.getElementById('calcModalBody'),
      closeBtnEl: document.getElementById('closeCalcModal'),
      getContext: () => ({
        symbol: this.symbol,
        currentPrice: this.market.getLastPrice(),
        equity: this.trading.getAccountSummary(this._priceMap()).equity,
        leverage: this.leverage,
      }),
      onApplyToOrder: ({ margin, leverage, tpPct, slPct }) => {
        this._setLeverage(leverage);
        document.getElementById('marginInput').value = margin;
        document.getElementById('enableTpSl').checked = true;
        document.getElementById('tpslInputs').classList.remove('hidden');
        document.getElementById('tpPctInput').value = tpPct;
        document.getElementById('slPctInput').value = slPct;
        this._updateOrderPreview();
        this.toast(`已套用「以損定倉」建議：保證金 ${margin} USDT / ${leverage}x 槓桿`, 'success');
      },
    });

    this._bindUI();
    this._initMultiplayer();
    this._initAuth();
    this._renderScenariosGrid();
    this._syncAllUI();
    this._startLoop();

    // Auto-open battle tab if ?room= invite link is present
    if (new URLSearchParams(window.location.search).get('room')) {
      this.switchView('battle');
    }
  }

  _priceMap() {
    return { [this.symbol]: this.market.getLastPrice() };
  }

  _loadPersistedAccount() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY_TRADING);
      if (raw) this.trading.deserialize(JSON.parse(raw));
    } catch (_) {}
  }

  _savePersistedAccount() {
    if (this.activeScenario || this.inBattle) return; // Don't overwrite main sandbox account during scenario or battle
    try {
      localStorage.setItem(STORAGE_KEY_TRADING, JSON.stringify(this.trading.serialize()));
    } catch (_) {}
    if (this.auth?.isLoggedIn()) {
      clearTimeout(this._cloudSyncTimer);
      this._cloudSyncTimer = setTimeout(() => this._syncCloudAccount(), 600);
    }
  }

  toast(message, type = 'info') {
    const stack = document.getElementById('toastStack');
    const div = document.createElement('div');
    div.className = `toast ${type}`;
    div.textContent = message;
    stack.appendChild(div);
    setTimeout(() => {
      div.style.opacity = '0';
      div.style.transform = 'translateY(6px)';
      div.style.transition = '0.2s';
      setTimeout(() => div.remove(), 220);
    }, 3400);
  }

  /* ==================== UI BINDINGS ==================== */
  _bindUI() {
    // View navigation
    const switchView = (viewName) => {
      document.querySelectorAll('.nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.view === viewName));
      document.querySelectorAll('.m-nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.view === viewName));
      document.querySelectorAll('.view').forEach((v) => v.classList.toggle('active', v.id === `view-${viewName}`));
      if (viewName === 'trade') {
        requestAnimationFrame(() => this.chart.resize());
      } else if (viewName === 'analytics') {
        renderAnalyticsView(document.getElementById('analyticsWrapper'), this.trading, this._priceMap(), {
          onExport: () => this._exportJournal(),
        });
      } else if (viewName === 'scenarios') {
        this._renderScenariosGrid();
      } else if (viewName === 'academy') {
        this.academy.render();
      } else if (viewName === 'quiz') {
        this.quiz.render();
      } else if (viewName === 'battle') {
        this.battleView.refreshRooms();
      }
    };
    this.switchView = switchView;

    document.getElementById('brandHome').addEventListener('click', () => switchView('trade'));
    document.querySelectorAll('.nav-btn').forEach((btn) => {
      btn.addEventListener('click', () => switchView(btn.dataset.view));
    });

    // Mode switch (Sim vs Live Binance)
    document.getElementById('modeSimBtn').addEventListener('click', () => this._switchFeedMode('sim'));
    document.getElementById('modeLiveBtn').addEventListener('click', () => this._switchFeedMode('live'));

    // Risk Calculator & Reset Account
    document.getElementById('openCalcBtn').addEventListener('click', () => this.calcModal.open());
    document.getElementById('resetAccountBtn').addEventListener('click', () => {
      if (this.activeScenario) {
        this.toast('關卡進行中請先點「離開關卡」再重置主帳戶', 'info');
        return;
      }
      if (confirm('確定要將模擬帳戶資金重置回 10,000 USDT 並清空歷史紀錄嗎？')) {
        this.trading.reset(10000);
        this._savePersistedAccount();
        this._syncAllUI();
        this.toast('模擬帳戶已重置為 10,000.00 USDT！', 'success');
      }
    });

    // Symbol & Timeframe
    document.getElementById('symbolSelect').addEventListener('change', (e) => {
      if (this.activeScenario || this.inBattle) {
        this.toast('關卡或對戰進行中無法切換交易對', 'info');
        e.target.value = this.symbol;
        return;
      }
      this.symbol = e.target.value;
      this._reloadMarketData();
    });

    document.querySelectorAll('.tf-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (this.activeScenario || this.inBattle) {
          this.toast('關卡或對戰已鎖定同步 K 線週期', 'info');
          return;
        }
        document.querySelectorAll('.tf-btn').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        this.timeframe = btn.dataset.tf;
        this._reloadMarketData();
      });
    });

    // Playback Controls
    document.getElementById('pbToggleBtn').addEventListener('click', () => {
      this.isPlaying = !this.isPlaying;
      this._updatePlaybackBtn();
    });

    document.getElementById('pbStepBtn').addEventListener('click', () => {
      if (this.feedMode === 'live') {
        this.toast('實盤報價模式無法手動快進，請切回「模擬演練」模式', 'info');
        return;
      }
      this._advanceOneCandle();
    });

    document.querySelectorAll('.pb-speed').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.pb-speed').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        this.playbackSpeed = Number(btn.dataset.speed);
        this._restartLoopTimer();
      });
    });

    document.getElementById('pbNewWaveBtn').addEventListener('click', () => {
      if (this.activeScenario) {
        this.startScenario(this.activeScenario.id);
        return;
      }
      if (this.feedMode === 'live') {
        this._switchFeedMode('sim');
        return;
      }
      this.market.reset(this.symbol, this.timeframe);
      this.chart.clearDrawings();
      this.chart.resetZoom();
      this._recomputeAndSync();
      this.toast(`已生成全新 ${this.symbol} (${this.timeframe}) 隨機行情結構！`, 'info');
    });

    // Main Overlays & Sub-Indicators
    document.querySelectorAll('.ind-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.ind;
        this.chart.overlays[key] = !this.chart.overlays[key];
        btn.classList.toggle('active', this.chart.overlays[key]);
        this.chart.render();
      });
    });

    document.querySelectorAll('.sub-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.sub;
        this.chart.subPanes[key] = !this.chart.subPanes[key];
        btn.classList.toggle('active', this.chart.subPanes[key]);
        this.chart.render();
      });
    });

    // Drawing Tools
    document.querySelectorAll('.draw-btn[data-tool]').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.draw-btn[data-tool]').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        this.chart.setTool(btn.dataset.tool);
      });
    });
    document.getElementById('clearDrawingsBtn').addEventListener('click', () => {
      this.chart.clearDrawings();
      this.toast('已清除圖表上所有畫線標記', 'info');
    });
    document.getElementById('resetZoomBtn').addEventListener('click', () => this.chart.resetZoom());

    // Bottom Dock Tabs
    document.querySelectorAll('.dock-tab').forEach((tab) => {
      tab.addEventListener('click', () => {
        const target = tab.dataset.dock;
        document.querySelectorAll('.dock-tab').forEach((t) => t.classList.toggle('active', t === tab));
        document.querySelectorAll('.dock-pane').forEach((p) => p.classList.toggle('active', p.id === `dock-${target}`));
        if (target === 'coach') this._renderLiveCoach();
      });
    });

    document.getElementById('closeAllPosBtn').addEventListener('click', () => {
      if (!this.trading.positions.length) {
        this.toast('目前沒有持倉可平倉', 'info');
        return;
      }
      const closed = this.trading.closeAllPositions(this._priceMap(), this.market.candles.at(-1)?.time || Date.now());
      this._savePersistedAccount();
      this._syncAllUI();
      const totalPnl = closed.reduce((s, r) => s + r.pnl, 0);
      this.toast(`已一鍵全平 ${closed.length} 筆倉位，淨盈虧 ${totalPnl >= 0 ? '+' : ''}${totalPnl.toFixed(2)} USDT`, totalPnl >= 0 ? 'success' : 'error');
      this.sound.playSfx(totalPnl >= 0 ? 'win' : 'sl');
      this._handleTradeFunEffect(totalPnl, totalPnl >= 0 ? 10 : -5);
      if (this.inBattle) this._syncBattleState(`一鍵全平 ${totalPnl >= 0 ? '+' : ''}${totalPnl.toFixed(1)}U`);
    });

    // Orderbook / Recent Trades tabs
    document.querySelectorAll('.mini-tab').forEach((tab) => {
      tab.addEventListener('click', () => {
        const target = tab.dataset.book;
        document.querySelectorAll('.mini-tab').forEach((t) => t.classList.toggle('active', t === tab));
        document.querySelectorAll('.book-pane').forEach((p) => p.classList.toggle('active', p.id === `book-${target}`));
      });
    });

    // Order Panel Controls
    const marginModeBtn = document.getElementById('marginModeBtn');
    marginModeBtn.addEventListener('click', () => {
      this.marginMode = this.marginMode === 'isolated' ? 'cross' : 'isolated';
      marginModeBtn.textContent = this.marginMode === 'isolated' ? '逐倉' : '全倉';
      this._updateOrderPreview();
      this.toast(`已切換為「${this.marginMode === 'isolated' ? '逐倉 (風險隔離)' : '全倉 (共享餘額)'}」模式`, 'info');
    });

    const levDrawer = document.getElementById('leverageDrawer');
    const levSlider = document.getElementById('leverageSlider');
    document.getElementById('leverageBtn').addEventListener('click', () => levDrawer.classList.toggle('hidden'));
    document.getElementById('levConfirmBtn').addEventListener('click', () => levDrawer.classList.add('hidden'));
    levSlider.addEventListener('input', () => this._setLeverage(Number(levSlider.value)));
    document.querySelectorAll('.lev-presets button').forEach((b) => {
      b.addEventListener('click', () => this._setLeverage(Number(b.dataset.lev)));
    });

    // Order Type Tabs
    document.querySelectorAll('.otype-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.otype-btn').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        this.orderType = btn.dataset.otype;
        document.getElementById('limitPriceGroup').classList.toggle('hidden', this.orderType === 'market');
        document.getElementById('triggerPriceGroup').classList.toggle('hidden', this.orderType !== 'stop');
        if (this.orderType !== 'market' && !document.getElementById('limitPriceInput').value) {
          document.getElementById('limitPriceInput').value = this.market.getLastPrice();
        }
        this._updateOrderPreview();
      });
    });

    document.getElementById('fillLastPriceBtn').addEventListener('click', () => {
      document.getElementById('limitPriceInput').value = this.market.getLastPrice();
      this._updateOrderPreview();
    });

    ['marginInput', 'limitPriceInput', 'triggerPriceInput', 'tpPctInput', 'slPctInput'].forEach((id) => {
      document.getElementById(id).addEventListener('input', () => this._updateOrderPreview());
    });

    document.getElementById('enableTpSl').addEventListener('change', (e) => {
      document.getElementById('tpslInputs').classList.toggle('hidden', !e.target.checked);
      this._updateOrderPreview();
    });

    document.querySelectorAll('.pct-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const pct = Number(btn.dataset.pct) / 100;
        const avail = this.trading.getAvailableBalance(this._priceMap());
        const target = Math.max(10, Math.floor(avail * pct * 0.995));
        document.getElementById('marginInput').value = target;
        this._updateOrderPreview();
      });
    });

    document.getElementById('btnOpenLong').addEventListener('click', () => this._submitOrder('long'));
    document.getElementById('btnOpenShort').addEventListener('click', () => this._submitOrder('short'));

    // Mission HUD actions
    document.getElementById('missionFinishBtn').addEventListener('click', () => this._finishScenario());
    document.getElementById('missionExitBtn').addEventListener('click', () => this._exitScenario());

    // Modals close
    document.getElementById('closeTpslModal').addEventListener('click', () => document.getElementById('tpslModal').classList.add('hidden'));
    document.getElementById('closeMissionResultModal').addEventListener('click', () => {
      document.getElementById('missionResultModal').classList.add('hidden');
    });
    document.getElementById('closeBattleResultModal').addEventListener('click', () => {
      document.getElementById('battleResultModal').classList.add('hidden');
    });
    document.getElementById('battleLeaveBtn').addEventListener('click', () => this._exitBattle());
    document.getElementById('openAuthBtn').addEventListener('click', () => this._openAuthModal());
    document.getElementById('closeAuthModal').addEventListener('click', () => {
      document.getElementById('authModal').classList.add('hidden');
    });

    // Music & SFX controls
    const bgmSelect = document.getElementById('bgmSelect');
    const bgmVol = document.getElementById('bgmVolSlider');
    const sfxBtn = document.getElementById('sfxToggleBtn');
    bgmVol.value = this.sound.volume;
    sfxBtn.classList.toggle('active', this.sound.sfxEnabled);
    sfxBtn.textContent = this.sound.sfxEnabled ? '🔊' : '🔇';

    bgmSelect.addEventListener('change', () => {
      this.sound.setTrack(bgmSelect.value);
      if (bgmSelect.value !== 'off') {
        this.toast(`🎵 已切換電台：${bgmSelect.options[bgmSelect.selectedIndex].text}`, 'info');
      }
    });
    bgmVol.addEventListener('input', () => this.sound.setVolume(parseFloat(bgmVol.value)));
    sfxBtn.addEventListener('click', () => {
      this.sound.setSfxEnabled(!this.sound.sfxEnabled);
      sfxBtn.classList.toggle('active', this.sound.sfxEnabled);
      sfxBtn.textContent = this.sound.sfxEnabled ? '🔊' : '🔇';
    });

    // Mobile Menu Drawer & Terminal Sub-Menu Tabs
    const drawerBackdrop = document.getElementById('mobileDrawerBackdrop');
    const closeDrawer = () => drawerBackdrop.classList.add('hidden');
    document.getElementById('mobileMenuBtn').addEventListener('click', () => {
      document.getElementById('mobileBgmSelect').value = bgmSelect.value;
      document.getElementById('mobileSfxBtn').textContent = this.sound.sfxEnabled ? '🔊 音效開' : '🔇 音效關';
      document.getElementById('mobileAuthBtn').textContent = this.auth?.isLoggedIn()
        ? `👤 ${this.auth.user.nickname} (已同步)`
        : '👤 登入 / 註冊雲端帳號';
      drawerBackdrop.classList.remove('hidden');
    });
    document.getElementById('closeMobileDrawer').addEventListener('click', closeDrawer);
    drawerBackdrop.addEventListener('click', (e) => {
      if (e.target === drawerBackdrop) closeDrawer();
    });

    document.querySelectorAll('.m-nav-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        switchView(btn.dataset.view);
        closeDrawer();
      });
    });

    const mBgm = document.getElementById('mobileBgmSelect');
    mBgm.addEventListener('change', () => {
      bgmSelect.value = mBgm.value;
      this.sound.setTrack(mBgm.value);
      if (mBgm.value !== 'off') this.toast(`🎵 已切換電台：${mBgm.options[mBgm.selectedIndex].text}`, 'info');
    });
    document.getElementById('mobileSfxBtn').addEventListener('click', () => {
      sfxBtn.click();
      document.getElementById('mobileSfxBtn').textContent = this.sound.sfxEnabled ? '🔊 音效開' : '🔇 音效關';
    });
    document.getElementById('mobileAuthBtn').addEventListener('click', () => {
      closeDrawer();
      this._openAuthModal();
    });
    document.getElementById('mobileCalcBtn').addEventListener('click', () => {
      closeDrawer();
      this.calcModal.open();
    });
    document.getElementById('mobileModeToggleBtn').addEventListener('click', () => {
      closeDrawer();
      this._switchFeedMode(this.feedMode === 'sim' ? 'live' : 'sim');
    });
    document.getElementById('mobileResetBtn').addEventListener('click', () => {
      closeDrawer();
      document.getElementById('resetAccountBtn').click();
    });

    document.querySelectorAll('.m-trade-tab').forEach((tab) => {
      tab.addEventListener('click', () => {
        document.querySelectorAll('.m-trade-tab').forEach((t) => t.classList.remove('active'));
        tab.classList.add('active');
        const target = tab.dataset.mtab;
        document.getElementById('terminalGrid').dataset.mobileTab = target;
        if (target === 'chart') requestAnimationFrame(() => this.chart.resize());
        if (target === 'dock' && document.getElementById('dock-coach').classList.contains('active')) {
          this._renderLiveCoach();
        }
      });
    });
  }

  _setLeverage(val) {
    this.leverage = Math.max(1, Math.min(125, Math.round(val)));
    document.getElementById('leverageBtn').textContent = `${this.leverage}x ▾`;
    document.getElementById('levDisplayVal').textContent = `${this.leverage}x`;
    document.getElementById('leverageSlider').value = this.leverage;
    const warn = document.getElementById('levWarning');
    if (this.leverage >= 30) {
      warn.className = 'lev-warning high-risk';
      warn.textContent = `⚠️ 極高風險！${this.leverage}x 槓桿反向波動約 ${(95 / this.leverage).toFixed(1)}% 即爆倉，務必輕倉並嚴格止損！`;
    } else if (this.leverage >= 15) {
      warn.className = 'lev-warning';
      warn.textContent = `⚡ 中高槓桿：強平距離約 ${(95 / this.leverage).toFixed(1)}%，請務必配合技術位止損。`;
    } else {
      warn.className = 'lev-warning';
      warn.textContent = '✅ 穩健槓桿區間（推薦新手 2x ~ 10x），具備良好抗插針容錯空間。';
    }
    this._updateOrderPreview();
  }

  /* ==================== FEED & PLAYBACK LOOP ==================== */
  async _switchFeedMode(mode) {
    if (this.activeScenario && mode === 'live') {
      this.toast('實戰劇本關卡需在模擬演練模式下進行', 'info');
      return;
    }
    this.feedMode = mode;
    const simBtn = document.getElementById('modeSimBtn');
    const liveBtn = document.getElementById('modeLiveBtn');
    const dot = document.getElementById('feedStatusDot');
    const txt = document.getElementById('feedStatusText');
    const pbBox = document.getElementById('playbackControls');

    if (mode === 'sim') {
      this.liveFeed.disconnect();
      simBtn.classList.add('active');
      liveBtn.classList.remove('active', 'live-on');
      dot.className = 'connection-dot sim';
      txt.textContent = '本地高仿真引擎';
      pbBox.classList.remove('hidden');
      this.market.reset(this.symbol, this.timeframe);
      this._recomputeAndSync();
      this._restartLoopTimer();
    } else {
      simBtn.classList.remove('active');
      liveBtn.classList.add('active', 'live-on');
      dot.className = 'connection-dot sim';
      txt.textContent = '連線幣安行情中...';
      pbBox.classList.add('hidden');

      const ok = await this.liveFeed.connect(this.symbol, this.timeframe, {
        onSnapshot: (candles) => {
          this.market.candles = candles;
          dot.className = 'connection-dot live';
          txt.textContent = 'Binance 永續實盤';
          this._recomputeAndSync();
          this.toast(`已連線幣安 ${this.symbol} (${this.timeframe}) 即時行情（下單仍為 100% 安全模擬資金）`, 'success');
        },
        onCandleUpdate: (k) => {
          const arr = this.market.candles;
          if (!arr.length) return;
          if (arr[arr.length - 1].time === k.time) arr[arr.length - 1] = k;
          else {
            arr.push(k);
            if (arr.length > 400) arr.shift();
          }
          this._processMarketTick(k);
        },
        onError: (msg) => {
          this.toast(msg, 'error');
          this._switchFeedMode('sim');
        },
      });
      if (!ok) return;
    }
  }

  _reloadMarketData() {
    this.chart.clearDrawings();
    this.chart.resetZoom();
    if (this.feedMode === 'live') {
      this._switchFeedMode('live');
    } else {
      this.market.reset(this.symbol, this.timeframe);
      this._recomputeAndSync();
    }
  }

  _startLoop() {
    this._restartLoopTimer();
  }

  _restartLoopTimer() {
    if (this.loopTimer) clearInterval(this.loopTimer);
    const intervalMs = Math.max(120, Math.round(900 / this.playbackSpeed));
    this.loopTimer = setInterval(() => {
      if (this.feedMode !== 'sim' || !this.isPlaying) return;
      const c = this.market.tickSubCandle();
      if (c) this._processMarketTick(c);
    }, intervalMs);
  }

  _advanceOneCandle() {
    const c = this.market.stepFullCandle();
    if (c) this._processMarketTick(c);
  }

  _processMarketTick(candle) {
    // Evaluate Orders, TP/SL, and Liquidation
    const events = this.trading.onMarketCandle(this.symbol, candle);
    for (const ev of events) {
      const t = ev.type === 'tp' || ev.type === 'fill' ? 'success' : ev.type === 'liquidation' ? 'error' : 'info';
      this.toast(ev.text, t);
      if (ev.type === 'tp') {
        this.sound.playSfx('tp');
        this._handleTradeFunEffect(1, 20);
      } else if (ev.type === 'sl') {
        this.sound.playSfx('sl');
        this._handleTradeFunEffect(-1, -5);
      } else if (ev.type === 'liquidation') {
        this.sound.playSfx('liq');
        triggerLiqShake();
        this.winStreak = 0;
        this._updateStreakPill();
        this.toast(LIQ_QUOTES[Math.floor(Math.random() * LIQ_QUOTES.length)], 'error');
        this._checkAchievements();
      } else if (ev.type === 'fill') {
        this.sound.playSfx('open');
      }
      this._savePersistedAccount();
    }

    // Add simulated recent trade tick
    const isBuy = candle.close >= candle.open;
    this.recentTrades.unshift({
      price: candle.close,
      qty: +(0.05 + Math.random() * 2.4).toFixed(3),
      isBuy,
      time: new Date().toLocaleTimeString('zh-TW', { hour12: false }),
    });
    if (this.recentTrades.length > 26) this.recentTrades.pop();

    this._recomputeAndSync();

    // If scripted scenario finished all future candles, notify user
    if (this.activeScenario && this.market.scriptedQueue && this.market.scriptedIdx >= this.market.scriptedQueue.length) {
      this.isPlaying = false;
      this._updatePlaybackBtn();
      this.toast('劇本行情已走完！請點擊上方「結算評分」查看你的實戰成績！', 'success');
    }
  }

  _recomputeAndSync() {
    this.indicators = computeAllIndicators(this.market.candles);
    this._syncAllUI();
  }

  _updatePlaybackBtn() {
    const btn = document.getElementById('pbToggleBtn');
    btn.textContent = this.isPlaying ? '⏸ 暫停' : '▶ 播放';
    btn.classList.toggle('paused', !this.isPlaying);
  }

  /* ==================== ORDER SUBMISSION ==================== */
  _submitOrder(side) {
    const margin = parseFloat(document.getElementById('marginInput').value);
    const currentPrice = this.market.getLastPrice();
    const limitPrice = this.orderType === 'market' ? null : parseFloat(document.getElementById('limitPriceInput').value);
    const triggerPrice = this.orderType === 'stop' ? parseFloat(document.getElementById('triggerPriceInput').value) : null;
    const baseEntry = this.orderType === 'market' ? currentPrice : (limitPrice || triggerPrice || currentPrice);

    let tpPrice = null;
    let slPrice = null;
    if (document.getElementById('enableTpSl').checked) {
      const tpRoe = parseFloat(document.getElementById('tpPctInput').value);
      const slRoe = parseFloat(document.getElementById('slPctInput').value);
      if (tpRoe > 0) {
        const move = tpRoe / 100 / this.leverage;
        tpPrice = roundPrice(side === 'long' ? baseEntry * (1 + move) : baseEntry * (1 - move), this.symbol);
      }
      if (slRoe > 0) {
        const move = slRoe / 100 / this.leverage;
        slPrice = roundPrice(side === 'long' ? baseEntry * (1 - move) : baseEntry * (1 + move), this.symbol);
      }
    }

    const res = this.trading.placeOrder({
      symbol: this.symbol,
      side,
      orderType: this.orderType,
      margin,
      leverage: this.leverage,
      marginMode: this.marginMode,
      limitPrice,
      triggerPrice,
      tpPrice,
      slPrice,
      currentPrice,
      candleTime: this.market.candles.at(-1)?.time || Date.now(),
    });

    if (!res.ok) {
      this.toast(res.error, 'error');
      return;
    }

    this._savePersistedAccount();
    this._syncAllUI();
    this.sound.playSfx('open');
    this.toast(res.message, 'success');
    if (this.inBattle) {
      this._syncBattleState(`${side === 'long' ? '開多' : '開空'} ${this.leverage}x`);
    }
  }

  /* ==================== UI RENDERING SYNC ==================== */
  _syncAllUI() {
    const lastPrice = this.market.getLastPrice();
    const stats24 = this.market.get24hStats();
    const pm = this._priceMap();
    const acct = this.trading.getAccountSummary(pm);

    // 1. Topbar Equity Pill
    document.getElementById('topEquity').textContent = `${acct.equity.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USDT`;
    const pnlEl = document.getElementById('topTotalPnl');
    pnlEl.textContent = `${acct.totalPnlPct >= 0 ? '+' : ''}${acct.totalPnlPct.toFixed(2)}%`;
    pnlEl.className = `acct-pnl mono ${acct.totalPnlPct >= 0 ? 'up' : 'down'}`;

    // 2. Ticker Bar
    const priceEl = document.getElementById('tickerPrice');
    priceEl.textContent = formatPrice(lastPrice, this.symbol);
    priceEl.className = `mark-price mono ${stats24.changePct >= 0 ? 'up' : 'down'}`;

    const chgEl = document.getElementById('tickerChange');
    chgEl.textContent = `${stats24.changePct >= 0 ? '+' : ''}${stats24.changePct.toFixed(2)}%`;
    chgEl.className = `price-change mono ${stats24.changePct >= 0 ? 'up' : 'down'}`;
    chgEl.style.background = stats24.changePct >= 0 ? 'var(--up-bg)' : 'var(--down-bg)';

    document.getElementById('tickerHigh').textContent = formatPrice(stats24.high, this.symbol);
    document.getElementById('tickerLow').textContent = formatPrice(stats24.low, this.symbol);
    document.getElementById('tickerVol').textContent = `${stats24.vol.toFixed(0)}`;
    const mins = Math.floor(this.market.fundingCountdownSec / 60);
    const hrs = Math.floor(mins / 60);
    const remM = String(mins % 60).padStart(2, '0');
    document.getElementById('tickerFunding').textContent = `+${(this.market.fundingRate * 100).toFixed(4)}% / 0${hrs}:${remM}`;

    // 3. Chart
    this.chart.setData({
      symbol: this.symbol,
      candles: this.market.candles,
      indicators: this.indicators,
      positions: this.trading.positions,
      openOrders: this.trading.openOrders,
    });

    // 4. Order Book & Trades
    this._renderOrderBook();
    this._renderRecentTrades();

    // 5. Order Panel Preview & Account Health
    document.getElementById('availBalance').textContent = `${acct.available.toFixed(2)} USDT`;
    this._updateOrderPreview();

    document.getElementById('acctWalletBal').textContent = `${acct.walletBalance.toFixed(2)} U`;
    const uEl = document.getElementById('acctUnrealized');
    uEl.textContent = `${acct.unrealizedPnl >= 0 ? '+' : ''}${acct.unrealizedPnl.toFixed(2)} U`;
    uEl.className = acct.unrealizedPnl >= 0 ? 'up' : 'down';
    document.getElementById('acctUsedMargin').textContent = `${acct.usedMargin.toFixed(2)} U`;
    document.getElementById('acctMarginRatio').textContent = `${acct.marginRatio.toFixed(2)}%`;

    const healthBadge = document.getElementById('marginHealthBadge');
    if (acct.marginRatio > 55) {
      healthBadge.className = 'health-badge danger';
      healthBadge.textContent = '高危';
    } else if (acct.marginRatio > 25) {
      healthBadge.className = 'health-badge warn';
      healthBadge.textContent = '注意';
    } else {
      healthBadge.className = 'health-badge safe';
      healthBadge.textContent = '安全';
    }

    // 6. Bottom Dock Tables & Live Coach
    this._renderPositionsTable(pm);
    this._renderOpenOrdersTable();
    this._renderHistoryTable();
    if (document.getElementById('dock-coach').classList.contains('active')) {
      this._renderLiveCoach();
    }

    // 7. Active Scenario HUD
    if (this.activeScenario) this._updateMissionHud();
  }

  _updateChartHud(c, idx, ind) {
    if (!c) return;
    const d = new Date(c.time);
    const chg = c.open ? ((c.close - c.open) / c.open) * 100 : 0;
    const cls = c.close >= c.open ? 'up' : 'down';
    document.getElementById('hudTime').textContent = `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    document.getElementById('hudOpen').textContent = formatPrice(c.open, this.symbol);
    document.getElementById('hudHigh').textContent = formatPrice(c.high, this.symbol);
    document.getElementById('hudLow').textContent = formatPrice(c.low, this.symbol);
    document.getElementById('hudClose').textContent = formatPrice(c.close, this.symbol);
    const chgEl = document.getElementById('hudChg');
    chgEl.textContent = `${chg >= 0 ? '+' : ''}${chg.toFixed(2)}%`;
    chgEl.className = cls;
    document.getElementById('hudVol').textContent = c.volume.toFixed(1);

    const legendEl = document.getElementById('chartIndLegend');
    const parts = [];
    if (this.chart.overlays.ma && ind) {
      if (ind.ma7[idx]) parts.push(`<span style="color:#f0b90b">MA7:${formatPrice(ind.ma7[idx], this.symbol)}</span>`);
      if (ind.ma25[idx]) parts.push(`<span style="color:#e879f9">MA25:${formatPrice(ind.ma25[idx], this.symbol)}</span>`);
      if (ind.ma99[idx]) parts.push(`<span style="color:#38bdf8">MA99:${formatPrice(ind.ma99[idx], this.symbol)}</span>`);
    }
    if (this.chart.overlays.boll && ind?.boll?.mid[idx]) {
      parts.push(`<span style="color:#93c5fd">BOLL(${formatPrice(ind.boll.upper[idx], this.symbol)} / ${formatPrice(ind.boll.mid[idx], this.symbol)} / ${formatPrice(ind.boll.lower[idx], this.symbol)})</span>`);
    }
    legendEl.innerHTML = parts.join('');
  }

  _updateOrderPreview() {
    const margin = Math.max(0, parseFloat(document.getElementById('marginInput').value) || 0);
    const curPrice = this.market.getLastPrice();
    const limitVal = parseFloat(document.getElementById('limitPriceInput').value);
    const refPrice = this.orderType === 'market' ? curPrice : (limitVal || curPrice);
    const notional = margin * this.leverage;
    const qty = refPrice > 0 ? notional / refPrice : 0;
    const feeRate = this.orderType === 'limit' ? MAKER_FEE : TAKER_FEE;

    document.getElementById('notionalDisplay').textContent = `名義價值: ${notional.toFixed(0)} USDT`;
    document.getElementById('estQty').textContent = `${qty.toFixed(4)} ${this.symbol.replace('USDT', '')}`;
    document.getElementById('estFee').textContent = `${(notional * feeRate).toFixed(2)} USDT`;

    const longLiq = estimateLiquidationPrice({
      side: 'long',
      entryPrice: refPrice,
      leverage: this.leverage,
      marginMode: this.marginMode,
      walletBalance: this.trading.walletBalance,
      margin: Math.max(10, margin),
    });
    const shortLiq = estimateLiquidationPrice({
      side: 'short',
      entryPrice: refPrice,
      leverage: this.leverage,
      marginMode: this.marginMode,
      walletBalance: this.trading.walletBalance,
      margin: Math.max(10, margin),
    });

    document.getElementById('estLongLiq').textContent = formatPrice(longLiq, this.symbol);
    document.getElementById('estShortLiq').textContent = formatPrice(shortLiq, this.symbol);

    // TP/SL preview
    const tpRoe = parseFloat(document.getElementById('tpPctInput').value) || 0;
    const slRoe = parseFloat(document.getElementById('slPctInput').value) || 0;
    const longTp = tpRoe > 0 ? formatPrice(refPrice * (1 + tpRoe / 100 / this.leverage), this.symbol) : '--';
    const longSl = slRoe > 0 ? formatPrice(refPrice * (1 - slRoe / 100 / this.leverage), this.symbol) : '--';
    document.getElementById('tpslPreview').textContent = `多單參考 TP: ${longTp} / SL: ${longSl}`;
  }

  _renderOrderBook() {
    const ob = this.market.generateOrderBook();
    const fillLimit = (price) => {
      document.querySelector('.otype-btn[data-otype="limit"]').click();
      document.getElementById('limitPriceInput').value = price;
      this._updateOrderPreview();
    };

    const asksEl = document.getElementById('obAsks');
    asksEl.innerHTML = ob.asks
      .map(
        (r) => `
      <div class="ob-row" data-p="${r.price}">
        <div class="ob-depth ask" style="width:${Math.min(100, (r.total / ob.maxTotal) * 100)}%"></div>
        <span class="down">${formatPrice(r.price, this.symbol)}</span>
        <span>${r.qty.toFixed(2)}</span>
        <span>${r.total.toFixed(1)}</span>
      </div>`
      )
      .join('');

    const bidsEl = document.getElementById('obBids');
    bidsEl.innerHTML = ob.bids
      .map(
        (r) => `
      <div class="ob-row" data-p="${r.price}">
        <div class="ob-depth bid" style="width:${Math.min(100, (r.total / ob.maxTotal) * 100)}%"></div>
        <span class="up">${formatPrice(r.price, this.symbol)}</span>
        <span>${r.qty.toFixed(2)}</span>
        <span>${r.total.toFixed(1)}</span>
      </div>`
      )
      .join('');

    document.getElementById('obMidPrice').textContent = formatPrice(ob.mid, this.symbol);
    document.getElementById('obSpread').textContent = `點差 ${ob.spread}`;

    asksEl.querySelectorAll('.ob-row').forEach((el) => el.addEventListener('click', () => fillLimit(el.dataset.p)));
    bidsEl.querySelectorAll('.ob-row').forEach((el) => el.addEventListener('click', () => fillLimit(el.dataset.p)));
  }

  _renderRecentTrades() {
    const el = document.getElementById('recentTradesList');
    el.innerHTML = this.recentTrades
      .map(
        (t) => `
      <div class="ob-row">
        <span class="${t.isBuy ? 'up' : 'down'}">${formatPrice(t.price, this.symbol)}</span>
        <span>${t.qty.toFixed(3)}</span>
        <span class="muted">${t.time}</span>
      </div>`
      )
      .join('');
  }

  _renderPositionsTable(priceMap) {
    document.getElementById('posCountBadge').textContent = this.trading.positions.length;
    const tbody = document.getElementById('positionsTbody');
    if (!this.trading.positions.length) {
      tbody.innerHTML = `<tr class="empty-row"><td colspan="9">目前沒有持倉 — 可使用右側下單面板練習開多或開空，或點擊上方「🎓 K線即時解盤助手」分析盤勢。</td></tr>`;
      return;
    }

    tbody.innerHTML = this.trading.positions
      .map((p) => {
        const mark = priceMap[p.symbol] ?? p.entryPrice;
        const uPnl = this.trading.calcUnrealizedPnl(p, mark);
        const roe = p.margin > 0 ? (uPnl / p.margin) * 100 : 0;
        const cls = uPnl >= 0 ? 'up' : 'down';
        return `
          <tr class="mono">
            <td>
              <b>${p.symbol}</b>
              <span class="side-pill ${p.side}">${p.side === 'long' ? '多' : '空'} ${p.leverage}x</span>
              <span class="muted" style="font-size:10px">${p.marginMode === 'isolated' ? '逐倉' : '全倉'}</span>
            </td>
            <td>${p.qty.toFixed(4)}</td>
            <td>${formatPrice(p.entryPrice, p.symbol)}</td>
            <td>${formatPrice(mark, p.symbol)}</td>
            <td class="accent">${formatPrice(p.liqPrice, p.symbol)}</td>
            <td>${p.margin.toFixed(2)} U</td>
            <td class="${cls}"><b>${uPnl >= 0 ? '+' : ''}${uPnl.toFixed(2)} U</b> (${roe >= 0 ? '+' : ''}${roe.toFixed(1)}%)</td>
            <td>
              <span class="up">${p.tpPrice ? formatPrice(p.tpPrice, p.symbol) : '--'}</span> /
              <span class="down">${p.slPrice ? formatPrice(p.slPrice, p.symbol) : '--'}</span>
              <button class="btn-xs" data-act="tpsl" data-id="${p.id}" style="margin-left:4px">設</button>
            </td>
            <td>
              <button class="btn-xs" data-act="half" data-id="${p.id}">平50%</button>
              <button class="btn-xs danger-ghost" data-act="close" data-id="${p.id}">全平</button>
            </td>
          </tr>
        `;
      })
      .join('');

    tbody.querySelectorAll('button[data-act]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.id;
        const act = btn.dataset.act;
        const pos = this.trading.positions.find((x) => x.id === id);
        if (!pos) return;
        const mark = priceMap[pos.symbol] ?? pos.entryPrice;
        const nowTime = this.market.candles.at(-1)?.time || Date.now();
        if (act === 'close' || act === 'half') {
          const rec = this.trading.closePosition(id, mark, act === 'half' ? 0.5 : 1, act === 'half' ? '減倉 50%' : '市價平倉', nowTime);
          if (rec) {
            this._savePersistedAccount();
            this._syncAllUI();
            this.toast(`平倉成交：${rec.pnl >= 0 ? '+' : ''}${rec.pnl.toFixed(2)} USDT (${rec.roePct.toFixed(1)}%)`, rec.pnl >= 0 ? 'success' : 'error');
            this.sound.playSfx(rec.pnl >= 0 ? 'win' : 'sl');
            this._handleTradeFunEffect(rec.pnl, rec.roePct);
            if (this.inBattle) this._syncBattleState(`平倉 ${rec.pnl >= 0 ? '+' : ''}${rec.pnl.toFixed(1)}U`);
          }
        } else if (act === 'tpsl') {
          this._openEditTpSlModal(pos);
        }
      });
    });
  }

  _openEditTpSlModal(pos) {
    const modal = document.getElementById('tpslModal');
    const body = document.getElementById('tpslModalBody');
    body.innerHTML = `
      <div style="font-size:12.5px" class="muted">
        正在編輯 <b>${pos.symbol}</b> (${pos.side === 'long' ? '多單' : '空單'} ${pos.leverage}x)，開倉均價 <b class="mono">${formatPrice(pos.entryPrice, pos.symbol)}</b>
      </div>
      <div class="input-group">
        <label>止盈觸發價 (TP) — 留空則取消</label>
        <div class="input-box"><input type="number" step="any" id="editTpInput" value="${pos.tpPrice ?? ''}" placeholder="輸入止盈價" /></div>
      </div>
      <div class="input-group">
        <label>止損觸發價 (SL) — 留空則取消</label>
        <div class="input-box"><input type="number" step="any" id="editSlInput" value="${pos.slPrice ?? ''}" placeholder="輸入止損價" /></div>
      </div>
      <button class="btn-sm btn-accent full-w" id="saveTpSlBtn">儲存止盈 / 止損</button>
    `;
    modal.classList.remove('hidden');
    document.getElementById('saveTpSlBtn').addEventListener('click', () => {
      const tp = parseFloat(document.getElementById('editTpInput').value) || null;
      const sl = parseFloat(document.getElementById('editSlInput').value) || null;
      this.trading.updatePositionTpSl(pos.id, tp, sl);
      modal.classList.add('hidden');
      this._savePersistedAccount();
      this._syncAllUI();
      this.toast('止盈 / 止損已更新並同步顯示於 K 線圖上！', 'success');
    });
  }

  _renderOpenOrdersTable() {
    document.getElementById('orderCountBadge').textContent = this.trading.openOrders.length;
    const tbody = document.getElementById('ordersTbody');
    if (!this.trading.openOrders.length) {
      tbody.innerHTML = `<tr class="empty-row"><td colspan="8">目前沒有掛單委託。</td></tr>`;
      return;
    }
    tbody.innerHTML = this.trading.openOrders
      .map(
        (o) => `
      <tr class="mono">
        <td>${new Date(o.createdAt).toLocaleTimeString('zh-TW', { hour12: false })}</td>
        <td><b>${o.symbol}</b> · ${o.orderType === 'limit' ? '限價單' : '條件單'}</td>
        <td><span class="side-pill ${o.side}">${o.side === 'long' ? '開多' : '開空'}</span></td>
        <td>${o.orderType === 'stop' ? `觸發 ${formatPrice(o.triggerPrice, o.symbol)}` : formatPrice(o.limitPrice, o.symbol)}</td>
        <td>${o.qty.toFixed(4)}</td>
        <td>${o.leverage}x</td>
        <td>${o.tpPrice || '--'} / ${o.slPrice || '--'}</td>
        <td><button class="btn-xs danger-ghost" data-cancel="${o.id}">撤單</button></td>
      </tr>`
      )
      .join('');

    tbody.querySelectorAll('button[data-cancel]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.trading.cancelOrder(btn.dataset.cancel);
        this._savePersistedAccount();
        this._syncAllUI();
        this.toast('已撤銷委託單', 'info');
      });
    });
  }

  _renderHistoryTable() {
    document.getElementById('histCountBadge').textContent = this.trading.tradeHistory.length;
    const tbody = document.getElementById('historyTbody');
    if (!this.trading.tradeHistory.length) {
      tbody.innerHTML = `<tr class="empty-row"><td colspan="8">尚無歷史平倉紀錄。</td></tr>`;
      return;
    }
    tbody.innerHTML = this.trading.tradeHistory
      .slice(0, 30)
      .map((t) => {
        const cls = t.pnl >= 0 ? 'up' : 'down';
        return `
          <tr class="mono">
            <td>${new Date(t.closedAt).toLocaleTimeString('zh-TW', { hour12: false })}</td>
            <td><b>${t.symbol}</b> <span class="side-pill ${t.side}">${t.side === 'long' ? '多' : '空'} ${t.leverage}x</span></td>
            <td>${formatPrice(t.entryPrice, t.symbol)}</td>
            <td>${formatPrice(t.closePrice, t.symbol)}</td>
            <td>${t.qty.toFixed(4)}</td>
            <td class="muted">${t.fee.toFixed(2)} U</td>
            <td class="${cls}"><b>${t.pnl >= 0 ? '+' : ''}${t.pnl.toFixed(2)} U</b> (${t.roePct.toFixed(1)}%)</td>
            <td>${t.reason}</td>
          </tr>`;
      })
      .join('');
  }

  _renderLiveCoach() {
    const analysis = analyzeMarketForCoach(this.market.candles, this.indicators);
    const biasCol = analysis.trendBias === 'bull' ? 'up' : analysis.trendBias === 'bear' ? 'down' : 'accent';
    const el = document.getElementById('liveCoachContent');
    el.innerHTML = `
      <div class="coach-card">
        <h4><span>1. 均線與趨勢結構診斷</span><span class="${biasCol}">${this.symbol} · ${this.timeframe}</span></h4>
        <div class="coach-signal ${biasCol}">${analysis.trendTitle}</div>
        <div class="coach-text">${analysis.trendDetail}</div>
        <div class="coach-text mono" style="margin-top:6px">
          近40根區間支撐：<b class="up">${formatPrice(analysis.srLevels.support, this.symbol)}</b> ｜ 阻力：<b class="down">${formatPrice(analysis.srLevels.resistance, this.symbol)}</b>
        </div>
      </div>

      <div class="coach-card">
        <h4><span>2. 動能與指標綜合解讀</span><span class="muted">MACD / RSI / BOLL</span></h4>
        <div class="coach-signal accent">${analysis.momentumTitle}</div>
        <div class="coach-text">${analysis.momentumDetail}</div>
      </div>

      <div class="coach-card">
        <h4><span>3. 近期自動偵測 K 線形態</span><span class="muted">近 20 根</span></h4>
        <div class="coach-pattern-list">
          ${
            analysis.recentPatterns.length
              ? analysis.recentPatterns
                  .map(
                    (p) => `
                  <div class="coach-pattern-item ${p.bias}">
                    <span><b>${p.name}</b> (${p.bias === 'bull' ? '偏多' : p.bias === 'bear' ? '偏空' : '變盤'})</span>
                    <span class="mono muted">${p.barsAgo === 0 ? '最新K線' : `${p.barsAgo} 根前`} @ ${formatPrice(p.price, this.symbol)}</span>
                  </div>`
                  )
                  .join('')
              : '<div class="coach-text">近 20 根尚未偵測到極端反轉形態，請觀察均線方向與量能變化。</div>'
          }
        </div>
      </div>
    `;
  }

  /* ==================== SCENARIO MISSIONS ==================== */
  _renderScenariosGrid() {
    const passedCount = Object.keys(this.scenarioGrades).length;
    document.getElementById('scenarioSummaryBadge').textContent = `通關進度：${passedCount} / ${SCENARIOS.length}`;
    const grid = document.getElementById('scenariosGrid');
    grid.innerHTML = SCENARIOS.map((sc) => {
      const grade = this.scenarioGrades[sc.id];
      const stars = '★'.repeat(sc.difficulty) + '☆'.repeat(3 - sc.difficulty);
      return `
        <div class="scenario-card">
          <div class="scenario-top">
            <span class="difficulty-stars">難度 ${stars} · ${sc.symbol} (${sc.timeframe})</span>
            ${grade ? `<span class="grade-pill">最佳評級 ${grade}</span>` : '<span class="muted" style="font-size:11px">未挑戰</span>'}
          </div>
          <h3 style="font-size:15px">${sc.title}</h3>
          <p class="muted" style="font-size:12.5px">${sc.brief}</p>
          <div class="scenario-tags">${sc.tags.map((t) => `<span class="scenario-tag">${t}</span>`).join('')}</div>
          <div class="scenario-objectives">
            <strong style="color:var(--text-primary);margin-bottom:2px">通關檢核條件：</strong>
            <span>• 收益率 ≥ +${sc.objectives.minReturnPct}%</span>
            <span>• 最大回撤 ≤ ${sc.objectives.maxDrawdownPct}% 且全程 0 爆倉</span>
            <span>• 至少完成 ${sc.objectives.minTrades} 筆交易且有設定止損保護</span>
          </div>
          <button class="btn-sm btn-accent full-w" data-start-sc="${sc.id}" style="margin-top:auto">
            ${grade ? '🔁 重新挑戰此劇本' : '▶ 開始實戰演練'}
          </button>
        </div>
      `;
    }).join('');

    grid.querySelectorAll('button[data-start-sc]').forEach((btn) => {
      btn.addEventListener('click', () => this.startScenario(btn.dataset.startSc));
    });
  }

  startScenario(scenarioId) {
    const sc = SCENARIOS.find((s) => s.id === scenarioId);
    if (!sc) return;

    // Backup main account if not already inside a scenario
    if (!this.activeScenario) {
      this.scenarioSnapshot = this.trading.serialize();
    }

    this.activeScenario = sc;
    this.feedMode = 'sim';
    this.liveFeed.disconnect();
    document.getElementById('modeSimBtn').classList.add('active');
    document.getElementById('modeLiveBtn').classList.remove('active', 'live-on');
    document.getElementById('playbackControls').classList.remove('hidden');

    this.symbol = sc.symbol;
    this.timeframe = sc.timeframe;
    document.getElementById('symbolSelect').value = this.symbol;
    document.querySelectorAll('.tf-btn').forEach((b) => b.classList.toggle('active', b.dataset.tf === this.timeframe));

    const { initial, future } = sc.buildData();
    this.market.loadScenarioCandles(sc.symbol, sc.timeframe, initial, future);
    this.trading.reset(10000);
    this.chart.clearDrawings();
    this.chart.resetZoom();

    // Pause initially so user can inspect the chart & plan entry first!
    this.isPlaying = false;
    this._updatePlaybackBtn();

    document.getElementById('missionHud').classList.remove('hidden');
    document.getElementById('missionHudTitle').textContent = sc.title;
    document.getElementById('missionHudGoal').textContent = `💡 提示：${sc.hint}`;

    this.switchView('trade');
    this._recomputeAndSync();
    this.toast(`已進入「${sc.title}」！目前行情已暫停，看準後可下單再按 ▶ 播放或 +1根K線推進`, 'info');
  }

  _updateMissionHud() {
    const sc = this.activeScenario;
    if (!sc) return;
    const stats = this.trading.getAnalytics(this._priceMap());
    const ret = stats.summary.totalPnlPct;
    const dd = stats.summary.maxDrawdownPct;
    const remBars = this.market.scriptedQueue ? Math.max(0, this.market.scriptedQueue.length - this.market.scriptedIdx) : 0;
    const usedSl = this.trading.positions.some((p) => p.hadStopLoss) || this.trading.tradeHistory.some((t) => t.hadStopLoss);

    document.getElementById('missionHudProgress').innerHTML = `
      <span class="mission-chip mono">剩餘K線: ${remBars}</span>
      <span class="mission-chip mono ${ret >= sc.objectives.minReturnPct ? 'pass' : ''}">收益: ${ret >= 0 ? '+' : ''}${ret.toFixed(2)}% (目標 ≥${sc.objectives.minReturnPct}%)</span>
      <span class="mission-chip mono ${dd <= sc.objectives.maxDrawdownPct ? 'pass' : 'fail'}">最大回撤: ${dd.toFixed(1)}%</span>
      <span class="mission-chip ${usedSl ? 'pass' : ''}">止損紀錄: ${usedSl ? '✓' : '待設定'}</span>
    `;
  }

  _finishScenario() {
    const sc = this.activeScenario;
    if (!sc) return;

    // Close open positions at current mark price for fair settlement
    if (this.trading.positions.length) {
      this.trading.closeAllPositions(this._priceMap(), this.market.candles.at(-1)?.time || Date.now());
    }

    const stats = this.trading.getAnalytics(this._priceMap());
    const ret = stats.summary.totalPnlPct;
    const dd = stats.summary.maxDrawdownPct;
    const noLiq = this.trading.liquidationCount === 0;
    const usedSl = this.trading.tradeHistory.some((t) => t.hadStopLoss);
    const enoughTrades = stats.totalTrades >= sc.objectives.minTrades;

    let score = 0;
    if (ret >= sc.objectives.minReturnPct) score += 40;
    else if (ret > 0) score += 20;
    if (dd <= sc.objectives.maxDrawdownPct) score += 20;
    if (noLiq) score += 20;
    if (usedSl) score += 10;
    if (enoughTrades) score += 10;

    let grade = 'C';
    if (score >= 95 && ret >= sc.objectives.minReturnPct * 1.5) grade = 'S';
    else if (score >= 90) grade = 'A';
    else if (score >= 70) grade = 'B';

    const passed = grade === 'S' || grade === 'A' || grade === 'B';
    if (passed) {
      const rankOrder = { S: 4, A: 3, B: 2, C: 1 };
      if (!this.scenarioGrades[sc.id] || rankOrder[grade] > rankOrder[this.scenarioGrades[sc.id]]) {
        this.scenarioGrades[sc.id] = grade;
        localStorage.setItem(STORAGE_KEY_SCENARIOS, JSON.stringify(this.scenarioGrades));
      }
    }

    document.getElementById('missionResultBody').innerHTML = `
      <div style="text-align:center;padding:8px 0">
        <div style="font-size:44px;font-weight:900;color:${passed ? 'var(--accent)' : 'var(--down)'}">${grade} 級</div>
        <div style="font-size:14px;font-weight:700;margin-top:4px">${passed ? '🎉 恭喜通關實戰演練！' : '💪 尚未達標，建議複盤後再挑戰！'}</div>
      </div>
      <div class="calc-result-box mono">
        <div class="calc-res-row"><span>最終收益率</span><b class="${ret >= 0 ? 'up' : 'down'}">${ret >= 0 ? '+' : ''}${ret.toFixed(2)}% (目標 ≥${sc.objectives.minReturnPct}%)</b></div>
        <div class="calc-res-row"><span>最大回撤控制</span><b class="${dd <= sc.objectives.maxDrawdownPct ? 'up' : 'down'}">-${dd.toFixed(2)}% (上限 ${sc.objectives.maxDrawdownPct}%)</b></div>
        <div class="calc-res-row"><span>爆倉次數</span><b class="${noLiq ? 'up' : 'down'}">${this.trading.liquidationCount} 次</b></div>
        <div class="calc-res-row"><span>止損紀律執行</span><b class="${usedSl ? 'up' : 'down'}">${usedSl ? '✓ 已落實止損' : '✕ 未設定止損'}</b></div>
        <div class="calc-res-row"><span>總成交筆數 / 勝率</span><b>${stats.totalTrades} 筆 / ${stats.winRate.toFixed(0)}%</b></div>
      </div>
      <div style="display:flex;gap:8px;margin-top:6px">
        <button class="btn-sm btn-ghost full-w" id="retryScBtn">🔁 再挑戰一次</button>
        <button class="btn-sm btn-accent full-w" id="exitScFromModalBtn">返回自由練習</button>
      </div>
    `;
    document.getElementById('missionResultModal').classList.remove('hidden');

    document.getElementById('retryScBtn').addEventListener('click', () => {
      document.getElementById('missionResultModal').classList.add('hidden');
      this.startScenario(sc.id);
    });
    document.getElementById('exitScFromModalBtn').addEventListener('click', () => {
      document.getElementById('missionResultModal').classList.add('hidden');
      this._exitScenario();
    });
  }

  _exitScenario() {
    this.activeScenario = null;
    document.getElementById('missionHud').classList.add('hidden');
    if (this.scenarioSnapshot) {
      this.trading.deserialize(this.scenarioSnapshot);
      this.scenarioSnapshot = null;
    }
    this.isPlaying = true;
    this._updatePlaybackBtn();
    this.market.reset(this.symbol, this.timeframe);
    this._recomputeAndSync();
    this.toast('已返回自由模擬交易帳戶', 'info');
  }

  _exportJournal() {
    const data = JSON.stringify(this.trading.serialize(), null, 2);
    const blob = new Blob([data], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `kpulse-trade-journal-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    this.toast('已匯出交易紀錄 JSON 檔案！', 'success');
  }

  /* ==================== MULTIPLAYER BATTLE ARENA ==================== */
  _initMultiplayer() {
    this.mpClient = new MultiplayerClient();
    this.battleView = new BattleViewController({
      containerEl: document.getElementById('view-battle'),
      client: this.mpClient,
      onToast: (m, t) => this.toast(m, t),
    });

    this.mpClient.on('room_update', (room) => {
      if (!this.inBattle) this.battleView.render();
      else {
        this.battleState = { ...this.battleState, players: room.players, feed: room.feed };
        this._renderBattleLiveUI();
      }
    });

    this.mpClient.on('match_start', (room) => {
      this._enterBattleArena(room);
    });

    this.mpClient.on('candle_tick', (payload) => {
      if (!this.inBattle) return;
      this.market.candles.push(payload.candle);
      if (this.market.candles.length > 350) this.market.candles.shift();
      this._processMarketTick(payload.candle);
      this.battleState = {
        remainingSec: payload.remainingSec,
        players: payload.players,
        feed: payload.feed,
      };
      this._renderBattleLiveUI();
      this._syncBattleState();
    });

    this.mpClient.on('match_end', (room) => {
      if (!this.inBattle) return;
      if (this.trading.positions.length) {
        this.trading.closeAllPositions(this._priceMap(), this.market.candles.at(-1)?.time || Date.now());
      }
      this._syncAllUI();
      this._syncBattleState('結算完成');
      this._showBattlePodium(room);
    });
  }

  _enterBattleArena(room) {
    if (this.activeScenario) this._exitScenario();
    if (!this.inBattle) this.battleSnapshot = this.trading.serialize();

    this.inBattle = true;
    this.feedMode = 'battle';
    this.liveFeed.disconnect();
    this.isPlaying = false;

    this.symbol = room.symbol;
    this.timeframe = room.timeframe;
    document.getElementById('symbolSelect').value = this.symbol;
    document.querySelectorAll('.tf-btn').forEach((b) => b.classList.toggle('active', b.dataset.tf === this.timeframe));
    document.getElementById('playbackControls').classList.add('hidden');
    document.getElementById('feedStatusDot').className = 'connection-dot live';
    document.getElementById('feedStatusText').textContent = `多人同步 (${room.id})`;

    this.market.candles = room.candles.map((c) => ({ ...c }));
    this.trading.reset(room.initialBalance);
    this.chart.clearDrawings();
    this.chart.resetZoom();

    document.getElementById('battleHud').classList.remove('hidden');
    document.getElementById('battleHudRoom').textContent = `房間 ${room.id} · ${room.symbol}`;
    document.getElementById('dockBattleTab').classList.remove('hidden');
    document.getElementById('dockBattleTab').click();

    this.battleState = {
      remainingSec: room.remainingSec,
      players: room.players,
      feed: room.feed,
    };

    this.switchView('trade');
    this._recomputeAndSync();
    this._renderBattleLiveUI();
    this._checkAchievements(true);
    this.toast(`⚔️ 多人對戰開始！所有玩家同步觀看同一條 ${room.symbol} K 線！`, 'success');
  }

  _syncBattleState(eventText = '') {
    if (!this.inBattle) return;
    const stats = this.trading.getAnalytics(this._priceMap());
    const pos = this.trading.positions[0];
    this.mpClient.syncState({
      equity: stats.summary.equity,
      roePct: stats.summary.totalPnlPct,
      maxDrawdownPct: stats.summary.maxDrawdownPct,
      tradeCount: stats.totalTrades,
      winCount: stats.winCount,
      liquidated: this.trading.liquidationCount > 0 && stats.summary.equity < 50,
      positionSide: pos ? pos.side : null,
      eventText,
    });
  }

  _renderBattleLiveUI() {
    if (!this.battleState) return;
    const { remainingSec, players = [], feed = [] } = this.battleState;
    const mm = String(Math.floor(remainingSec / 60)).padStart(2, '0');
    const ss = String(remainingSec % 60).padStart(2, '0');
    document.getElementById('battleHudTimer').textContent = `⏱ ${mm}:${ss}`;

    const top3Html = players
      .slice(0, 4)
      .map((p) => {
        const isMe = p.id === this.mpClient.playerId;
        const cls = p.roePct >= 0 ? 'pass' : 'fail';
        return `<span class="mission-chip mono ${cls}" style="${isMe ? 'border-width:2px;font-weight:700' : ''}">
          #${p.rank} ${isMe ? '你' : p.name}: ${p.roePct >= 0 ? '+' : ''}${p.roePct.toFixed(1)}%
        </span>`;
      })
      .join('');
    document.getElementById('battleHudTop3').innerHTML = top3Html;

    const dockEl = document.getElementById('battleDockContent');
    if (!dockEl) return;
    dockEl.innerHTML = `
      <div class="battle-mini-table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>排名</th>
              <th>選手</th>
              <th>方向</th>
              <th>總權益</th>
              <th>ROE%</th>
              <th>交易數</th>
              <th>最新動態</th>
            </tr>
          </thead>
          <tbody>
            ${players
              .map((p) => {
                const isMe = p.id === this.mpClient.playerId;
                const cls = p.roePct >= 0 ? 'up' : 'down';
                return `
                  <tr class="mono" style="${isMe ? 'background:rgba(240,185,11,0.08)' : ''}">
                    <td><b>#${p.rank}</b></td>
                    <td><b>${p.name}</b> ${isMe ? '<span class="tag-pill">你</span>' : ''}</td>
                    <td>${p.liquidated ? '<span class="down">💥 爆倉</span>' : p.positionSide ? `<span class="side-pill ${p.positionSide}">${p.positionSide === 'long' ? '多' : '空'}</span>` : '<span class="muted">空倉</span>'}</td>
                    <td>${p.equity.toFixed(1)} U</td>
                    <td class="${cls}"><b>${p.roePct >= 0 ? '+' : ''}${p.roePct.toFixed(2)}%</b></td>
                    <td>${p.tradeCount}</td>
                    <td class="muted">${p.lastAction || '--'}</td>
                  </tr>`;
              })
              .join('')}
          </tbody>
        </table>
      </div>
      <div class="battle-dock-feed">
        <div class="battle-feed-box" style="flex:1">
          ${feed.map((f) => `<div class="feed-line"><span class="muted mono">[${f.time}]</span> ${f.text}</div>`).join('')}
        </div>
        <div class="taunt-bar">
          ${BATTLE_TAUNTS.map((t) => `<button class="taunt-btn" data-taunt="${t}">${t}</button>`).join('')}
        </div>
        <div style="display:flex;gap:6px">
          <div class="input-box" style="flex:1"><input type="text" id="arenaChatInput" placeholder="傳送戰場訊息..." /></div>
          <button class="btn-xs btn-accent" id="arenaChatSendBtn">發送</button>
        </div>
      </div>
    `;

    const sendArenaChat = async () => {
      const inp = document.getElementById('arenaChatInput');
      if (!inp?.value.trim()) return;
      await this.mpClient.sendChat(inp.value.trim());
      inp.value = '';
    };
    document.getElementById('arenaChatSendBtn')?.addEventListener('click', sendArenaChat);
    document.getElementById('arenaChatInput')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') sendArenaChat();
    });
    dockEl.querySelectorAll('.taunt-btn').forEach((btn) => {
      btn.addEventListener('click', () => this.mpClient.sendChat(btn.dataset.taunt));
    });
  }

  _showBattlePodium(room) {
    const players = room.players || [];
    const me = players.find((p) => p.id === this.mpClient.playerId);
    const medals = ['🥇', '🥈', '🥉'];
    document.getElementById('battleResultBody').innerHTML = `
      <div style="text-align:center;padding:6px 0">
        <div style="font-size:32px;font-weight:900;color:var(--accent)">
          ${me ? `你獲得第 ${me.rank} 名！` : '對戰結算完成'}
        </div>
        <div class="muted" style="margin-top:4px">標的：${room.symbol} (${room.timeframe}) ｜ 房間 ${room.id}</div>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr><th>名次</th><th>選手</th><th>最終權益</th><th>收益率 (ROE%)</th><th>最大回撤</th><th>交易筆數</th></tr>
          </thead>
          <tbody>
            ${players
              .map((p, idx) => {
                const isMe = p.id === this.mpClient.playerId;
                const cls = p.roePct >= 0 ? 'up' : 'down';
                return `
                  <tr class="mono" style="${isMe ? 'background:rgba(240,185,11,0.1)' : ''}">
                    <td><b>${medals[idx] || `#${p.rank}`}</b></td>
                    <td><b>${p.name}</b> ${isMe ? '(你)' : ''}</td>
                    <td>${p.equity.toFixed(2)} U</td>
                    <td class="${cls}"><b>${p.roePct >= 0 ? '+' : ''}${p.roePct.toFixed(2)}%</b></td>
                    <td class="down">-${p.maxDrawdownPct.toFixed(1)}%</td>
                    <td>${p.tradeCount}</td>
                  </tr>`;
              })
              .join('')}
          </tbody>
        </table>
      </div>
      <div style="display:flex;gap:8px;margin-top:10px">
        <button class="btn-sm btn-ghost full-w" id="battleBackLobbyBtn">返回對戰大廳</button>
        <button class="btn-sm btn-accent full-w" id="battleExitArenaBtn">回到自由練習台</button>
      </div>
    `;
    document.getElementById('battleResultModal').classList.remove('hidden');

    document.getElementById('battleBackLobbyBtn').addEventListener('click', () => {
      document.getElementById('battleResultModal').classList.add('hidden');
      this._exitBattle(true);
    });
    document.getElementById('battleExitArenaBtn').addEventListener('click', () => {
      document.getElementById('battleResultModal').classList.add('hidden');
      this._exitBattle(false);
    });
  }

  _handleTradeFunEffect(pnl, roePct) {
    if (pnl > 0) {
      this.winStreak++;
      if (roePct >= 10 || this.winStreak >= 3) launchConfetti();
      if (this.winStreak >= 2) {
        const titles = { 2: '二連勝！手感不錯 🔥', 3: '三連勝！盤感發燙 ⚡', 5: '五連勝！華爾街之狼 👑' };
        this.toast(titles[this.winStreak] || `🔥 ${this.winStreak} 連勝制霸中！`, 'success');
      }
    } else {
      this.winStreak = 0;
    }
    this._updateStreakPill();
    this._checkAchievements();
  }

  _updateStreakPill() {
    const pill = document.getElementById('streakPill');
    if (!pill) return;
    if (this.winStreak >= 2) {
      pill.textContent = `🔥 ${this.winStreak}連勝`;
      pill.classList.remove('hidden');
    } else {
      pill.classList.add('hidden');
    }
  }

  _checkAchievements(joinedBattle = false) {
    const completedLessonsCount = JSON.parse(localStorage.getItem('kpulse_completed_lessons') || '[]').length;
    const { newlyUnlocked } = evaluateAchievements({
      tradeHistory: this.trading.tradeHistory,
      winStreak: this.winStreak,
      completedLessonsCount,
      joinedBattle,
    });
    newlyUnlocked.forEach((b) => {
      this.sound.playSfx('achievement');
      launchConfetti();
      this.toast(`🏅 解鎖新成就【${b.icon} ${b.title}】：${b.desc}`, 'success');
    });
  }

  async _exitBattle(goLobby = false) {
    this.inBattle = false;
    await this.mpClient.leaveRoom();
    document.getElementById('battleHud').classList.add('hidden');
    document.getElementById('dockBattleTab').classList.add('hidden');
    document.querySelector('.dock-tab[data-dock="positions"]')?.click();
    document.getElementById('playbackControls').classList.remove('hidden');
    document.getElementById('feedStatusDot').className = 'connection-dot sim';
    document.getElementById('feedStatusText').textContent = '本地高仿真引擎';

    if (this.battleSnapshot) {
      this.trading.deserialize(this.battleSnapshot);
      this.battleSnapshot = null;
    }
    this.feedMode = 'sim';
    this.isPlaying = true;
    this._updatePlaybackBtn();
    this.market.reset(this.symbol, this.timeframe);
    this._recomputeAndSync();

    if (goLobby) this.switchView('battle');
    this.toast('已離開多人對戰房間，恢復自由模擬帳戶', 'info');
  }

  /* ==================== CLOUD ACCOUNT & D1 SYNC ==================== */
  async _initAuth() {
    this.auth = new AuthClient();
    const restored = await this.auth.restoreSession();
    if (restored?.user) {
      this._applyCloudState(restored.state);
      this._updateAuthButton();
      this.toast(`歡迎回來，${restored.user.nickname}（已連線雲端帳號）`, 'success');
    } else {
      this._updateAuthButton();
    }
  }

  _updateAuthButton() {
    const btn = document.getElementById('openAuthBtn');
    if (!btn) return;
    if (this.auth?.isLoggedIn()) {
      btn.textContent = `👤 ${this.auth.user.nickname}`;
      btn.classList.add('up');
    } else {
      btn.textContent = '👤 登入 / 註冊';
      btn.classList.remove('up');
    }
  }

  _applyCloudState(state) {
    if (!state) return;
    try {
      if (state.tradingJson) {
        const parsed = typeof state.tradingJson === 'string' ? JSON.parse(state.tradingJson) : state.tradingJson;
        if (parsed && typeof parsed.walletBalance === 'number') {
          this.trading.deserialize(parsed);
          localStorage.setItem(STORAGE_KEY_TRADING, JSON.stringify(parsed));
        }
      }
      if (state.academyJson) {
        const ac = typeof state.academyJson === 'string' ? JSON.parse(state.academyJson) : state.academyJson;
        if (ac?.completedLessons) localStorage.setItem('kpulse_completed_lessons', JSON.stringify(ac.completedLessons));
        if (ac?.quizStats) localStorage.setItem('kpulse_quiz_stats', JSON.stringify(ac.quizStats));
        if (ac?.scenarioGrades) {
          this.scenarioGrades = ac.scenarioGrades;
          localStorage.setItem(STORAGE_KEY_SCENARIOS, JSON.stringify(ac.scenarioGrades));
        }
      }
      this._syncAllUI();
    } catch (_) {}
  }

  async _syncCloudAccount(showToast = false) {
    if (!this.auth?.isLoggedIn()) return;
    try {
      const stats = this.trading.getAnalytics(this._priceMap());
      const academyJson = {
        completedLessons: JSON.parse(localStorage.getItem('kpulse_completed_lessons') || '[]'),
        quizStats: JSON.parse(localStorage.getItem('kpulse_quiz_stats') || '{}'),
        scenarioGrades: this.scenarioGrades,
      };
      await this.auth.syncState({
        equity: +stats.summary.equity.toFixed(2),
        totalPnlPct: +stats.summary.totalPnlPct.toFixed(2),
        totalTrades: stats.totalTrades,
        winRate: +stats.winRate.toFixed(1),
        tradingJson: this.trading.serialize(),
        academyJson,
      });
      if (showToast) this.toast('已將交易資金與學習戰績同步至雲端資料庫！', 'success');
    } catch (e) {
      if (showToast) this.toast(`雲端同步失敗: ${e.message}`, 'error');
    }
  }

  _openAuthModal(tab = null) {
    const modal = document.getElementById('authModal');
    const body = document.getElementById('authModalBody');
    modal.classList.remove('hidden');

    const activeTab = tab || (this.auth.isLoggedIn() ? 'profile' : 'login');

    if (this.auth.isLoggedIn() && activeTab === 'profile') {
      body.innerHTML = `
        <div class="calc-tabs" style="grid-template-columns:1fr 1fr">
          <button class="calc-tab-btn active" id="authTabProfile">我的帳號</button>
          <button class="calc-tab-btn" id="authTabBoard">🏆 全站收益榜</button>
        </div>
        <div class="calc-result-box mono">
          <div class="calc-res-row"><span>帳號名稱</span><b>@${this.auth.user.username}</b></div>
          <div class="calc-res-row"><span>顯示暱稱</span><b class="accent">${this.auth.user.nickname}</b></div>
          <div class="calc-res-row"><span>資料庫引擎</span><span class="up">${this.auth.backend === 'cloudflare-d1' ? 'Cloudflare D1' : '本機持久化資料庫'}</span></div>
        </div>
        <div style="display:flex;gap:8px">
          <button class="btn-sm btn-accent full-w" id="manualCloudSyncBtn">☁️ 立即同步最新戰績</button>
          <button class="btn-sm danger-ghost full-w" id="logoutBtn">登出帳號</button>
        </div>
      `;
      document.getElementById('authTabBoard').addEventListener('click', () => this._openAuthModal('board'));
      document.getElementById('manualCloudSyncBtn').addEventListener('click', () => this._syncCloudAccount(true));
      document.getElementById('logoutBtn').addEventListener('click', async () => {
        await this.auth.logout();
        this._updateAuthButton();
        modal.classList.add('hidden');
        this.toast('已登出雲端帳號', 'info');
      });
      return;
    }

    if (activeTab === 'board') {
      body.innerHTML = `
        <div class="calc-tabs" style="grid-template-columns:1fr 1fr">
          <button class="calc-tab-btn" id="authTabBack">${this.auth.isLoggedIn() ? '我的帳號' : '登入 / 註冊'}</button>
          <button class="calc-tab-btn active">🏆 全站收益榜</button>
        </div>
        <div id="globalBoardList" class="muted" style="text-align:center;padding:20px">載入排行榜中...</div>
      `;
      document.getElementById('authTabBack').addEventListener('click', () => this._openAuthModal(this.auth.isLoggedIn() ? 'profile' : 'login'));
      this.auth.fetchLeaderboard()
        .then((res) => {
          const rows = res.leaderboard || [];
          document.getElementById('globalBoardList').innerHTML = rows.length
            ? `<div class="table-wrap"><table class="data-table">
                <thead><tr><th>#</th><th>交易員</th><th>總權益</th><th>報酬率</th><th>勝率</th></tr></thead>
                <tbody>${rows.map((r, i) => `
                  <tr class="mono">
                    <td><b>#${i + 1}</b></td>
                    <td>${r.nickname}</td>
                    <td>${Number(r.equity).toFixed(0)} U</td>
                    <td class="${r.total_pnl_pct >= 0 ? 'up' : 'down'}">${r.total_pnl_pct >= 0 ? '+' : ''}${Number(r.total_pnl_pct).toFixed(1)}%</td>
                    <td>${Number(r.win_rate).toFixed(0)}%</td>
                  </tr>`).join('')}
                </tbody></table></div>`
            : '目前尚無註冊交易員上榜。';
        })
        .catch((e) => {
          document.getElementById('globalBoardList').textContent = `載入失敗: ${e.message}`;
        });
      return;
    }

    const isReg = activeTab === 'register';
    body.innerHTML = `
      <div class="calc-tabs">
        <button class="calc-tab-btn ${!isReg ? 'active' : ''}" id="tabLoginBtn">登入帳號</button>
        <button class="calc-tab-btn ${isReg ? 'active' : ''}" id="tabRegBtn">註冊新帳號</button>
        <button class="calc-tab-btn" id="tabBoardBtn">🏆 收益榜</button>
      </div>
      <div style="display:flex;flex-direction:column;gap:10px">
        <div class="input-group">
          <label>帳號 (3~20 碼英數字或底線)</label>
          <div class="input-box"><input type="text" id="authUserInput" placeholder="例如 trader888" autocomplete="username" /></div>
        </div>
        ${
          isReg
            ? `<div class="input-group">
                <label>顯示暱稱</label>
                <div class="input-box"><input type="text" id="authNickInput" placeholder="例如 幣圈戰神" maxlength="20" /></div>
              </div>`
            : ''
        }
        <div class="input-group">
          <label>密碼 (至少 6 碼)</label>
          <div class="input-box"><input type="password" id="authPassInput" placeholder="輸入密碼" autocomplete="${isReg ? 'new-password' : 'current-password'}" /></div>
        </div>
        <button class="btn-sm btn-accent full-w" id="authSubmitBtn" style="padding:10px;font-size:13.5px">
          ${isReg ? '🚀 建立帳號並同步當前進度' : '🔓 登入並載入雲端戰績'}
        </button>
      </div>
    `;

    document.getElementById('tabLoginBtn').addEventListener('click', () => this._openAuthModal('login'));
    document.getElementById('tabRegBtn').addEventListener('click', () => this._openAuthModal('register'));
    document.getElementById('tabBoardBtn').addEventListener('click', () => this._openAuthModal('board'));

    document.getElementById('authSubmitBtn').addEventListener('click', async () => {
      const username = document.getElementById('authUserInput').value.trim();
      const password = document.getElementById('authPassInput').value;
      try {
        if (isReg) {
          const nickname = document.getElementById('authNickInput').value.trim() || username;
          await this.auth.register({
            username,
            nickname,
            password,
            tradingJson: JSON.stringify(this.trading.serialize()),
            academyJson: JSON.stringify({
              completedLessons: JSON.parse(localStorage.getItem('kpulse_completed_lessons') || '[]'),
              quizStats: JSON.parse(localStorage.getItem('kpulse_quiz_stats') || '{}'),
              scenarioGrades: this.scenarioGrades,
            }),
          });
          this.toast(`帳號 @${username} 註冊成功！已自動開啟雲端同步`, 'success');
        } else {
          const res = await this.auth.login({ username, password });
          this._applyCloudState(res.state);
          this.toast(`登入成功！歡迎回來，${res.user.nickname}`, 'success');
        }
        this._updateAuthButton();
        modal.classList.add('hidden');
      } catch (e) {
        this.toast(e.message, 'error');
      }
    });
  }
}

window.addEventListener('DOMContentLoaded', () => {
  window.__kpulse = new KPulseApp();
});

