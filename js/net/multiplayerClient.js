/**
 * Multiplayer Battle Client (HTTP + EventSource SSE)
 * Connects to server.rb for synchronized K-line candles, live leaderboard & battle events.
 */

export class MultiplayerClient {
  constructor() {
    this.roomId = null;
    this.playerId = null;
    this.room = null;
    this.eventSource = null;
    this.pollTimer = null;
    this.lastStatus = null;
    this.lastCandleCount = 0;
    this.handlers = {};
  }

  on(event, fn) {
    this.handlers[event] = fn;
  }

  _emit(event, data) {
    if (this.handlers[event]) this.handlers[event](data);
  }

  async _post(url, body = {}) {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const data = await res.json();
    if (!res.ok || data.error) {
      throw new Error(data.error || `HTTP ${res.status}`);
    }
    return data;
  }

  async listRooms() {
    const res = await fetch('/api/rooms');
    if (!res.ok) throw new Error('無法連線對戰伺服器');
    return res.json();
  }

  async createRoom(opts) {
    const data = await this._post('/api/room/create', opts);
    this.roomId = data.room_id;
    this.playerId = data.player_id;
    this.room = data.room;
    this.connectStream();
    return data;
  }

  async joinRoom(roomId, nickname) {
    const data = await this._post('/api/room/join', { roomId, nickname });
    this.roomId = data.room_id;
    this.playerId = data.player_id;
    this.room = data.room;
    this.connectStream();
    return data;
  }

  async addBot() {
    return this._post('/api/room/add_bot', { roomId: this.roomId, playerId: this.playerId });
  }

  async toggleReady() {
    return this._post('/api/room/ready', { roomId: this.roomId, playerId: this.playerId });
  }

  async startMatch() {
    return this._post('/api/room/start', { roomId: this.roomId, playerId: this.playerId });
  }

  async syncState(statePayload) {
    if (!this.roomId || !this.playerId) return;
    try {
      await this._post('/api/room/state', {
        roomId: this.roomId,
        playerId: this.playerId,
        ...statePayload,
      });
    } catch (_) {
      // ignore transient network errors during high-frequency ticks
    }
  }

  async sendChat(message) {
    if (!this.roomId || !this.playerId) return;
    return this._post('/api/room/chat', { roomId: this.roomId, playerId: this.playerId, message });
  }

  async leaveRoom() {
    this.disconnectStream();
    if (this.roomId && this.playerId) {
      try {
        await this._post('/api/room/leave', { roomId: this.roomId, playerId: this.playerId });
      } catch (_) {}
    }
    this.roomId = null;
    this.playerId = null;
    this.room = null;
  }

  connectStream() {
    this.disconnectStream();
    if (!this.roomId || !this.playerId) return;

    if (this.room?.transport === 'poll') {
      this.lastStatus = this.room.status;
      this.lastCandleCount = this.room.candles?.length || 0;
      this.pollTimer = setInterval(() => this._pollOnce(), 650);
      return;
    }

    const url = `/api/room/events?roomId=${encodeURIComponent(this.roomId)}&playerId=${encodeURIComponent(this.playerId)}`;
    this.eventSource = new EventSource(url);

    ['room_update', 'match_start', 'candle_tick', 'match_end'].forEach((evtName) => {
      this.eventSource.addEventListener(evtName, (e) => {
        try {
          const payload = JSON.parse(e.data);
          if (evtName === 'room_update' || evtName === 'match_start' || evtName === 'match_end') {
            this.room = payload;
          }
          this._emit(evtName, payload);
        } catch (_) {}
      });
    });

    this.eventSource.onerror = () => {
      this._emit('stream_error', '與對戰伺服器連線不穩，嘗試重連中...');
    };
  }

  async _pollOnce() {
    if (!this.roomId) return;
    try {
      const res = await fetch(`/api/room/poll?roomId=${encodeURIComponent(this.roomId)}`);
      if (!res.ok) return;
      const { room } = await res.json();
      if (!room) return;
      this.room = room;

      if (this.lastStatus === 'waiting' && room.status === 'running') {
        this.lastStatus = 'running';
        this.lastCandleCount = room.candles.length;
        this._emit('match_start', room);
        return;
      }

      if (room.status === 'running') {
        if (room.candles.length > this.lastCandleCount) {
          for (let i = this.lastCandleCount; i < room.candles.length; i++) {
            this._emit('candle_tick', {
              candle: room.candles[i],
              remainingSec: room.remainingSec,
              players: room.players,
              feed: room.feed,
            });
          }
          this.lastCandleCount = room.candles.length;
        } else {
          this._emit('room_update', room);
        }
      } else if (this.lastStatus !== 'finished' && room.status === 'finished') {
        this.lastStatus = 'finished';
        this._emit('match_end', room);
      } else {
        this._emit('room_update', room);
      }
    } catch (_) {}
  }

  disconnectStream() {
    if (this.eventSource) {
      this.eventSource.close();
      this.eventSource = null;
    }
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }
}

