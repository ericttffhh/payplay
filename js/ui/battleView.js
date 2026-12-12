/**
 * Multiplayer Battle Lobby, Waiting Room, Live Arena Leaderboard & Podium UI
 */

export class BattleViewController {
  constructor({ containerEl, client, onToast, onEnterMatch }) {
    this.containerEl = containerEl;
    this.client = client;
    this.onToast = onToast;
    this.onEnterMatch = onEnterMatch;
    this.nickname = localStorage.getItem('kpulse_nickname') || `交易員${Math.floor(100 + Math.random() * 899)}`;
    this.publicRooms = [];
    this.serverOnline = true;
    this.refreshTimer = null;

    // Auto-fill ?room=CODE from invite URL
    const urlParams = new URLSearchParams(window.location.search);
    this.prefillRoom = (urlParams.get('room') || '').toUpperCase();
  }

  async refreshRooms() {
    try {
      const data = await this.client.listRooms();
      this.publicRooms = data.rooms || [];
      this.serverOnline = true;
    } catch (_) {
      this.serverOnline = false;
    }
    this.render();
  }

  render() {
    if (this.client.roomId && this.client.room) {
      this._renderWaitingRoom();
    } else {
      this._renderLobby();
    }
  }

  _renderLobby() {
    this.containerEl.innerHTML = `
      <div class="battle-wrapper">
        <div class="section-hero">
          <div>
            <h1>⚔️ 多人即時合約對戰競技場</h1>
            <p>所有參賽者同步觀看同一條 K 線即時跳動！限時內拼收益率、風控與零爆倉生存力。</p>
          </div>
          <div class="battle-status-pill ${this.serverOnline ? 'online' : 'offline'}">
            ${this.serverOnline ? '🟢 對戰伺服器已連線' : '🔴 需透過 ruby server.rb 啟動對戰伺服器'}
          </div>
        </div>

        ${
          !this.serverOnline
            ? `
          <div class="lesson-card warn-card" style="margin-bottom:18px">
            <h3>⚠️ 偵測到目前是純靜態伺服器模式</h3>
            <p class="muted" style="margin-top:4px">
              要啟用多人連線對戰，請在專案資料夾改執行：<code class="mono" style="color:var(--accent)">ruby server.rb</code>，再重新整理此頁面即可！
            </p>
          </div>`
            : ''
        }

        <div class="battle-lobby-grid">
          <!-- Left: Player Profile & Create Room -->
          <div class="panel-card">
            <h3>🏠 建立新對戰房間</h3>
            <div style="display:flex;flex-direction:column;gap:12px">
              <div class="input-group">
                <label>你的交易員暱稱</label>
                <div class="input-box"><input type="text" id="battleNickInput" value="${this.nickname}" maxlength="18" /></div>
              </div>

              <div class="calc-grid">
                <div class="input-group">
                  <label>對戰標的</label>
                  <select id="bSymbol" class="symbol-select" style="width:100%">
                    <option value="BTCUSDT">BTCUSDT 永續</option>
                    <option value="ETHUSDT">ETHUSDT 永續</option>
                    <option value="SOLUSDT">SOLUSDT 永續</option>
                    <option value="BNBUSDT">BNBUSDT 永續</option>
                  </select>
                </div>
                <div class="input-group">
                  <label>K 線週期</label>
                  <select id="bTimeframe" class="symbol-select" style="width:100%">
                    <option value="1m">1m</option>
                    <option value="5m">5m</option>
                    <option value="15m" selected>15m</option>
                    <option value="1H">1H</option>
                  </select>
                </div>
                <div class="input-group">
                  <label>比賽時長</label>
                  <select id="bDuration" class="symbol-select" style="width:100%">
                    <option value="120">2 分鐘 (閃電戰)</option>
                    <option value="180" selected>3 分鐘 (標準賽)</option>
                    <option value="300">5 分鐘 (耐力賽)</option>
                  </select>
                </div>
                <div class="input-group">
                  <label>行情推進速度</label>
                  <select id="bSpeed" class="symbol-select" style="width:100%">
                    <option value="1">1x (約1.1秒/根)</option>
                    <option value="2" selected>2x (約0.65秒/根)</option>
                    <option value="4">4x (極速0.35秒/根)</option>
                  </select>
                </div>
              </div>

              <button class="btn-sm btn-accent full-w" id="createRoomBtn" style="padding:10px;font-size:13.5px" ${!this.serverOnline ? 'disabled' : ''}>
                ⚔️ 建立房間並取得邀請碼
              </button>
            </div>
          </div>

          <!-- Right: Join by Code & Public Rooms -->
          <div class="panel-card" style="display:flex;flex-direction:column;gap:14px">
            <h3>🚪 加入好友房間</h3>
            <div style="display:flex;gap:8px">
              <div class="input-box" style="flex:1">
                <input type="text" id="joinCodeInput" value="${this.prefillRoom}" placeholder="輸入 5 碼房號 (例如 A7K9P)" style="text-transform:uppercase" />
              </div>
              <button class="btn-sm btn-accent" id="joinByCodeBtn" ${!this.serverOnline ? 'disabled' : ''}>立即加入</button>
            </div>

            <div style="display:flex;justify-content:space-between;align-items:center;border-top:1px solid var(--border);padding-top:12px">
              <strong style="font-size:13px">公開大廳房間列表</strong>
              <button class="btn-xs" id="refreshRoomsBtn">🔄 重新整理</button>
            </div>

            <div class="room-list" id="publicRoomList">
              ${
                this.publicRooms.length === 0
                  ? '<div class="muted" style="text-align:center;padding:28px 10px">目前大廳沒有等待中的房間 — 點擊左側建立一個，或加入 AI 對手立即開打！</div>'
                  : this.publicRooms
                      .map(
                        (r) => `
                    <div class="room-list-item">
                      <div>
                        <div style="font-weight:700"><span class="accent mono">${r.id}</span> · ${r.symbol} (${r.timeframe})</div>
                        <div class="muted" style="font-size:11.5px">房主：${r.hostName} ｜ ${Math.round(r.durationSec / 60)}分鐘 ｜ ${r.speed}x 速度 ｜ ${r.playerCount}/8 人</div>
                      </div>
                      <button class="btn-xs btn-accent" data-join-id="${r.id}" ${r.status !== 'waiting' ? 'disabled' : ''}>
                        ${r.status === 'waiting' ? '加入' : r.status === 'running' ? '對戰中' : '已結束'}
                      </button>
                    </div>
                  `
                      )
                      .join('')
              }
            </div>
          </div>
        </div>
      </div>
    `;

    const saveNick = () => {
      const val = document.getElementById('battleNickInput')?.value.trim();
      if (val) {
        this.nickname = val;
        localStorage.setItem('kpulse_nickname', val);
      }
      return this.nickname;
    };

    document.getElementById('createRoomBtn')?.addEventListener('click', async () => {
      try {
        await this.client.createRoom({
          nickname: saveNick(),
          symbol: document.getElementById('bSymbol').value,
          timeframe: document.getElementById('bTimeframe').value,
          durationSec: Number(document.getElementById('bDuration').value),
          speed: Number(document.getElementById('bSpeed').value),
          initialBalance: 10000,
        });
        this.render();
        this.onToast(`房間 ${this.client.roomId} 建立成功！可分享房號或加入 AI 對手`, 'success');
      } catch (e) {
        this.onToast(e.message, 'error');
      }
    });

    const doJoin = async (code) => {
      const clean = code.trim().toUpperCase();
      if (!clean) {
        this.onToast('請輸入房間代碼', 'error');
        return;
      }
      try {
        await this.client.joinRoom(clean, saveNick());
        this.render();
        this.onToast(`已加入房間 ${clean}！`, 'success');
      } catch (e) {
        this.onToast(e.message, 'error');
      }
    };

    document.getElementById('joinByCodeBtn')?.addEventListener('click', () => {
      doJoin(document.getElementById('joinCodeInput').value);
    });
    document.getElementById('refreshRoomsBtn')?.addEventListener('click', () => this.refreshRooms());
    this.containerEl.querySelectorAll('button[data-join-id]').forEach((b) => {
      b.addEventListener('click', () => doJoin(b.dataset.joinId));
    });
  }

  _renderWaitingRoom() {
    const room = this.client.room;
    const isHost = room.hostId === this.client.playerId;
    const me = room.players.find((p) => p.id === this.client.playerId);
    const inviteUrl = `${window.location.origin}${window.location.pathname}?room=${room.id}`;

    this.containerEl.innerHTML = `
      <div class="battle-wrapper">
        <div class="waiting-room-header panel-card">
          <div>
            <span class="mission-badge">等待開局中</span>
            <h2 style="margin-top:6px">房間代碼：<span class="accent mono" style="font-size:24px;letter-spacing:2px">${room.id}</span></h2>
            <p class="muted">標的：<b>${room.symbol}</b> (${room.timeframe}) ｜ 賽程：<b>${Math.round(room.durationSec / 60)} 分鐘</b> ｜ 初始資金：<b>${room.initialBalance.toLocaleString()} USDT</b> ｜ 速度：<b>${room.speed}x</b></p>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
            <button class="btn-sm btn-ghost" id="copyInviteBtn">📋 複製邀請連結</button>
            <button class="btn-sm danger-ghost" id="leaveRoomBtn">離開房間</button>
          </div>
        </div>

        <div class="battle-lobby-grid" style="margin-top:16px">
          <div class="panel-card">
            <h3>👥 參賽選手名單 (${room.players.length} / 8)</h3>
            <div class="player-roster">
              ${room.players
                .map(
                  (p) => `
                <div class="roster-row ${p.id === this.client.playerId ? 'is-me' : ''}">
                  <div>
                    <strong>${p.name}</strong>
                    ${p.isHost ? '<span class="tag-pill">房主</span>' : ''}
                    ${p.isBot ? '<span class="tag-pill bot">AI</span>' : ''}
                  </div>
                  <span class="${p.ready ? 'up' : 'muted'} mono" style="font-weight:700">
                    ${p.ready ? '✓ 已準備' : '等待中...'}
                  </span>
                </div>
              `
                )
                .join('')}
            </div>

            <div style="display:flex;gap:8px;margin-top:16px;flex-wrap:wrap">
              ${
                isHost
                  ? `
                <button class="btn-sm btn-ghost" id="addBotBtn">🤖 加入 AI 對手</button>
                <button class="btn-sm btn-accent" id="startMatchBtn" style="flex:1;padding:10px">🚀 開始同步對戰</button>
              `
                  : `
                <button class="btn-sm ${me?.ready ? 'btn-ghost' : 'btn-accent'}" id="toggleReadyBtn" style="flex:1;padding:10px">
                  ${me?.ready ? '取消準備' : '✓ 準備就緒'}
                </button>
              `
              }
            </div>
          </div>

          <div class="panel-card" style="display:flex;flex-direction:column">
            <h3>💬 戰前聊天室 & 賽況紀錄</h3>
            <div class="battle-feed-box" id="waitingFeedBox" style="flex:1;min-height:180px">
              ${(room.feed || []).map((f) => `<div class="feed-line"><span class="muted mono">[${f.time}]</span> ${f.text}</div>`).join('')}
            </div>
            <div style="display:flex;gap:6px;margin-top:10px">
              <div class="input-box" style="flex:1"><input type="text" id="waitChatInput" placeholder="輸入聊天或戰前宣言..." /></div>
              <button class="btn-sm btn-accent" id="waitChatSendBtn">發送</button>
            </div>
          </div>
        </div>
      </div>
    `;

    document.getElementById('copyInviteBtn')?.addEventListener('click', () => {
      navigator.clipboard?.writeText(inviteUrl);
      this.onToast(`已複製邀請連結！好友打開即可直接加入 ${room.id}`, 'success');
    });

    document.getElementById('leaveRoomBtn')?.addEventListener('click', async () => {
      await this.client.leaveRoom();
      this.refreshRooms();
    });

    document.getElementById('addBotBtn')?.addEventListener('click', async () => {
      try {
        await this.client.addBot();
      } catch (e) {
        this.onToast(e.message, 'error');
      }
    });

    document.getElementById('toggleReadyBtn')?.addEventListener('click', async () => {
      try {
        await this.client.toggleReady();
      } catch (e) {
        this.onToast(e.message, 'error');
      }
    });

    document.getElementById('startMatchBtn')?.addEventListener('click', async () => {
      try {
        await this.client.startMatch();
      } catch (e) {
        this.onToast(e.message, 'error');
      }
    });

    const sendChat = async () => {
      const inp = document.getElementById('waitChatInput');
      if (!inp?.value.trim()) return;
      await this.client.sendChat(inp.value.trim());
      inp.value = '';
    };
    document.getElementById('waitChatSendBtn')?.addEventListener('click', sendChat);
    document.getElementById('waitChatInput')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') sendChat();
    });
  }
}

