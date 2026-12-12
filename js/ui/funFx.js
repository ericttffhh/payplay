/**
 * K-Pulse Pro — Gamification, Confetti FX, Screen Shake & Achievement Badges
 */

export const ACHIEVEMENTS = [
  { id: 'first_trade', icon: '🩸', title: '初入幣圈', desc: '完成人生第 1 筆合約平倉交易' },
  { id: 'sniper_20', icon: '🎯', title: '神準狙擊手', desc: '單筆交易報酬率 (ROE) 突破 +20%' },
  { id: 'diamond_500', icon: '💎', title: '鑽石手', desc: '單筆交易淨賺超過 500 USDT' },
  { id: 'streak_3', icon: '🔥', title: '三連勝火熱', desc: '達成連續 3 筆獲利平倉' },
  { id: 'discipline_sl', icon: '🛡', title: '紀律大師', desc: '累計 3 筆以上皆有設定止損保護' },
  { id: 'charity_liq', icon: '💥', title: '流動性慈善家', desc: '體驗過 1 次強制爆倉（下次記得降槓桿！）' },
  { id: 'scholar_4', icon: '📚', title: 'K線學院優等生', desc: '完成 4 堂以上看盤教學課程' },
  { id: 'arena_fighter', icon: '⚔️', title: '競技場戰士', desc: '參與過 1 場多人即時合約對戰' },
];

export const BATTLE_TAUNTS = [
  '🚀 要起飛了！',
  '💎 鑽石手死不賣',
  '🩸 血流成河啦',
  '🤡 誰在空手接飛刀',
  '🫡 感謝莊家發紅包',
];

export const LIQ_QUOTES = [
  '莊家傳來賀電：感謝您為市場提供的寶貴流動性 🫡',
  '高槓桿一時爽，天地針火葬場！下次記得設定止損 🛡',
  '沒關係，這只是模擬金！點擊右上角「↺ 重置」又是一條好漢 💪',
];

export function loadUnlockedBadges() {
  try {
    return new Set(JSON.parse(localStorage.getItem('kpulse_badges_v1') || '[]'));
  } catch (_) {
    return new Set();
  }
}

export function evaluateAchievements({ tradeHistory = [], winStreak = 0, completedLessonsCount = 0, joinedBattle = false }) {
  const unlocked = loadUnlockedBadges();
  const newlyUnlocked = [];

  const check = (id, cond) => {
    if (cond && !unlocked.has(id)) {
      unlocked.add(id);
      const meta = ACHIEVEMENTS.find((a) => a.id === id);
      if (meta) newlyUnlocked.push(meta);
    }
  };

  check('first_trade', tradeHistory.length >= 1);
  check('sniper_20', tradeHistory.some((t) => t.roePct >= 20));
  check('diamond_500', tradeHistory.some((t) => t.pnl >= 500));
  check('streak_3', winStreak >= 3);
  check('discipline_sl', tradeHistory.filter((t) => t.hadStopLoss).length >= 3);
  check('charity_liq', tradeHistory.some((t) => t.reason && t.reason.includes('爆倉')));
  check('scholar_4', completedLessonsCount >= 4);
  check('arena_fighter', joinedBattle);

  if (newlyUnlocked.length > 0) {
    localStorage.setItem('kpulse_badges_v1', JSON.stringify([...unlocked]));
  }
  return { unlocked, newlyUnlocked };
}

export function launchConfetti() {
  const canvas = document.createElement('canvas');
  canvas.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;pointer-events:none;z-index:9999;';
  document.body.appendChild(canvas);
  const dpr = window.devicePixelRatio || 1;
  const w = window.innerWidth;
  const h = window.innerHeight;
  canvas.width = w * dpr;
  canvas.height = h * dpr;
  const ctx = canvas.getContext('2d');
  ctx.scale(dpr, dpr);

  const colors = ['#0ecb81', '#f0b90b', '#38bdf8', '#e879f9', '#ffffff'];
  const pieces = Array.from({ length: 85 }, () => ({
    x: w * (0.25 + Math.random() * 0.5),
    y: h * 0.55,
    vx: (Math.random() - 0.5) * 14,
    vy: -6 - Math.random() * 12,
    size: 5 + Math.random() * 6,
    col: colors[Math.floor(Math.random() * colors.length)],
    rot: Math.random() * Math.PI * 2,
    vrot: (Math.random() - 0.5) * 0.3,
  }));

  let frame = 0;
  const step = () => {
    ctx.clearRect(0, 0, w, h);
    let alive = false;
    for (const p of pieces) {
      p.x += p.vx;
      p.y += p.vy;
      p.vy += 0.38;
      p.rot += p.vrot;
      if (p.y < h + 20) alive = true;
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot);
      ctx.fillStyle = p.col;
      ctx.fillRect(-p.size / 2, -p.size / 2, p.size, p.size * 0.6);
      ctx.restore();
    }
    frame++;
    if (alive && frame < 110) requestAnimationFrame(step);
    else canvas.remove();
  };
  requestAnimationFrame(step);
}

export function triggerLiqShake() {
  const app = document.getElementById('app');
  if (!app) return;
  app.classList.remove('liq-shake');
  void app.offsetWidth;
  app.classList.add('liq-shake');
  setTimeout(() => app.classList.remove('liq-shake'), 650);
}
