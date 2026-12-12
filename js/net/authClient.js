/**
 * Cloud Account Auth & D1/DB Sync Client
 * Works seamlessly against both Cloudflare Worker + D1 (/api/auth/*) and local server.rb.
 */

const TOKEN_KEY = 'kpulse_auth_token_v1';

export class AuthClient {
  constructor() {
    this.token = localStorage.getItem(TOKEN_KEY) || '';
    this.user = null;
    this.backend = null;
  }

  isLoggedIn() {
    return Boolean(this.token && this.user);
  }

  _headers() {
    const h = { 'Content-Type': 'application/json' };
    if (this.token) h['Authorization'] = `Bearer ${this.token}`;
    return h;
  }

  async _req(url, opts = {}) {
    const res = await fetch(url, { ...opts, headers: { ...this._headers(), ...(opts.headers || {}) } });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.error) {
      throw new Error(data.error || `HTTP ${res.status}`);
    }
    return data;
  }

  async restoreSession() {
    if (!this.token) return null;
    try {
      const data = await this._req('/api/auth/me', { method: 'GET' });
      this.user = data.user;
      this.backend = data.backend;
      return data;
    } catch (_) {
      this.token = '';
      this.user = null;
      localStorage.removeItem(TOKEN_KEY);
      return null;
    }
  }

  async register({ username, nickname, password, tradingJson, academyJson }) {
    const data = await this._req('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({ username, nickname, password, tradingJson, academyJson }),
    });
    this.token = data.token;
    this.user = data.user;
    this.backend = data.backend;
    localStorage.setItem(TOKEN_KEY, this.token);
    return data;
  }

  async login({ username, password }) {
    const data = await this._req('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    });
    this.token = data.token;
    this.user = data.user;
    this.backend = data.backend;
    localStorage.setItem(TOKEN_KEY, this.token);
    return data;
  }

  async logout() {
    try {
      if (this.token) await this._req('/api/auth/logout', { method: 'POST' });
    } catch (_) {}
    this.token = '';
    this.user = null;
    localStorage.removeItem(TOKEN_KEY);
  }

  async syncState({ equity, totalPnlPct, totalTrades, winRate, tradingJson, academyJson }) {
    if (!this.isLoggedIn()) return null;
    return this._req('/api/account/sync', {
      method: 'POST',
      body: JSON.stringify({ equity, totalPnlPct, totalTrades, winRate, tradingJson, academyJson }),
    });
  }

  async fetchLeaderboard() {
    return this._req('/api/leaderboard', { method: 'GET' });
  }
}
