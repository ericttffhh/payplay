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

        return jsonRes({ error: 'Not Found' }, 404);
      } catch (err) {
        return jsonRes({ error: `伺服器錯誤: ${err.message}` }, 500);
      }
    }

    // Serve static frontend files
    return env.ASSETS.fetch(request);
  },
};
