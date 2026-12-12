#!/usr/bin/env ruby
# frozen_string_literal: true

# K-Pulse Pro — Zero-Dependency Multiplayer HTTP + SSE Battle Server
# Uses only Ruby 2.6+ standard library (webrick, json, securerandom, thread)

require 'webrick'
require 'json'
require 'securerandom'
require 'thread'
require 'digest'
require 'fileutils'

PORT = (ENV['PORT'] || 8765).to_i
ROOT_DIR = File.expand_path(__dir__)

SYMBOLS = {
  'BTCUSDT' => { base: 94250.0, decimals: 1, vol: 0.0042, base_vol: 680.0 },
  'ETHUSDT' => { base: 3420.0, decimals: 2, vol: 0.0052, base_vol: 4200.0 },
  'SOLUSDT' => { base: 218.5, decimals: 2, vol: 0.0075, base_vol: 36000.0 },
  'BNBUSDT' => { base: 685.4, decimals: 2, vol: 0.0048, base_vol: 8200.0 }
}.freeze

TF_SECONDS = {
  '1m' => 60,
  '5m' => 300,
  '15m' => 900,
  '1H' => 3600
}.freeze

def randn
  u = 0.0
  v = 0.0
  u = rand while u.zero?
  v = rand while v.zero?
  Math.sqrt(-2.0 * Math.log(u)) * Math.cos(2.0 * Math::PI * v)
end

def round_price(val, symbol)
  dec = (SYMBOLS[symbol] || SYMBOLS['BTCUSDT'])[:decimals]
  val.round(dec)
end

class ServerMarketGen
  def initialize(symbol, timeframe)
    @symbol = symbol
    @timeframe = timeframe
    @cfg = SYMBOLS[symbol] || SYMBOLS['BTCUSDT']
    @regime = 'range'
    @regime_left = 15
    @momentum = 0.0
  end

  def generate_initial(count = 90)
    step_ms = (TF_SECONDS[@timeframe] || 900) * 1000
    now_ms = (Time.now.to_f * 1000).to_i
    start_ms = (now_ms / step_ms) * step_ms - count * step_ms
    price = @cfg[:base] * (0.95 + rand * 0.1)
    candles = []
    count.times do |i|
      c = next_candle(price, start_ms + i * step_ms)
      candles << c
      price = c[:close]
    end
    candles
  end

  def next_candle(prev_close, time_ms)
    if @regime_left <= 0
      r = rand
      if r < 0.34
        @regime = 'uptrend'
        @regime_left = 14 + rand(18)
      elsif r < 0.68
        @regime = 'downtrend'
        @regime_left = 14 + rand(18)
      elsif r < 0.90
        @regime = 'range'
        @regime_left = 10 + rand(16)
      else
        @regime = 'volatility'
        @regime_left = 5 + rand(8)
      end
    end
    @regime_left -= 1

    tf_scale = Math.sqrt((TF_SECONDS[@timeframe] || 900).to_f / 900.0)
    vol = @cfg[:vol] * tf_scale

    drift, vol_mult = case @regime
                      when 'uptrend' then [vol * 0.28, 1.05]
                      when 'downtrend' then [-vol * 0.28, 1.15]
                      when 'range' then [-@momentum * 0.25, 0.72]
                      else [(rand - 0.5) * vol * 0.5, 1.9]
                      end

    pct = drift + randn * vol * vol_mult
    @momentum = @momentum * 0.65 + pct * 0.35

    open_p = prev_close
    close_p = [open_p * (1.0 + pct), @cfg[:base] * 0.2].max
    is_pin = rand < 0.15
    up_w = (is_pin && pct < 0 ? 1.5 + rand * 1.4 : randn.abs * 0.55)
    dn_w = (is_pin && pct >= 0 ? 1.5 + rand * 1.4 : randn.abs * 0.55)

    body_top = [open_p, close_p].max
    body_bot = [open_p, close_p].min
    spread = [(close_p - open_p).abs, open_p * vol * 0.35].max

    high_p = body_top + spread * up_w * 0.75
    low_p = [1.0, body_bot - spread * dn_w * 0.75].max
    volume = @cfg[:base_vol] * tf_scale * (0.45 + rand * 0.8 + (pct.abs / (vol + 1e-6)) * 0.9)

    {
      time: time_ms,
      open: round_price(open_p, @symbol),
      high: round_price(high_p, @symbol),
      low: round_price(low_p, @symbol),
      close: round_price(close_p, @symbol),
      volume: volume.round(2)
    }
  end
end

class RoomManager
  def initialize
    @mutex = Mutex.new
    @rooms = {}
  end

  def list_public_rooms
    @mutex.synchronize do
      cleanup_stale_locked
      @rooms.values.map { |r| serialize_room_summary(r) }
    end
  end

  def create_room(params)
    @mutex.synchronize do
      cleanup_stale_locked
      room_id = generate_room_code
      player_id = "P-#{SecureRandom.hex(4)}"
      nickname = sanitize_name(params['nickname'], '交易員一號')
      symbol = SYMBOLS.key?(params['symbol']) ? params['symbol'] : 'BTCUSDT'
      timeframe = TF_SECONDS.key?(params['timeframe']) ? params['timeframe'] : '15m'
      duration_sec = [[params['durationSec'].to_i, 60].max, 600].min
      duration_sec = 180 if duration_sec.zero?
      initial_balance = [[params['initialBalance'].to_f, 1000.0].max, 100_000.0].min
      initial_balance = 10_000.0 if initial_balance < 1000.0
      speed = [1, 2, 4].include?(params['speed'].to_i) ? params['speed'].to_i : 2

      player = {
        id: player_id,
        name: nickname,
        is_host: true,
        is_bot: false,
        ready: true,
        equity: initial_balance,
        roe_pct: 0.0,
        max_dd_pct: 0.0,
        trade_count: 0,
        win_count: 0,
        liquidated: false,
        position_side: nil,
        last_action: '進入房間',
        updated_at: Time.now.to_f
      }

      room = {
        id: room_id,
        host_id: player_id,
        symbol: symbol,
        timeframe: timeframe,
        duration_sec: duration_sec,
        initial_balance: initial_balance,
        speed: speed,
        status: 'waiting', # waiting | running | finished
        players: { player_id => player },
        subscribers: {}, # player_id => Queue
        candles: [],
        started_at: nil,
        ends_at: nil,
        feed: [{ time: Time.now.strftime('%H:%M:%S'), text: "#{nickname} 建立了對戰房間 #{room_id}" }],
        created_at: Time.now.to_f
      }

      @rooms[room_id] = room
      { room_id: room_id, player_id: player_id, room: serialize_room_detail(room) }
    end
  end

  def join_room(params)
    @mutex.synchronize do
      room_id = params['roomId'].to_s.strip.upcase
      room = @rooms[room_id]
      return { error: "找不到房間代碼「#{room_id}」" } unless room
      return { error: '該房間人數已滿 (上限 8 人)' } if room[:players].size >= 8

      player_id = "P-#{SecureRandom.hex(4)}"
      nickname = sanitize_name(params['nickname'], "玩家#{room[:players].size + 1}")
      player = {
        id: player_id,
        name: nickname,
        is_host: false,
        is_bot: false,
        ready: false,
        equity: room[:initial_balance],
        roe_pct: 0.0,
        max_dd_pct: 0.0,
        trade_count: 0,
        win_count: 0,
        liquidated: false,
        position_side: nil,
        last_action: '加入戰局',
        updated_at: Time.now.to_f
      }
      room[:players][player_id] = player
      push_feed_locked(room, "⚔️ #{nickname} 加入了房間！")
      broadcast_locked(room, 'room_update', serialize_room_detail(room))
      { room_id: room_id, player_id: player_id, room: serialize_room_detail(room) }
    end
  end

  def add_bot(params)
    @mutex.synchronize do
      room = @rooms[params['roomId'].to_s.upcase]
      return { error: '找不到房間' } unless room
      return { error: '只有房主可以新增 AI 對手' } unless room[:host_id] == params['playerId']
      return { error: '房間人數已滿 (上限 8 人)' } if room[:players].size >= 8

      bot_profiles = [
        { name: '🤖 趨勢獵手 Bot', style: :trend, lev: 10 },
        { name: '🤖 高槓桿賭徒 Bot', style: :degen, lev: 35 },
        { name: '🤖 穩健均線 Bot', style: :safe, lev: 5 },
        { name: '🤖 反轉狙擊 Bot', style: :contrarian, lev: 15 }
      ]
      used_names = room[:players].values.map { |p| p[:name] }
      profile = bot_profiles.find { |b| !used_names.include?(b[:name]) } || {
        name: "🤖 量化機器人 #{rand(10..99)}",
        style: %i[trend degen safe contrarian].sample,
        lev: [5, 10, 20, 30].sample
      }

      bot_id = "BOT-#{SecureRandom.hex(3)}"
      bot = {
        id: bot_id,
        name: profile[:name],
        is_host: false,
        is_bot: true,
        bot_style: profile[:style],
        bot_lev: profile[:lev],
        bot_entry: nil,
        bot_side: nil,
        bot_margin: 0.0,
        ready: true,
        equity: room[:initial_balance],
        roe_pct: 0.0,
        max_dd_pct: 0.0,
        trade_count: 0,
        win_count: 0,
        liquidated: false,
        position_side: nil,
        last_action: 'AI 待命中',
        updated_at: Time.now.to_f
      }
      room[:players][bot_id] = bot
      push_feed_locked(room, "#{bot[:name]} 已加入戰局！")
      broadcast_locked(room, 'room_update', serialize_room_detail(room))
      { ok: true, room: serialize_room_detail(room) }
    end
  end

  def toggle_ready(params)
    @mutex.synchronize do
      room = @rooms[params['roomId'].to_s.upcase]
      return { error: '找不到房間' } unless room
      player = room[:players][params['playerId']]
      return { error: '找不到玩家' } unless player

      player[:ready] = !player[:ready]
      broadcast_locked(room, 'room_update', serialize_room_detail(room))
      { ok: true, room: serialize_room_detail(room) }
    end
  end

  def start_match(params)
    room_ref = nil
    @mutex.synchronize do
      room = @rooms[params['roomId'].to_s.upcase]
      return { error: '找不到房間' } unless room
      return { error: '只有房主可以開始對戰' } unless room[:host_id] == params['playerId']
      return { error: '至少需要 2 位玩家（可先點「加入 AI 對手」）' } if room[:players].size < 2

      gen = ServerMarketGen.new(room[:symbol], room[:timeframe])
      room[:gen] = gen
      room[:candles] = gen.generate_initial(95)
      room[:status] = 'running'
      room[:started_at] = Time.now.to_f
      room[:ends_at] = room[:started_at] + room[:duration_sec]

      # Reset all players
      room[:players].each_value do |p|
        p[:equity] = room[:initial_balance]
        p[:roe_pct] = 0.0
        p[:max_dd_pct] = 0.0
        p[:trade_count] = 0
        p[:win_count] = 0
        p[:liquidated] = false
        p[:position_side] = nil
        p[:bot_entry] = nil
        p[:bot_side] = nil
        p[:last_action] = '對戰開始'
      end

      push_feed_locked(room, "🔥 對戰正式開始！目標：#{room[:duration_sec]} 秒內創造最高正報酬！")
      broadcast_locked(room, 'match_start', serialize_room_detail(room))
      room_ref = room
    end

    spawn_match_loop(room_ref)
    { ok: true }
  end

  def update_player_state(params)
    @mutex.synchronize do
      room = @rooms[params['roomId'].to_s.upcase]
      return { error: '找不到房間' } unless room
      player = room[:players][params['playerId']]
      return { error: '找不到玩家' } unless player

      player[:equity] = params['equity'].to_f if params['equity']
      player[:roe_pct] = params['roePct'].to_f if params['roePct']
      player[:max_dd_pct] = params['maxDrawdownPct'].to_f if params['maxDrawdownPct']
      player[:trade_count] = params['tradeCount'].to_i if params['tradeCount']
      player[:win_count] = params['winCount'].to_i if params['winCount']
      player[:liquidated] = !!params['liquidated'] unless params['liquidated'].nil?
      player[:position_side] = params['positionSide']
      player[:updated_at] = Time.now.to_f

      if params['eventText'] && !params['eventText'].to_s.empty?
        player[:last_action] = params['eventText']
        push_feed_locked(room, "#{player[:name]}：#{params['eventText']}")
      end

      broadcast_locked(room, 'room_update', serialize_room_detail(room))
      { ok: true }
    end
  end

  def send_chat(params)
    @mutex.synchronize do
      room = @rooms[params['roomId'].to_s.upcase]
      return { error: '找不到房間' } unless room
      player = room[:players][params['playerId']]
      return { error: '找不到玩家' } unless player

      msg = params['message'].to_s.strip[0, 80]
      return { ok: true } if msg.empty?

      push_feed_locked(room, "💬 #{player[:name]}: #{msg}")
      broadcast_locked(room, 'room_update', serialize_room_detail(room))
      { ok: true }
    end
  end

  def leave_room(params)
    @mutex.synchronize do
      room_id = params['roomId'].to_s.upcase
      room = @rooms[room_id]
      return { ok: true } unless room

      pid = params['playerId']
      player = room[:players].delete(pid)
      q = room[:subscribers].delete(pid)
      q&.push(nil)

      if room[:players].values.none? { |p| !p[:is_bot] }
        room[:status] = 'finished'
        @rooms.delete(room_id)
      else
        if room[:host_id] == pid
          new_host = room[:players].values.find { |p| !p[:is_bot] }
          if new_host
            new_host[:is_host] = true
            room[:host_id] = new_host[:id]
          end
        end
        push_feed_locked(room, "#{player[:name]} 離開了房間") if player
        broadcast_locked(room, 'room_update', serialize_room_detail(room))
      end
      { ok: true }
    end
  end

  def subscribe(room_id, player_id)
    @mutex.synchronize do
      room = @rooms[room_id.to_s.upcase]
      return nil unless room

      q = Queue.new
      room[:subscribers][player_id] = q
      # Immediately send snapshot
      q.push(sse_frame('room_update', serialize_room_detail(room)))
      q
    end
  end

  def unsubscribe(room_id, player_id, queue)
    @mutex.synchronize do
      room = @rooms[room_id.to_s.upcase]
      return unless room
      room[:subscribers].delete(player_id) if room[:subscribers][player_id] == queue
    end
  end

  def heartbeat_all
    @mutex.synchronize do
      @rooms.each_value do |room|
        room[:subscribers].each_value { |q| q.push(": ping\n\n") }
      end
    end
  end

  private

  def spawn_match_loop(room)
    Thread.new do
      step_ms = (TF_SECONDS[room[:timeframe]] || 900) * 1000
      tick_interval = case room[:speed]
                      when 4 then 0.35
                      when 2 then 0.65
                      else 1.1
                      end

      loop do
        sleep tick_interval
        finished = false
        @mutex.synchronize do
          break if room[:status] != 'running' || !@rooms.key?(room[:id])

          now = Time.now.to_f
          if now >= room[:ends_at]
            room[:status] = 'finished'
            settle_bots_locked(room, room[:candles].last[:close])
            push_feed_locked(room, '🏁 時間到！對戰結束，正在結算最終排行榜！')
            broadcast_locked(room, 'match_end', serialize_room_detail(room))
            finished = true
            break
          end

          last_c = room[:candles].last
          new_c = room[:gen].next_candle(last_c[:close], last_c[:time] + step_ms)
          room[:candles] << new_c
          room[:candles].shift if room[:candles].size > 350

          step_bots_locked(room, new_c)
          broadcast_locked(room, 'candle_tick', {
            candle: new_c,
            remainingSec: [0, (room[:ends_at] - now).ceil].max,
            players: sorted_players(room),
            feed: room[:feed].last(12)
          })
        end
        break if finished
      end
    end
  end

  def step_bots_locked(room, candle)
    price = candle[:close]
    room[:players].each_value do |bot|
      next unless bot[:is_bot] && !bot[:liquidated]

      if bot[:bot_side]
        # Check unrealized PnL & liquidation
        qty = (bot[:bot_margin] * bot[:bot_lev]) / bot[:bot_entry]
        pnl = (bot[:bot_side] == 'long' ? price - bot[:bot_entry] : bot[:bot_entry] - price) * qty
        # Check liquidation
        if pnl <= -bot[:bot_margin] * 0.92
          bot[:equity] = [0.0, bot[:equity] - bot[:bot_margin]].max
          bot[:roe_pct] = ((bot[:equity] - room[:initial_balance]) / room[:initial_balance]) * 100.0
          bot[:bot_side] = nil
          bot[:position_side] = nil
          bot[:trade_count] += 1
          bot[:liquidated] = true if bot[:equity] < 50
          bot[:last_action] = "💥 #{bot[:bot_lev]}x 倉位強平！"
          push_feed_locked(room, "💥 #{bot[:name]} 高槓桿遭插針強平！")
          next
        end

        live_eq = bot[:equity] + pnl
        bot[:roe_pct] = ((live_eq - room[:initial_balance]) / room[:initial_balance]) * 100.0
        roi_on_pos = (pnl / bot[:bot_margin]) * 100.0

        # Take profit or stop loss decision
        tp_target = bot[:bot_style] == :degen ? 45.0 : 18.0
        sl_target = bot[:bot_style] == :safe ? -8.0 : -18.0
        if roi_on_pos >= tp_target || roi_on_pos <= sl_target || rand < 0.08
          fee = bot[:bot_margin] * bot[:bot_lev] * 0.001
          net = pnl - fee
          bot[:equity] = [0.0, bot[:equity] + net].max
          bot[:roe_pct] = ((bot[:equity] - room[:initial_balance]) / room[:initial_balance]) * 100.0
          bot[:trade_count] += 1
          bot[:win_count] += 1 if net > 0
          bot[:bot_side] = nil
          bot[:position_side] = nil
          bot[:last_action] = "#{net >= 0 ? '🎯 止盈' : '🛡 止損'} #{net >= 0 ? '+' : ''}#{net.round(1)}U"
        end
      elsif rand < (bot[:bot_style] == :degen ? 0.35 : 0.22) && bot[:equity] > 100
        # Open new position based on recent momentum
        prev = room[:candles][-4] || candle
        momentum_up = candle[:close] >= prev[:close]
        side = if bot[:bot_style] == :contrarian
                 momentum_up ? 'short' : 'long'
               else
                 momentum_up ? 'long' : 'short'
               end
        margin_ratio = bot[:bot_style] == :degen ? 0.45 : 0.18
        bot[:bot_margin] = (bot[:equity] * margin_ratio).round(2)
        bot[:bot_entry] = price
        bot[:bot_side] = side
        bot[:position_side] = side
        bot[:last_action] = "#{side == 'long' ? '開多' : '開空'} #{bot[:bot_lev]}x"
      end
    end
  end

  def settle_bots_locked(room, price)
    room[:players].each_value do |bot|
      next unless bot[:is_bot] && bot[:bot_side]
      qty = (bot[:bot_margin] * bot[:bot_lev]) / bot[:bot_entry]
      pnl = (bot[:bot_side] == 'long' ? price - bot[:bot_entry] : bot[:bot_entry] - price) * qty
      bot[:equity] = [0.0, bot[:equity] + pnl].max
      bot[:roe_pct] = ((bot[:equity] - room[:initial_balance]) / room[:initial_balance]) * 100.0
      bot[:trade_count] += 1
      bot[:win_count] += 1 if pnl > 0
      bot[:bot_side] = nil
      bot[:position_side] = nil
    end
  end

  def push_feed_locked(room, text)
    room[:feed] << { time: Time.now.strftime('%H:%M:%S'), text: text }
    room[:feed].shift if room[:feed].size > 30
  end

  def broadcast_locked(room, event_name, payload)
    frame = sse_frame(event_name, payload)
    room[:subscribers].each_value { |q| q.push(frame) }
  end

  def sse_frame(event_name, payload)
    "event: #{event_name}\ndata: #{JSON.generate(payload)}\n\n"
  end

  def sorted_players(room)
    room[:players].values
      .sort_by { |p| [-p[:roe_pct], -p[:equity]] }
      .each_with_index
      .map do |p, idx|
        {
          rank: idx + 1,
          id: p[:id],
          name: p[:name],
          isHost: p[:is_host],
          isBot: p[:is_bot],
          ready: p[:ready],
          equity: p[:equity].round(2),
          roePct: p[:roe_pct].round(2),
          maxDrawdownPct: p[:max_dd_pct].round(2),
          tradeCount: p[:trade_count],
          winCount: p[:win_count],
          liquidated: p[:liquidated],
          positionSide: p[:position_side],
          lastAction: p[:last_action]
        }
      end
  end

  def serialize_room_summary(room)
    {
      id: room[:id],
      symbol: room[:symbol],
      timeframe: room[:timeframe],
      durationSec: room[:duration_sec],
      speed: room[:speed],
      status: room[:status],
      playerCount: room[:players].size,
      hostName: room[:players][room[:host_id]]&.dig(:name) || 'Host'
    }
  end

  def serialize_room_detail(room)
    rem = room[:ends_at] ? [0, (room[:ends_at] - Time.now.to_f).ceil].max : room[:duration_sec]
    {
      id: room[:id],
      hostId: room[:host_id],
      symbol: room[:symbol],
      timeframe: room[:timeframe],
      durationSec: room[:duration_sec],
      initialBalance: room[:initial_balance],
      speed: room[:speed],
      status: room[:status],
      remainingSec: rem,
      players: sorted_players(room),
      candles: room[:candles],
      feed: room[:feed].last(15)
    }
  end

  def generate_room_code
    chars = ('A'..'Z').to_a + ('2'..'9').to_a
    loop do
      code = Array.new(5) { chars.sample }.join
      return code unless @rooms.key?(code)
    end
  end

  def sanitize_name(raw, fallback)
    s = raw.to_s.strip[0, 18]
    s.empty? ? fallback : s
  end

  def cleanup_stale_locked
    now = Time.now.to_f
    @rooms.delete_if { |_, r| now - r[:created_at] > 3600 }
  end
end

# Custom SSE Pipe helper compatible with WEBrick
class SseStreamIO
  def initialize(queue, &on_close)
    @queue = queue
    @on_close = on_close
    @closed = false
    @buffer = +''
  end

  def read(length = nil, outbuf = +'')
    return nil if @closed

    while @buffer.empty?
      chunk = @queue.pop
      if chunk.nil?
        close
        return nil
      end
      @buffer << chunk
    end

    if length
      out = @buffer.slice!(0, length)
    else
      out = @buffer.dup
      @buffer.clear
    end
    outbuf.replace(out)
    outbuf
  end

  def close
    return if @closed
    @closed = true
    @on_close&.call
  end
end

class LocalAuthStore
  DB_PATH = File.join(ROOT_DIR, 'data', 'db.json')

  def initialize
    @mutex = Mutex.new
    FileUtils.mkdir_p(File.dirname(DB_PATH))
    @data = load_db
  end

  def register(params)
    @mutex.synchronize do
      username = params['username'].to_s.strip.downcase
      nickname = params['nickname'].to_s.strip[0, 20]
      nickname = username if nickname.empty?
      password = params['password'].to_s

      return [{ error: '帳號須為 3~20 碼英文、數字或底線' }, 400] unless username.match?(/\A[a-z0-9_]{3,20}\z/)
      return [{ error: '密碼長度至少需要 6 個字元' }, 400] if password.length < 6
      return [{ error: '此帳號已被註冊，請換一個或直接登入' }, 409] if @data['users'].key?(username)

      user_id = "U-#{SecureRandom.hex(6)}"
      salt = SecureRandom.hex(16)
      pw_hash = Digest::SHA256.hexdigest("#{salt}:#{password}")
      now = (Time.now.to_f * 1000).to_i
      token = SecureRandom.hex(24)

      @data['users'][username] = {
        'id' => user_id,
        'username' => username,
        'nickname' => nickname,
        'password_hash' => pw_hash,
        'salt' => salt,
        'created_at' => now
      }
      @data['sessions'][token] = { 'username' => username, 'expires_at' => now + 30 * 24 * 3600 * 1000 }
      @data['states'][user_id] = {
        'equity' => 10000.0,
        'total_pnl_pct' => 0.0,
        'total_trades' => 0,
        'win_rate' => 0.0,
        'trading_json' => params['tradingJson'],
        'academy_json' => params['academyJson'],
        'updated_at' => now
      }
      save_db_locked

      [{ ok: true, backend: 'local-json-db', token: token, user: { id: user_id, username: username, nickname: nickname }, state: { tradingJson: params['tradingJson'], academyJson: params['academyJson'] } }, 200]
    end
  end

  def login(params)
    @mutex.synchronize do
      username = params['username'].to_s.strip.downcase
      password = params['password'].to_s
      user = @data['users'][username]
      return [{ error: '帳號或密碼錯誤' }, 401] unless user

      check_hash = Digest::SHA256.hexdigest("#{user['salt']}:#{password}")
      return [{ error: '帳號或密碼錯誤' }, 401] unless check_hash == user['password_hash']

      now = (Time.now.to_f * 1000).to_i
      token = SecureRandom.hex(24)
      @data['sessions'][token] = { 'username' => username, 'expires_at' => now + 30 * 24 * 3600 * 1000 }
      save_db_locked

      st = @data['states'][user['id']] || {}
      [{ ok: true, backend: 'local-json-db', token: token, user: { id: user['id'], username: username, nickname: user['nickname'] }, state: { tradingJson: st['trading_json'], academyJson: st['academy_json'] } }, 200]
    end
  end

  def me(token)
    @mutex.synchronize do
      user = auth_user_locked(token)
      return [{ error: '未登入或憑證過期' }, 401] unless user

      st = @data['states'][user['id']] || {}
      [{ ok: true, backend: 'local-json-db', user: { id: user['id'], username: user['username'], nickname: user['nickname'] }, state: { tradingJson: st['trading_json'], academyJson: st['academy_json'] } }, 200]
    end
  end

  def logout(token)
    @mutex.synchronize do
      @data['sessions'].delete(token)
      save_db_locked
      [{ ok: true }, 200]
    end
  end

  def sync(token, params)
    @mutex.synchronize do
      user = auth_user_locked(token)
      return [{ error: '請先登入帳號' }, 401] unless user

      st = @data['states'][user['id']] ||= {}
      st['equity'] = params['equity'].to_f if params['equity']
      st['total_pnl_pct'] = params['totalPnlPct'].to_f if params['totalPnlPct']
      st['total_trades'] = params['totalTrades'].to_i if params['totalTrades']
      st['win_rate'] = params['winRate'].to_f if params['winRate']
      st['trading_json'] = JSON.generate(params['tradingJson']) if params['tradingJson']
      st['academy_json'] = JSON.generate(params['academyJson']) if params['academyJson']
      st['updated_at'] = (Time.now.to_f * 1000).to_i
      save_db_locked
      [{ ok: true, backend: 'local-json-db', syncedAt: st['updated_at'] }, 200]
    end
  end

  def leaderboard
    @mutex.synchronize do
      rows = @data['users'].values.map do |u|
        st = @data['states'][u['id']] || {}
        {
          nickname: u['nickname'],
          username: u['username'],
          equity: (st['equity'] || 10000.0).round(2),
          total_pnl_pct: (st['total_pnl_pct'] || 0.0).round(2),
          total_trades: st['total_trades'] || 0,
          win_rate: (st['win_rate'] || 0.0).round(1)
        }
      end.sort_by { |r| -r[:equity] }.first(20)
      [{ ok: true, backend: 'local-json-db', leaderboard: rows }, 200]
    end
  end

  private

  def auth_user_locked(token)
    return nil if token.to_s.empty?
    sess = @data['sessions'][token]
    return nil unless sess && sess['expires_at'] > (Time.now.to_f * 1000).to_i
    @data['users'][sess['username']]
  end

  def load_db
    return JSON.parse(File.read(DB_PATH)) if File.exist?(DB_PATH)
    { 'users' => {}, 'sessions' => {}, 'states' => {} }
  rescue StandardError
    { 'users' => {}, 'sessions' => {}, 'states' => {} }
  end

  def save_db_locked
    File.write(DB_PATH, JSON.pretty_generate(@data))
  end
end

rooms = RoomManager.new
auth_store = LocalAuthStore.new

server = WEBrick::HTTPServer.new(
  Port: PORT,
  BindAddress: '0.0.0.0',
  DocumentRoot: ROOT_DIR,
  AccessLog: [],
  Logger: WEBrick::Log.new($stdout, WEBrick::Log::INFO)
)

# Ensure .js and .mjs get application/javascript
WEBrick::HTTPUtils::DefaultMimeTypes['js'] = 'application/javascript'
WEBrick::HTTPUtils::DefaultMimeTypes['mjs'] = 'application/javascript'
WEBrick::HTTPUtils::DefaultMimeTypes['css'] = 'text/css'

def json_res(res, obj, status = 200)
  res.status = status
  res['Content-Type'] = 'application/json; charset=utf-8'
  res['Cache-Control'] = 'no-store'
  res['Access-Control-Allow-Origin'] = '*'
  res.body = JSON.generate(obj)
end

def parse_json_body(req)
  req.body ? JSON.parse(req.body) : {}
rescue JSON::ParserError
  {}
end

def bearer_token(req)
  h = req['Authorization'].to_s
  h.start_with?('Bearer ') ? h[7..].strip : ''
end

server.mount_proc '/api/auth/register' do |req, res|
  body, code = auth_store.register(parse_json_body(req))
  json_res(res, body, code)
end

server.mount_proc '/api/auth/login' do |req, res|
  body, code = auth_store.login(parse_json_body(req))
  json_res(res, body, code)
end

server.mount_proc '/api/auth/me' do |req, res|
  body, code = auth_store.me(bearer_token(req))
  json_res(res, body, code)
end

server.mount_proc '/api/auth/logout' do |req, res|
  body, code = auth_store.logout(bearer_token(req))
  json_res(res, body, code)
end

server.mount_proc '/api/account/sync' do |req, res|
  body, code = auth_store.sync(bearer_token(req), parse_json_body(req))
  json_res(res, body, code)
end

server.mount_proc '/api/leaderboard' do |_req, res|
  body, code = auth_store.leaderboard
  json_res(res, body, code)
end

server.mount_proc '/api/rooms' do |_req, res|
  json_res(res, { rooms: rooms.list_public_rooms })
end

server.mount_proc '/api/room/create' do |req, res|
  json_res(res, rooms.create_room(parse_json_body(req)))
end

server.mount_proc '/api/room/join' do |req, res|
  result = rooms.join_room(parse_json_body(req))
  json_res(res, result, result[:error] ? 400 : 200)
end

server.mount_proc '/api/room/add_bot' do |req, res|
  result = rooms.add_bot(parse_json_body(req))
  json_res(res, result, result[:error] ? 400 : 200)
end

server.mount_proc '/api/room/ready' do |req, res|
  result = rooms.toggle_ready(parse_json_body(req))
  json_res(res, result, result[:error] ? 400 : 200)
end

server.mount_proc '/api/room/start' do |req, res|
  result = rooms.start_match(parse_json_body(req))
  json_res(res, result, result[:error] ? 400 : 200)
end

server.mount_proc '/api/room/state' do |req, res|
  json_res(res, rooms.update_player_state(parse_json_body(req)))
end

server.mount_proc '/api/room/chat' do |req, res|
  json_res(res, rooms.send_chat(parse_json_body(req)))
end

server.mount_proc '/api/room/leave' do |req, res|
  json_res(res, rooms.leave_room(parse_json_body(req)))
end

server.mount_proc '/api/room/events' do |req, res|
  room_id = req.query['roomId']
  player_id = req.query['playerId']
  queue = rooms.subscribe(room_id, player_id)
  if queue.nil?
    json_res(res, { error: '房間不存在' }, 404)
  else
    res.status = 200
    res['Content-Type'] = 'text/event-stream; charset=utf-8'
    res['Cache-Control'] = 'no-cache, no-transform'
    res['Connection'] = 'keep-alive'
    res['X-Accel-Buffering'] = 'no'
    res['Access-Control-Allow-Origin'] = '*'
    res.chunked = true
    res.body = SseStreamIO.new(queue) { rooms.unsubscribe(room_id, player_id, queue) }
  end
end

# Cloudflare Tunnel 20s SSE Keepalive Heartbeat (prevents 100s idle timeout)
Thread.new do
  loop do
    sleep 20
    rooms.heartbeat_all
  end
end

trap('INT') { server.shutdown }
trap('TERM') { server.shutdown }

puts "=========================================================="
puts "  K-Pulse Pro 多人連線對戰伺服器已啟動！"
puts "  本機開啟: http://localhost:#{PORT}"
puts "  手機同網段連線: http://<你的電腦IP>:#{PORT}"
puts "  外網 Cloudflare Tunnel: ./start_cloudflare.sh"
puts "=========================================================="

server.start
