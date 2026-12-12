-- K-Pulse Pro — Cloudflare D1 Database Schema
-- Run locally: npx wrangler d1 execute kpulse-db --local --file=./schema.sql
-- Run prod:    npx wrangler d1 execute kpulse-db --remote --file=./schema.sql

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  nickname TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  salt TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS account_states (
  user_id TEXT PRIMARY KEY,
  equity REAL NOT NULL DEFAULT 10000.0,
  total_pnl_pct REAL NOT NULL DEFAULT 0.0,
  total_trades INTEGER NOT NULL DEFAULT 0,
  win_rate REAL NOT NULL DEFAULT 0.0,
  trading_json TEXT,
  academy_json TEXT,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_account_equity ON account_states(equity DESC);


CREATE TABLE IF NOT EXISTS battle_rooms (
  id TEXT PRIMARY KEY,
  host_id TEXT NOT NULL,
  symbol TEXT NOT NULL,
  timeframe TEXT NOT NULL,
  duration_sec INTEGER NOT NULL,
  initial_balance REAL NOT NULL DEFAULT 10000.0,
  speed INTEGER NOT NULL DEFAULT 2,
  status TEXT NOT NULL DEFAULT 'waiting',
  seed INTEGER NOT NULL,
  started_at INTEGER,
  ends_at INTEGER,
  feed_json TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS battle_players (
  room_id TEXT NOT NULL,
  player_id TEXT NOT NULL,
  name TEXT NOT NULL,
  is_host INTEGER NOT NULL DEFAULT 0,
  is_bot INTEGER NOT NULL DEFAULT 0,
  ready INTEGER NOT NULL DEFAULT 0,
  equity REAL NOT NULL DEFAULT 10000.0,
  roe_pct REAL NOT NULL DEFAULT 0.0,
  max_dd_pct REAL NOT NULL DEFAULT 0.0,
  trade_count INTEGER NOT NULL DEFAULT 0,
  win_count INTEGER NOT NULL DEFAULT 0,
  liquidated INTEGER NOT NULL DEFAULT 0,
  position_side TEXT,
  last_action TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (room_id, player_id)
);
