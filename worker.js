/**
 * K-Pulse Pro — Cloudflare Worker + D1 Database Backend
 * Handles User Registration, Login, Session Auth, Cloud Account Sync & Global Leaderboard,
 * while serving static assets via env.ASSETS.
 */

const JSON_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
};

function jsonRes(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: JSON_HEADERS });
}

function toHex(buf) {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function hashPassword(password, saltHex) {
  const enc = new TextEncoder();
  const keyMat = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: enc.encode(saltHex), iterations: 100000, hash: 'SHA-256' },
    keyMat,
    256
  );
  return toHex(bits);
}

function randomHex(bytes = 16) {
  const arr = new Uint8Array(bytes);
  crypto.getRandomValues(arr);
  return toHex(arr);
}

async function getSessionUser(request, env) {
  const auth = request.headers.get('Authorization') || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (!token) return null;

  const now = Date.now();
  const row = await env.DB.prepare(
    `SELECT u.id, u.username, u.nickname, u.created_at
     FROM sessions s
     JOIN users u ON u.id = s.user_id
     WHERE s.token = ?1 AND s.expires_at > ?2`
  )
    .bind(token, now)
    .first();

  if (!row) return null;
  return { token, user: row };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: JSON_HEADERS });
    }

    // API Routes (backed by Cloudflare D1)
    if (path.startsWith('/api/')) {
      if (!env.DB) {
        return jsonRes({ error: '尚未綁定 Cloudflare D1 資料庫 (DB)' }, 500);
      }

      try {
        // 1. Register
        if (path === '/api/auth/register' && request.method === 'POST') {
          const body = await request.json().catch(() => ({}));
          const username = String(body.username || '').trim().toLowerCase();
          const nickname = String(body.nickname || username).trim().slice(0, 20);
          const password = String(body.password || '');

          if (!/^[a-z0-9_]{3,20}$/.test(username)) {
            return jsonRes({ error: '帳號須為 3~20 碼英文、數字或底線' }, 400);
          }
          if (password.length < 6) {
            return jsonRes({ error: '密碼長度至少需要 6 個字元' }, 400);
          }

          const exists = await env.DB.prepare('SELECT id FROM users WHERE username = ?1').bind(username).first();
          if (exists) {
            return jsonRes({ error: '此帳號已被註冊，請換一個或直接登入' }, 409);
          }

          const userId = `U-${randomHex(8)}`;
          const salt = randomHex(16);
          const pwHash = await hashPassword(password, salt);
          const now = Date.now();
          const token = randomHex(24);
          const expiresAt = now + 30 * 24 * 3600 * 1000;

          await env.DB.batch([
            env.DB.prepare(
              'INSERT INTO users (id, username, nickname, password_hash, salt, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)'
            ).bind(userId, username, nickname || username, pwHash, salt, now),
            env.DB.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?1, ?2, ?3)').bind(
              token,
              userId,
              expiresAt
            ),
            env.DB.prepare(
              'INSERT INTO account_states (user_id, equity, total_pnl_pct, total_trades, win_rate, trading_json, academy_json, updated_at) VALUES (?1, 10000, 0, 0, 0, ?2, ?3, ?4)'
            ).bind(userId, body.tradingJson || null, body.academyJson || null, now),
          ]);

          return jsonRes({
            ok: true,
            backend: 'cloudflare-d1',
            token,
            user: { id: userId, username, nickname: nickname || username },
            state: {
              tradingJson: body.tradingJson || null,
              academyJson: body.academyJson || null,
            },
          });
        }

        // 2. Login
        if (path === '/api/auth/login' && request.method === 'POST') {
          const body = await request.json().catch(() => ({}));
          const username = String(body.username || '').trim().toLowerCase();
          const password = String(body.password || '');

          const user = await env.DB.prepare(
            'SELECT id, username, nickname, password_hash, salt FROM users WHERE username = ?1'
          )
            .bind(username)
            .first();

          if (!user) return jsonRes({ error: '帳號或密碼錯誤' }, 401);

          const checkHash = await hashPassword(password, user.salt);
          if (checkHash !== user.password_hash) {
            return jsonRes({ error: '帳號或密碼錯誤' }, 401);
          }

          const token = randomHex(24);
          const expiresAt = Date.now() + 30 * 24 * 3600 * 1000;
          await env.DB.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?1, ?2, ?3)')
            .bind(token, user.id, expiresAt)
            .run();

          const state = await env.DB.prepare(
            'SELECT trading_json, academy_json, updated_at FROM account_states WHERE user_id = ?1'
          )
            .bind(user.id)
            .first();

          return jsonRes({
            ok: true,
            backend: 'cloudflare-d1',
            token,
            user: { id: user.id, username: user.username, nickname: user.nickname },
            state: {
              tradingJson: state?.trading_json || null,
              academyJson: state?.academy_json || null,
            },
          });
        }

        // 3. Get Current Session User
        if (path === '/api/auth/me' && request.method === 'GET') {
          const session = await getSessionUser(request, env);
          if (!session) return jsonRes({ error: '未登入或連線憑證已過期' }, 401);

          const state = await env.DB.prepare(
            'SELECT trading_json, academy_json FROM account_states WHERE user_id = ?1'
          )
            .bind(session.user.id)
            .first();

          return jsonRes({
            ok: true,
            backend: 'cloudflare-d1',
            user: session.user,
            state: {
              tradingJson: state?.trading_json || null,
              academyJson: state?.academy_json || null,
            },
          });
        }

        // 4. Logout
        if (path === '/api/auth/logout' && request.method === 'POST') {
          const auth = request.headers.get('Authorization') || '';
          const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
          if (token) {
            await env.DB.prepare('DELETE FROM sessions WHERE token = ?1').bind(token).run();
          }
          return jsonRes({ ok: true });
        }

        // 5. Sync Account State to D1
        if (path === '/api/account/sync' && request.method === 'POST') {
          const session = await getSessionUser(request, env);
          if (!session) return jsonRes({ error: '請先登入帳號' }, 401);

          const body = await request.json().catch(() => ({}));
          const equity = Number(body.equity ?? 10000);
          const totalPnlPct = Number(body.totalPnlPct ?? 0);
          const totalTrades = Number(body.totalTrades ?? 0);
          const winRate = Number(body.winRate ?? 0);
          const tradingJson = body.tradingJson ? JSON.stringify(body.tradingJson) : null;
          const academyJson = body.academyJson ? JSON.stringify(body.academyJson) : null;

          await env.DB.prepare(
            `INSERT INTO account_states (user_id, equity, total_pnl_pct, total_trades, win_rate, trading_json, academy_json, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
             ON CONFLICT(user_id) DO UPDATE SET
               equity = excluded.equity,
               total_pnl_pct = excluded.total_pnl_pct,
               total_trades = excluded.total_trades,
               win_rate = excluded.win_rate,
               trading_json = COALESCE(excluded.trading_json, account_states.trading_json),
               academy_json = COALESCE(excluded.academy_json, account_states.academy_json),
               updated_at = excluded.updated_at`
          )
            .bind(session.user.id, equity, totalPnlPct, totalTrades, winRate, tradingJson, academyJson, Date.now())
            .run();

          return jsonRes({ ok: true, backend: 'cloudflare-d1', syncedAt: Date.now() });
        }

        // 6. Global Cloud Leaderboard from D1
        if (path === '/api/leaderboard' && request.method === 'GET') {
          const { results } = await env.DB.prepare(
            `SELECT u.nickname, u.username, a.equity, a.total_pnl_pct, a.total_trades, a.win_rate, a.updated_at
             FROM account_states a
             JOIN users u ON u.id = a.user_id
             ORDER BY a.equity DESC
             LIMIT 20`
          ).all();
          return jsonRes({ ok: true, backend: 'cloudflare-d1', leaderboard: results || [] });
        }

        // 7. Multiplayer Battle Rooms (D1-backed + deterministic seeded K-lines)
        if (path.startsWith('/api/room')) {
          return await handleMultiplayerD1(path, request, env, url);
        }

        return jsonRes({ error: 'Not Found' }, 404);
      } catch (err) {
        return jsonRes({ error: `伺服器錯誤: ${err.message}` }, 500);
      }
    }

    // Serve static frontend files
    return env.ASSETS.fetch(request);
  },
};


/* ==========================================================================
   Serverless Cloudflare D1 Multiplayer Battle Engine (Deterministic Seeded K-lines)
   ========================================================================== */
const MP_SYMBOLS = {
  BTCUSDT: { base: 94250, dec: 1, vol: 0.0042, baseVol: 680 },
  ETHUSDT: { base: 3420, dec: 2, vol: 0.0052, baseVol: 4200 },
  SOLUSDT: { base: 218.5, dec: 2, vol: 0.0075, baseVol: 36000 },
  BNBUSDT: { base: 685.4, dec: 2, vol: 0.0048, baseVol: 8200 },
};
const MP_TF = { '1m': 60, '5m': 300, '15m': 900, '1H': 3600 };

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function generateSeededCandles(symbol, timeframe, seed, totalCount, anchorTimeMs) {
  const cfg = MP_SYMBOLS[symbol] || MP_SYMBOLS.BTCUSDT;
  const stepMs = (MP_TF[timeframe] || 900) * 1000;
  const rng = mulberry32(seed);
  const randn = () => {
    let u = 0, v = 0;
    while (u === 0) u = rng();
    while (v === 0) v = rng();
    return Math.sqrt(-2.0 * Math.log(u)) * Math.cos(2.0 * Math.PI * v);
  };
  const roundP = (val) => Number(val.toFixed(cfg.dec));

  let price = cfg.base * (0.95 + rng() * 0.1);
  let regime = 'uptrend';
  let left = 15;
  let mom = 0;
  const startMs = Math.floor(anchorTimeMs / stepMs) * stepMs - 95 * stepMs;
  const out = [];

  for (let i = 0; i < totalCount; i++) {
    if (left <= 0) {
      const r = rng();
      if (r < 0.34) { regime = 'uptrend'; left = 14 + Math.floor(rng() * 18); }
      else if (r < 0.68) { regime = 'downtrend'; left = 14 + Math.floor(rng() * 18); }
      else if (r < 0.90) { regime = 'range'; left = 10 + Math.floor(rng() * 16); }
      else { regime = 'vol'; left = 5 + Math.floor(rng() * 8); }
    }
    left--;
    const tfScale = Math.sqrt((MP_TF[timeframe] || 900) / 900);
    const vol = cfg.vol * tfScale;
    const drift = regime === 'uptrend' ? vol * 0.28 : regime === 'downtrend' ? -vol * 0.28 : regime === 'range' ? -mom * 0.25 : (rng() - 0.5) * vol * 0.5;
    const mult = regime === 'uptrend' ? 1.05 : regime === 'downtrend' ? 1.15 : regime === 'range' ? 0.72 : 1.9;
    const pct = drift + randn() * vol * mult;
    mom = mom * 0.65 + pct * 0.35;

    const open = price;
    const close = Math.max(cfg.base * 0.2, open * (1 + pct));
    const isPin = rng() < 0.15;
    const upW = isPin && pct < 0 ? 1.5 + rng() * 1.4 : Math.abs(randn()) * 0.55;
    const dnW = isPin && pct >= 0 ? 1.5 + rng() * 1.4 : Math.abs(randn()) * 0.55;
    const spread = Math.max(Math.abs(close - open), open * vol * 0.35);
    const high = Math.max(open, close) + spread * upW * 0.75;
    const low = Math.max(1, Math.min(open, close) - spread * dnW * 0.75);
    const volume = +(cfg.baseVol * tfScale * (0.45 + rng() * 0.8 + (Math.abs(pct) / (vol + 1e-6)) * 0.9)).toFixed(2);

    out.push({
      time: startMs + i * stepMs,
      open: roundP(open),
      high: roundP(high),
      low: roundP(low),
      close: roundP(close),
      volume,
    });
    price = close;
  }
  return out;
}

async function fetchRoomDetailD1(env, roomId) {
  const room = await env.DB.prepare('SELECT * FROM battle_rooms WHERE id = ?1').bind(roomId).first();
  if (!room) return null;
  const { results: pRows } = await env.DB.prepare('SELECT * FROM battle_players WHERE room_id = ?1').bind(roomId).all();

  const now = Date.now();
  const tickMs = room.speed === 4 ? 350 : room.speed === 2 ? 650 : 1100;
  let status = room.status;
  let candles = [];
  let remainingSec = room.duration_sec;

  if (room.started_at) {
    const elapsedMs = Math.max(0, now - room.started_at);
    const extraTicks = Math.floor(elapsedMs / tickMs);
    remainingSec = Math.max(0, Math.ceil((room.ends_at - now) / 1000));
    if (status === 'running' && now >= room.ends_at) {
      status = 'finished';
      await env.DB.prepare("UPDATE battle_rooms SET status = 'finished' WHERE id = ?1").bind(roomId).run();
    }
    const maxTicks = Math.floor((room.duration_sec * 1000) / tickMs) + 1;
    const count = 95 + Math.min(extraTicks, maxTicks);
    candles = generateSeededCandles(room.symbol, room.timeframe, room.seed, count, room.started_at);
  }

  // Simulate deterministic bot ROE dynamically based on current price if running
  const curPrice = candles.length ? candles[candles.length - 1].close : (MP_SYMBOLS[room.symbol]?.base || 94000);
  const players = (pRows || [])
    .map((p) => {
      let equity = p.equity;
      let roePct = p.roe_pct;
      let posSide = p.position_side;
      let lastAction = p.last_action;
      if (p.is_bot && status !== 'waiting' && candles.length >= 95) {
        const startPrice = candles[94].close;
        const movePct = (curPrice - startPrice) / startPrice;
        const bias = p.player_id.charCodeAt(4) % 2 === 0 ? 1 : -0.6;
        roePct = +(movePct * 10 * bias * 100).toFixed(2);
        equity = +(room.initial_balance * (1 + roePct / 100)).toFixed(2);
        posSide = bias > 0 ? 'long' : 'short';
        lastAction = `${posSide === 'long' ? '順勢做多' : '反手做空'} 10x`;
      }
      return {
        id: p.player_id,
        name: p.name,
        isHost: Boolean(p.is_host),
        isBot: Boolean(p.is_bot),
        ready: Boolean(p.ready),
        equity,
        roePct,
        maxDrawdownPct: p.max_dd_pct,
        tradeCount: p.trade_count,
        winCount: p.win_count,
        liquidated: Boolean(p.liquidated),
        positionSide: posSide,
        lastAction,
      };
    })
    .sort((a, b) => b.roePct - a.roePct || b.equity - a.equity)
    .map((p, i) => ({ ...p, rank: i + 1 }));

  return {
    id: room.id,
    transport: 'poll',
    hostId: room.host_id,
    symbol: room.symbol,
    timeframe: room.timeframe,
    durationSec: room.duration_sec,
    initialBalance: room.initial_balance,
    speed: room.speed,
    status,
    remainingSec,
    players,
    candles,
    feed: JSON.parse(room.feed_json || '[]').slice(-15),
  };
}

async function handleMultiplayerD1(path, request, env, url) {
  const now = Date.now();

  if (path === '/api/rooms' && request.method === 'GET') {
    await env.DB.prepare('DELETE FROM battle_rooms WHERE created_at < ?1').bind(now - 3600 * 1000).run();
    const { results } = await env.DB.prepare(
      `SELECT r.*, COUNT(p.player_id) AS player_count,
              MAX(CASE WHEN p.is_host = 1 THEN p.name ELSE '' END) AS host_name
       FROM battle_rooms r
       LEFT JOIN battle_players p ON p.room_id = r.id
       GROUP BY r.id
       ORDER BY r.created_at DESC
       LIMIT 20`
    ).all();
    const rooms = (results || []).map((r) => ({
      id: r.id,
      symbol: r.symbol,
      timeframe: r.timeframe,
      durationSec: r.duration_sec,
      speed: r.speed,
      status: r.status,
      playerCount: r.player_count,
      hostName: r.host_name || 'Host',
    }));
    return jsonRes({ rooms });
  }

  const body = request.method === 'POST' ? await request.json().catch(() => ({})) : {};

  if (path === '/api/room/create' && request.method === 'POST') {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let roomId = '';
    for (let i = 0; i < 5; i++) roomId += chars[Math.floor(Math.random() * chars.length)];
    const playerId = `P-${randomHex(4)}`;
    const nickname = String(body.nickname || '交易員一號').trim().slice(0, 18) || '交易員一號';
    const symbol = MP_SYMBOLS[body.symbol] ? body.symbol : 'BTCUSDT';
    const timeframe = MP_TF[body.timeframe] ? body.timeframe : '15m';
    const durationSec = Math.min(600, Math.max(60, Number(body.durationSec) || 180));
    const speed = [1, 2, 4].includes(Number(body.speed)) ? Number(body.speed) : 2;
    const seed = Math.floor(Math.random() * 2147483647) + 1;
    const feed = [{ time: new Date().toTimeString().slice(0, 8), text: `${nickname} 建立了對戰房間 ${roomId}` }];

    await env.DB.batch([
      env.DB.prepare(
        'INSERT INTO battle_rooms (id, host_id, symbol, timeframe, duration_sec, initial_balance, speed, status, seed, feed_json, created_at) VALUES (?1, ?2, ?3, ?4, ?5, 10000, ?6, "waiting", ?7, ?8, ?9)'
      ).bind(roomId, playerId, symbol, timeframe, durationSec, speed, seed, JSON.stringify(feed), now),
      env.DB.prepare(
        'INSERT INTO battle_players (room_id, player_id, name, is_host, is_bot, ready, last_action, updated_at) VALUES (?1, ?2, ?3, 1, 0, 1, "進入房間", ?4)'
      ).bind(roomId, playerId, nickname, now),
    ]);

    const room = await fetchRoomDetailD1(env, roomId);
    return jsonRes({ room_id: roomId, player_id: playerId, room });
  }

  if (path === '/api/room/join' && request.method === 'POST') {
    const roomId = String(body.roomId || '').trim().toUpperCase();
    const roomRow = await env.DB.prepare('SELECT * FROM battle_rooms WHERE id = ?1').bind(roomId).first();
    if (!roomRow) return jsonRes({ error: `找不到房間代碼「${roomId}」` }, 404);

    const playerId = `P-${randomHex(4)}`;
    const nickname = String(body.nickname || '挑戰者').trim().slice(0, 18) || '挑戰者';
    const feed = JSON.parse(roomRow.feed_json || '[]');
    feed.push({ time: new Date().toTimeString().slice(0, 8), text: `⚔️ ${nickname} 加入了房間！` });

    await env.DB.batch([
      env.DB.prepare(
        'INSERT INTO battle_players (room_id, player_id, name, is_host, is_bot, ready, last_action, updated_at) VALUES (?1, ?2, ?3, 0, 0, 0, "加入戰局", ?4)'
      ).bind(roomId, playerId, nickname, now),
      env.DB.prepare('UPDATE battle_rooms SET feed_json = ?1 WHERE id = ?2').bind(JSON.stringify(feed.slice(-20)), roomId),
    ]);

    const room = await fetchRoomDetailD1(env, roomId);
    return jsonRes({ room_id: roomId, player_id: playerId, room });
  }

  if (path === '/api/room/add_bot' && request.method === 'POST') {
    const roomId = String(body.roomId || '').toUpperCase();
    const botId = `BOT-${randomHex(3)}`;
    const names = ['🤖 趨勢獵手 Bot', '🤖 高槓桿賭徒 Bot', '🤖 穩健均線 Bot', '🤖 反轉狙擊 Bot'];
    const botName = names[Math.floor(Math.random() * names.length)];
    await env.DB.prepare(
      'INSERT INTO battle_players (room_id, player_id, name, is_host, is_bot, ready, last_action, updated_at) VALUES (?1, ?2, ?3, 0, 1, 1, "AI 待命中", ?4)'
    ).bind(roomId, botId, botName, now).run();
    const room = await fetchRoomDetailD1(env, roomId);
    return jsonRes({ ok: true, room });
  }

  if (path === '/api/room/ready' && request.method === 'POST') {
    const roomId = String(body.roomId || '').toUpperCase();
    await env.DB.prepare('UPDATE battle_players SET ready = 1 - ready WHERE room_id = ?1 AND player_id = ?2')
      .bind(roomId, body.playerId)
      .run();
    const room = await fetchRoomDetailD1(env, roomId);
    return jsonRes({ ok: true, room });
  }

  if (path === '/api/room/start' && request.method === 'POST') {
    const roomId = String(body.roomId || '').toUpperCase();
    const roomRow = await env.DB.prepare('SELECT * FROM battle_rooms WHERE id = ?1').bind(roomId).first();
    if (!roomRow) return jsonRes({ error: '找不到房間' }, 404);
    const endsAt = now + roomRow.duration_sec * 1000;
    const feed = JSON.parse(roomRow.feed_json || '[]');
    feed.push({ time: new Date().toTimeString().slice(0, 8), text: '🔥 對戰正式開始！' });
    await env.DB.prepare(
      "UPDATE battle_rooms SET status = 'running', started_at = ?1, ends_at = ?2, feed_json = ?3 WHERE id = ?4"
    ).bind(now, endsAt, JSON.stringify(feed.slice(-20)), roomId).run();
    return jsonRes({ ok: true });
  }

  if (path === '/api/room/state' && request.method === 'POST') {
    const roomId = String(body.roomId || '').toUpperCase();
    await env.DB.prepare(
      `UPDATE battle_players SET equity = ?1, roe_pct = ?2, max_dd_pct = ?3, trade_count = ?4, win_count = ?5,
       liquidated = ?6, position_side = ?7, last_action = COALESCE(NULLIF(?8, ''), last_action), updated_at = ?9
       WHERE room_id = ?10 AND player_id = ?11`
    ).bind(
      Number(body.equity ?? 10000),
      Number(body.roePct ?? 0),
      Number(body.maxDrawdownPct ?? 0),
      Number(body.tradeCount ?? 0),
      Number(body.winCount ?? 0),
      body.liquidated ? 1 : 0,
      body.positionSide || null,
      String(body.eventText || ''),
      now,
      roomId,
      body.playerId
    ).run();
    return jsonRes({ ok: true });
  }

  if (path === '/api/room/chat' && request.method === 'POST') {
    const roomId = String(body.roomId || '').toUpperCase();
    const roomRow = await env.DB.prepare('SELECT feed_json FROM battle_rooms WHERE id = ?1').bind(roomId).first();
    const player = await env.DB.prepare('SELECT name FROM battle_players WHERE room_id = ?1 AND player_id = ?2')
      .bind(roomId, body.playerId)
      .first();
    if (roomRow && player) {
      const feed = JSON.parse(roomRow.feed_json || '[]');
      feed.push({ time: new Date().toTimeString().slice(0, 8), text: `💬 ${player.name}: ${String(body.message || '').slice(0, 80)}` });
      await env.DB.prepare('UPDATE battle_rooms SET feed_json = ?1 WHERE id = ?2')
        .bind(JSON.stringify(feed.slice(-20)), roomId)
        .run();
    }
    return jsonRes({ ok: true });
  }

  if (path === '/api/room/leave' && request.method === 'POST') {
    const roomId = String(body.roomId || '').toUpperCase();
    await env.DB.prepare('DELETE FROM battle_players WHERE room_id = ?1 AND player_id = ?2')
      .bind(roomId, body.playerId)
      .run();
    return jsonRes({ ok: true });
  }

  if (path === '/api/room/poll' && request.method === 'GET') {
    const roomId = String(url.searchParams.get('roomId') || '').toUpperCase();
    const room = await fetchRoomDetailD1(env, roomId);
    if (!room) return jsonRes({ error: '房間不存在' }, 404);
    return jsonRes({ room });
  }

  return jsonRes({ error: 'Not Found' }, 404);
}
