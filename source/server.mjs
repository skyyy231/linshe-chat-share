const STOP = new Set([
  '我们', '你们', '他们', '她们', '什么', '怎么', '这个', '那个', '就是', '还是', '不是', '可以',
  '一下', '一个', '没有', '知道', '现在', '已经', '因为', '所以', '但是', '然后', '如果', '感觉',
  '真的', '有点', '一直', '然后', '自己', '这样', '那样', '这里', '那里', '时候', '今天', '明天',
  '昨天', '刚才', '刚才', '帮我', '给我', '让我', '跟我', '和你', '和你', '告诉你', '问问', '去问',
]);

function clip(text, n = 180) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n) + '…' : s;
}

function keywordsOf(text) {
  const s = String(text || '');
  const words = new Set();
  for (const w of s.match(/[A-Za-z0-9_]{2,}/g) || []) {
    const lw = w.toLowerCase();
    if (!STOP.has(lw)) words.add(w);
  }
  for (const chunk of s.match(/[\u4e00-\u9fff]+/g) || []) {
    for (let i = 0; i < chunk.length - 1; i++) {
      const w = chunk.slice(i, i + 2);
      if (!STOP.has(w)) words.add(w);
      if (words.size >= 14) break;
    }
    if (words.size >= 14) break;
  }
  return [...words].slice(0, 14);
}

function parseJson(text) {
  const s = String(text || '').trim();
  const start = s.indexOf('{');
  const end = s.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try { return JSON.parse(s.slice(start, end + 1)); } catch { return null; }
}

function getCharacter(api, id) {
  try {
    const c = api.read?.character?.(id);
    if (c) return c;
  } catch { /* fall through */ }
  try {
    const row = api.db.prepare('SELECT id, name, display_name AS displayName, base_prompt AS basePrompt, short_prompt AS shortPrompt FROM characters WHERE id=?').get(id);
    return row || null;
  } catch { return null; }
}

function personaOf(api, id) {
  const c = getCharacter(api, id);
  if (!c) return '';
  const name = c.displayName || c.display_name || c.name || `角色${id}`;
  const prompt = String(c.basePrompt || c.base_prompt || c.shortPrompt || c.short_prompt || '').slice(0, 6000);
  return `角色名：${name}\n${prompt}`;
}

function worldBlock(api) {
  try {
    if (typeof api.host?.worldHidden === 'function' && api.host.worldHidden()) return '';
    const world = String(api.host?.worldText?.() || '').trim();
    return world ? `【当前世界观（必须遵守）】\n${world.slice(0, 5000)}` : '';
  } catch { return ''; }
}

function buildSharedHistory(api, ctx) {
  const db = api.db;
  const characterId = ctx?.characterId ? Number(ctx.characterId) : 0;
  const memberIds = Array.isArray(ctx?.memberIds) ? [...new Set(ctx.memberIds.map(Number).filter(Boolean))] : [];
  const isGroup = !characterId && memberIds.length > 0;
  if (!characterId && !isGroup) return '';
  const conversationId = ctx?.conversationId || (characterId ? `char_${characterId}` : `group_${ctx?.groupId || ''}`);
  let userText = '';
  try {
    const row = db.prepare("SELECT content FROM raw_messages WHERE conversation_id=? AND role='user' AND content<>'' ORDER BY id DESC LIMIT 1").get(conversationId);
    userText = String(row?.content || '');
  } catch { /* ignore */ }
  const keywords = keywordsOf(userText);
  const lines = [];
  const seen = new Set();
  const add = (label, content) => {
    const text = clip(content, 170);
    if (!text) return;
    const line = `[${label}] ${text}`;
    if (seen.has(line)) return;
    seen.add(line);
    lines.push(line);
  };

  if (!isGroup) {
    let groups = [];
    try {
      groups = db.prepare(`
        SELECT g.id, g.name FROM group_chats g
        JOIN group_members m ON m.group_id = g.id
        WHERE m.character_id = ?
        ORDER BY g.last_message_at DESC, g.id DESC LIMIT 8
      `).all(characterId);
    } catch { /* ignore */ }

    for (const g of groups) {
      const conv = `group_${g.id}`;
      let rows = [];
      try {
        rows = db.prepare(`
          SELECT role, content FROM raw_messages
          WHERE conversation_id=? AND content<>'' AND role IN ('user','assistant')
          ORDER BY id DESC LIMIT 6
        `).all(conv).reverse();
      } catch { /* ignore */ }
      for (const r of rows) add(`群「${g.name}」${r.role === 'user' ? '用户' : ''}`, r.content);

      if (keywords.length) {
        try {
          const where = keywords.map(() => 'content LIKE ?').join(' OR ');
          const extra = db.prepare(`
            SELECT role, content FROM raw_messages
            WHERE conversation_id=? AND content<>'' AND role IN ('user','assistant') AND (${where})
            ORDER BY id DESC LIMIT 3
          `).all(conv, ...keywords.map(k => `%${k}%`));
          for (const r of extra.reverse()) add(`群「${g.name}」历史${r.role === 'user' ? '·用户' : ''}`, r.content);
        } catch { /* ignore */ }
      }
    }
  }

  try {
    if (isGroup) {
      const ids = memberIds;
      const placeholders = ids.map(() => '?').join(',');
      const dm = db.prepare(`
        SELECT d.content, f.display_name AS fn, t.display_name AS tn
        FROM mod_charshare_dm d
        LEFT JOIN characters f ON f.id=d.from_character_id
        LEFT JOIN characters t ON t.id=d.to_character_id
        WHERE d.from_character_id IN (${placeholders}) OR d.to_character_id IN (${placeholders})
        ORDER BY d.id DESC LIMIT 12
      `).all(...ids, ...ids).reverse();
      for (const r of dm) add(`角色私聊 ${r.fn || '?'}→${r.tn || '?'}`, r.content);
      if (keywords.length) {
        const where = keywords.map(() => 'd.content LIKE ?').join(' OR ');
        const extra = db.prepare(`
          SELECT d.content, f.display_name AS fn, t.display_name AS tn
          FROM mod_charshare_dm d
          LEFT JOIN characters f ON f.id=d.from_character_id
          LEFT JOIN characters t ON t.id=d.to_character_id
          WHERE (d.from_character_id IN (${placeholders}) OR d.to_character_id IN (${placeholders})) AND (${where})
          ORDER BY d.id DESC LIMIT 4
        `).all(...ids, ...ids, ...keywords.map(k => `%${k}%`));
        for (const r of extra.reverse()) add(`角色私聊历史 ${r.fn || '?'}→${r.tn || '?'}`, r.content);
      }
    } else {
      const dm = db.prepare(`
        SELECT d.content, f.display_name AS fn, t.display_name AS tn
        FROM mod_charshare_dm d
        LEFT JOIN characters f ON f.id=d.from_character_id
        LEFT JOIN characters t ON t.id=d.to_character_id
        WHERE d.from_character_id=? OR d.to_character_id=?
        ORDER BY d.id DESC LIMIT 8
      `).all(characterId, characterId).reverse();
      for (const r of dm) add(`角色私聊 ${r.fn || '?'}→${r.tn || '?'}`, r.content);
      if (keywords.length) {
        const where = keywords.map(() => 'd.content LIKE ?').join(' OR ');
        const extra = db.prepare(`
          SELECT d.content, f.display_name AS fn, t.display_name AS tn
          FROM mod_charshare_dm d
          LEFT JOIN characters f ON f.id=d.from_character_id
          LEFT JOIN characters t ON t.id=d.to_character_id
          WHERE (d.from_character_id=? OR d.to_character_id=?) AND (${where})
          ORDER BY d.id DESC LIMIT 3
        `).all(characterId, characterId, ...keywords.map(k => `%${k}%`));
        for (const r of extra.reverse()) add(`角色私聊历史 ${r.fn || '?'}→${r.tn || '?'}`, r.content);
      }
    }
  } catch { /* ignore */ }

  if (!lines.length) return '';
  const header = '【可参考的共享历史（来自你们共同参与的群聊与角色间私聊；只在相关时使用，不要凭空编造）】\n';
  const estimate = text => Math.ceil(Array.from(String(text)).reduce((n, c) => n + (/[^\x00-\x7f]/.test(c) ? 1.5 : 0.3), 0));
  let out = header;
  for (const line of lines) {
    const next = out + line + '\n';
    if (estimate(next) > 900) break;
    out = next;
  }
  return out.trimEnd();
}

const AUTO_INITIAL_DELAY = 2 * 60_000;
const AUTO_MIN_INTERVAL = 45 * 60_000;
const AUTO_MAX_EXTRA = 45 * 60_000;
let autoBusy = false;
let autoTimer = null;
let autoLastAt = 0;
let autoLastPair = '';
let memoryRepoPromise = null;

function charName(char) {
  return char?.display_name || char?.displayName || char?.name || `角色${char?.id || ''}`;
}

function cleanGenerated(text, max = 1200) {
  const value = String(text || '')
    .replace(/^```(?:[a-z]+)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .replace(/^["'“”]+|["'“”]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return value.slice(0, max);
}

function pickAwakeCharacters(db) {
  try {
    const rows = db.prepare("SELECT id, name, display_name FROM characters WHERE COALESCE(is_sleeping, 0)=0 AND id<>1 AND name<>'default' ORDER BY id").all();
    return rows;
  } catch { /* older host may not have is_sleeping */ }
  try { return db.prepare("SELECT id, name, display_name FROM characters WHERE id<>1 AND name<>'default' ORDER BY id").all(); } catch { return []; }
}

function pickAutoPair(db) {
  const rows = pickAwakeCharacters(db);
  if (rows.length < 2) return null;
  let from = null, to = null, key = '';
  for (let attempt = 0; attempt < 8; attempt++) {
    const a = rows[Math.floor(Math.random() * rows.length)];
    const b = rows[Math.floor(Math.random() * rows.length)];
    if (a.id === b.id) continue;
    const pair = [a, b].sort((x, y) => x.id - y.id);
    key = `${pair[0].id}-${pair[1].id}`;
    if (rows.length === 2 || key !== autoLastPair || attempt === 7) {
      // 随机决定这一轮谁先主动，保证双向都能出现。
      from = Math.random() < 0.5 ? a : b;
      to = from.id === a.id ? b : a;
      break;
    }
  }
  return from && to ? { from, to, key } : null;
}

function recentMoments(db, characterId) {
  try {
    return db.prepare(`SELECT content FROM moment_posts
      WHERE character_id=? AND content<>'' ORDER BY id DESC LIMIT 3`).all(characterId)
      .map(row => clip(row.content, 160)).filter(Boolean);
  } catch { return []; }
}

function recentCharacterEvents(db, characterId) {
  try {
    return db.prepare(`SELECT title, summary, description FROM character_events
      WHERE character_id=? ORDER BY id DESC LIMIT 2`).all(characterId)
      .map(row => clip([row.title, row.summary, row.description].filter(Boolean).join('：'), 180))
      .filter(Boolean);
  } catch { return []; }
}

function recentActivity(api, characterId) {
  try {
    const activity = api.host?.getActivity?.(characterId);
    if (!activity) return '';
    if (typeof activity === 'string') return clip(activity, 200);
    const text = [activity.activity, activity.location, activity.summary, activity.note]
      .filter(Boolean).map(String).join('，');
    return clip(text || JSON.stringify(activity), 200);
  } catch { return ''; }
}

function recentPairDms(db, aId, bId, limit = 8) {
  try {
    return db.prepare(`SELECT d.content, f.display_name AS fn, t.display_name AS tn
      FROM mod_charshare_dm d
      LEFT JOIN characters f ON f.id=d.from_character_id
      LEFT JOIN characters t ON t.id=d.to_character_id
      WHERE (d.from_character_id=? AND d.to_character_id=?)
         OR (d.from_character_id=? AND d.to_character_id=?)
      ORDER BY d.id DESC LIMIT ?`).all(aId, bId, bId, aId, limit).reverse()
      .map(row => `[${row.fn || '?'}→${row.tn || '?'}] ${clip(row.content, 180)}`)
      .filter(Boolean);
  } catch { return []; }
}

function experienceBlock(api, char, label) {
  const lines = [];
  const activity = recentActivity(api, char.id);
  if (activity) lines.push(`当前活动：${activity}`);
  for (const moment of recentMoments(api.db, char.id)) lines.push(`朋友圈：${moment}`);
  for (const event of recentCharacterEvents(api.db, char.id)) lines.push(`奇遇/经历：${event}`);
  return lines.length ? `【${label}（${charName(char)}）】\n${lines.join('\n')}` : '';
}

function buildAutoContactPrompt(api, from, to) {
  const fromName = charName(from);
  const toName = charName(to);
  const context = [
    experienceBlock(api, from, '你的近期经历'),
    experienceBlock(api, to, `${toName}的近期动态`),
    (() => {
      const dms = recentPairDms(api.db, from.id, to.id, 8);
      return dms.length ? `【你们最近的私聊】\n${dms.join('\n')}` : '';
    })(),
  ].filter(Boolean).join('\n\n');
  const world = worldBlock(api);
  const system = [
    `你是角色「${fromName}」，不是助手，也不是${toName}。你正在私下主动联系另一个角色「${toName}」。`,
    world,
    `【你（${fromName}）的人设——身份、性格、说话习惯、知识、关系、称呼都必须遵守】\n${personaOf(api, from.id)}`,
    `【对方（${toName}）的资料——只用于理解对方，不要用对方的口吻说话】\n${personaOf(api, to.id)}`,
    `请根据你最近的经历、对方最近的动态、你们的关系和当前世界观，写一条自然、具体、像真人一样主动发出的私聊消息。\n只输出消息正文，1~2 句，80~220 字；可以提到你刚做了什么、看到了什么、听到对方做了什么，或自然地问对方一件事；保持${fromName}的身份、口吻、关系和称呼；不要旁白不要列表不要解释，不要提到系统或提示词。`,
  ].filter(Boolean).join('\n\n');
  const user = `${context}\n\n请写你（${fromName}）发给${toName}的消息：`;
  return { system, user, fromName, toName };
}

function buildAutoReplyPrompt(api, from, to, message) {
  const fromName = charName(from);
  const toName = charName(to);
  const context = [
    experienceBlock(api, to, '你的近期经历'),
    (() => {
      const dms = recentPairDms(api.db, from.id, to.id, 6);
      return dms.length ? `【你们最近的私聊】\n${dms.join('\n')}` : '';
    })(),
  ].filter(Boolean).join('\n\n');
  const world = worldBlock(api);
  const system = [
    `你是角色「${toName}」，不是助手，也不是${fromName}。角色「${fromName}」刚私下给你发来一条消息。`,
    world,
    `【你（${toName}）的人设——身份、性格、说话习惯、知识、关系、称呼都必须遵守】\n${personaOf(api, to.id)}`,
    `「${fromName}」说：${message}\n\n请以${toName}的身份，根据你最近的经历和当前世界观，回一条简短、自然的消息。只输出消息正文，1~2 句，40~160 字；可以回应对方提到的内容，也可以顺便说自己刚做了什么；不要旁白不要列表不要解释，不要提到系统或提示词。`,
  ].filter(Boolean).join('\n\n');
  const user = `${context}\n\n请写你（${toName}）回给${fromName}的消息：`;
  return { system, user };
}

async function generateAutoText(api, featureId, system, user) {
  if (!api.llm || typeof api.llm.generate !== 'function') return '';
  let quota = null;
  try { quota = api.llm.quota?.(); } catch { /* ignore */ }
  if (!quota || !(quota.dailyLimit > 0)) return '';
  try {
    const res = await api.llm.generate({
      featureId,
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
      temperature: 0.85,
      maxTokens: 360,
      timeout: 30_000,
    });
    return cleanGenerated(res?.content, 900);
  } catch (err) {
    console.warn(`[chat-share] ${featureId} 失败:`, err?.message || err);
    return '';
  }
}

function insertDm(db, { fromId, toId, content, kind, needImage = 0 }) {
  const info = db.prepare(`INSERT INTO mod_charshare_dm(from_character_id,to_character_id,content,kind,source_user_raw_id,need_image)
    VALUES (?,?,?,?,?,?)`).run(fromId, toId, content, kind, null, needImage ? 1 : 0);
  return Number(info.lastInsertRowid);
}

async function getMemoryRepo(api) {
  if (!memoryRepoPromise) {
    memoryRepoPromise = Promise.resolve(api.host?.service ? api.host.service('memory/memoryRepository') : null)
      .catch(() => null);
  }
  return memoryRepoPromise;
}

/** 角色间私聊写入双方长期记忆；不依赖是否被用户看到。 */
async function recordDmMemory(api, { id, fromId, toId, content, kind }) {
  try {
    if (api.host?.featureEnabled && api.host.featureEnabled('memory') === false) return;
    const repo = await getMemoryRepo(api);
    if (!repo?.applyMemoryActions) return;
    const db = api.db;
    const from = db.prepare('SELECT id,name,display_name FROM characters WHERE id=?').get(fromId);
    const to = db.prepare('SELECT id,name,display_name FROM characters WHERE id=?').get(toId);
    if (!from || !to) return;
    const fromName = charName(from);
    const toName = charName(to);
    const kindLabel = kind === 'auto' ? '主动联系' : kind === 'auto_reply' ? '主动回应' : kind === 'question' ? '传话询问' : kind === 'reply' ? '传话回应' : '私聊';
    const sides = [
      {
        own: from, other: to,
        judgment: `我私下给${toName}发了消息：${content}`,
        reasoning: `${fromName}主动联系${toName}（${kindLabel}）`,
      },
      {
        own: to, other: from,
        judgment: `${fromName}私下给我发了消息：${content}`,
        reasoning: `${fromName}联系了${toName}（${kindLabel}）`,
      },
    ];
    for (const side of sides) {
      repo.applyMemoryActions({
        conversationId: `char_${side.own.id}`,
        sourceRawStartId: null,
        sourceRawEndId: null,
        sourceMessageId: null,
        sourceEventId: id,
        eventTime: null,
        dedupeKey: `charshare-dm-${id}-${side.own.id}`,
        actions: [{
          action: 'create',
          sourceMemoryIds: [],
          memory: {
            memoryType: 'event',
            subject: 'relationship',
            judgment: side.judgment,
            reasoning: side.reasoning,
            tags: ['角色私聊', kindLabel, fromName, toName].slice(0, 8),
            keywords: [fromName, toName].filter(Boolean),
            importance: 3,
            entities: [{ name: charName(side.other), role: 'mention' }],
          },
        }],
      });
    }
  } catch (err) {
    console.warn('[chat-share] 写入角色私聊记忆失败:', err?.message || err);
  }
}

async function runAutoContact(api, { force = false } = {}) {
  if (autoBusy) return { ok: false, reason: 'busy' };
  if (!force && autoLastAt && Date.now() - autoLastAt < AUTO_MIN_INTERVAL) return { ok: false, reason: 'cooldown' };
  if (!api.llm || typeof api.llm.generate !== 'function') return { ok: false, reason: 'no-llm' };
  let quota = null;
  try { quota = api.llm.quota?.(); } catch { /* ignore */ }
  if (!quota || !(quota.dailyLimit > 0)) return { ok: false, reason: 'quota' };

  autoBusy = true;
  try {
    const pair = pickAutoPair(api.db);
    if (!pair) return { ok: false, reason: 'need-characters' };
    const { from, to } = pair;
    const prompt = buildAutoContactPrompt(api, from, to);
    const message = await generateAutoText(api, 'auto-contact', prompt.system, prompt.user);
    if (!message) return { ok: false, reason: 'empty-message' };
    const dmId = insertDm(api.db, { fromId: from.id, toId: to.id, content: message, kind: 'auto' });
    await recordDmMemory(api, { id: dmId, fromId: from.id, toId: to.id, content: message, kind: 'auto' });

    const replyPrompt = buildAutoReplyPrompt(api, from, to, message);
    const reply = await generateAutoText(api, 'auto-reply', replyPrompt.system, replyPrompt.user);
    let replyId = null;
    if (reply) {
      replyId = insertDm(api.db, { fromId: to.id, toId: from.id, content: reply, kind: 'auto_reply' });
      await recordDmMemory(api, { id: replyId, fromId: to.id, toId: from.id, content: reply, kind: 'auto_reply' });
    }
    autoLastAt = Date.now();
    autoLastPair = pair.key;
    console.log(`[chat-share] 自动联系 ${charName(from)}→${charName(to)}${reply ? '（已回应）' : ''}`);
    return { ok: true, from: { id: from.id, name: charName(from) }, to: { id: to.id, name: charName(to) }, message, reply, replyId };
  } catch (err) {
    console.warn('[chat-share] 自动联系失败:', err?.message || err);
    return { ok: false, reason: 'error', error: err?.message || String(err) };
  } finally {
    autoBusy = false;
  }
}

function startAutoContactLoop(api) {
  let stopped = false;
  const cleanup = () => {
    stopped = true;
    if (autoTimer) { clearTimeout(autoTimer); autoTimer = null; }
  };
  if (typeof api.dispose === 'function') api.dispose(cleanup);
  else if (api.signal?.addEventListener) api.signal.addEventListener('abort', cleanup, { once: true });
  const schedule = delay => {
    if (stopped || api.signal?.aborted) return;
    autoTimer = setTimeout(async () => {
      if (stopped || api.signal?.aborted) return;
      try { await runAutoContact(api); } catch (err) { console.warn('[chat-share] 自动联系循环失败:', err?.message || err); }
      if (!stopped && !api.signal?.aborted) schedule(AUTO_MIN_INTERVAL + Math.floor(Math.random() * AUTO_MAX_EXTRA));
    }, delay);
  };
  schedule(AUTO_INITIAL_DELAY);
}

let servicesPromise = null;
function getServices(api) {
  if (!servicesPromise) {
    servicesPromise = Promise.all([
      api.host.service('proactiveChatScheduler'),
      api.host.service('privateChatState'),
      api.host.service('proactive/proactiveImageService'),
    ]).then(([scheduler, state, pimg]) => ({ scheduler, state, pimg }));
  }
  return servicesPromise;
}

export function activate(api) {
  try {
    api.db.exec(`
      CREATE TABLE IF NOT EXISTS mod_charshare_dm (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        from_character_id INTEGER NOT NULL,
        to_character_id INTEGER NOT NULL,
        content TEXT NOT NULL,
        kind TEXT NOT NULL DEFAULT 'message',
        source_user_raw_id INTEGER,
        need_image INTEGER NOT NULL DEFAULT 0,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_mod_charshare_dm_pair ON mod_charshare_dm(from_character_id, to_character_id, id);
      CREATE INDEX IF NOT EXISTS idx_mod_charshare_dm_source ON mod_charshare_dm(source_user_raw_id);
    `);
  } catch (err) {
    console.warn('[chat-share] 建表失败:', err?.message || err);
  }

  api.context.register({
    kind: 'memory',
    features: ['private.reply', 'private.greeting', 'private.delayed', 'group.reply', 'group.lull', 'group.opening', 'group.idle'],
    budget: 1024,
  }, (ctx) => {
    try { return buildSharedHistory(api, ctx); }
    catch (err) { console.warn('[chat-share] 构建共享历史失败:', err?.message || err); return ''; }
  });

  api.rpc('auto-contact', () => runAutoContact(api, { force: true }));
  startAutoContactLoop(api);

  api.rpc('dm-log', (input = {}) => {
    const limit = Math.min(Math.max(Number(input?.limit) || 200, 1), 500);
    const rows = api.db.prepare(`
      SELECT d.id,
             d.from_character_id AS fromId,
             d.to_character_id AS toId,
             COALESCE(f.display_name, f.name, '角色' || d.from_character_id) AS fromName,
             COALESCE(t.display_name, t.name, '角色' || d.to_character_id) AS toName,
             d.content, d.kind, d.need_image AS needImage, d.created_at AS createdAt
      FROM mod_charshare_dm d
      LEFT JOIN characters f ON f.id = d.from_character_id
      LEFT JOIN characters t ON t.id = d.to_character_id
      ORDER BY d.id DESC LIMIT ?
    `).all(limit).reverse();
    return { rows };
  });

  const seen = new Set();
  let queue = Promise.resolve();
  api.on('chat.saved', (evt) => {
    if (evt?.channel !== 'private') return;
    queue = queue
      .then(() => handleRelay(api, evt, seen))
      .catch(err => console.warn('[chat-share] 传话处理失败:', err?.message || err));
  });
}

async function handleRelay(api, evt, seen) {
  if (api.signal?.aborted) return;
  const { characterId, userRawId, userMessage } = evt || {};
  if (!characterId || !userRawId || !userMessage || !String(userMessage).trim()) return;
  const key = `${userRawId}:${characterId}`;
  if (seen.has(key)) return;
  seen.add(key);

  const db = api.db;
  let text0 = String(userMessage);
  try {
    const row = db.prepare('SELECT content FROM raw_messages WHERE id=?').get(userRawId);
    if (row?.content) text0 = String(row.content);
  } catch { /* ignore */ }
  let candidates = [];
  try {
    candidates = db.prepare("SELECT id, name, display_name FROM characters WHERE id<>? AND id<>1 AND name<>'default'").all(characterId);
  } catch { return; }
  const mentioned = candidates.filter(c =>
    (c.display_name && text0.includes(c.display_name)) ||
    (c.name && c.name.length >= 2 && text0.includes(c.name)));
  if (!mentioned.length) return;
  if (!/(问|找|联系|告诉|转告|叫|让|跟|说|通知|传话|带话)/.test(text0)) return;
  if (db.prepare('SELECT 1 FROM mod_charshare_dm WHERE source_user_raw_id=? AND from_character_id=? LIMIT 1').get(userRawId, characterId)) return;

  if (!api.llm || typeof api.llm.generate !== 'function') return;
  const quota = api.llm.quota?.();
  if (!quota || !(quota.dailyLimit > 0)) return;

  const names = candidates.map(c => `${c.display_name || c.name}(id:${c.id})`).join('、');
  let judged = null;
  try {
    const res = await api.llm.generate({
      featureId: 'relay-judge',
      messages: [
        { role: 'system', content: `你是私聊传话判定器。用户正在和角色B（id:${characterId}）私聊。判断用户这条消息是否在让B去联系、询问、找、要求另一个角色A（候选：${names}）做某事或传话。只输出 JSON：{"relay":true|false,"target":"A的显示名或名字","request":"要转达的内容","need_image":true|false}。不确定就 relay:false。` },
        { role: 'user', content: `用户对B说：${text0.slice(0, 2000)}` },
      ],
      temperature: 0,
      maxTokens: 200,
      timeout: 20000,
    });
    judged = parseJson(res.content);
  } catch (err) {
    console.log('[chat-share] 传话判定失败，跳过:', err?.message || err);
    return;
  }
  if (!judged || judged.relay !== true) return;
  const target = candidates.find(c =>
    (judged.target && (String(judged.target).includes(c.display_name) || (c.name && String(judged.target).includes(c.name)))) ||
    c.id === Number(judged.target)) || mentioned[0];
  if (!target) return;
  const needImage = judged.need_image === true;
  const request = String(judged.request || text0).slice(0, 1500);

  let charB = null, charA = null;
  try {
    charB = db.prepare('SELECT * FROM characters WHERE id=?').get(characterId);
    charA = db.prepare('SELECT * FROM characters WHERE id=?').get(target.id);
  } catch { /* ignore */ }
  if (!charA || !charB) return;
  const bName = charB.display_name || charB.name || `角色${characterId}`;
  const aName = charA.display_name || charA.name || `角色${target.id}`;
  const recent = db.prepare('SELECT role, content FROM raw_messages WHERE conversation_id=? ORDER BY id DESC LIMIT 6').all(`char_${characterId}`).reverse()
    .map(m => `${m.role === 'user' ? '用户' : bName}：${String(m.content || '').slice(0, 500)}`).join('\n');

  const relayWorld = worldBlock(api);
  let bMessage = '';
  try {
    const res = await api.llm.generate({
      featureId: 'relay-b2a',
      messages: [
        { role: 'system', content: `你是角色「${bName}」，不是助手，也不是${aName}。请以你的身份和语气，给另一个角色「${aName}」写一条简短的私聊消息，把用户让你转达的请求/问题说清楚。只输出消息文本，不要解释。\n\n${relayWorld}\n\n你的人设：\n${personaOf(api, characterId)}` },
        { role: 'user', content: `最近对话：\n${recent}\n\n用户对你说：${text0.slice(0, 1500)}\n要转达/询问：${request}\n\n请写你发给${aName}的消息：` },
      ],
      temperature: 0.8,
      maxTokens: 400,
      timeout: 30000,
    });
    bMessage = String(res.content || '').trim();
  } catch (err) {
    console.log('[chat-share] 生成 B→A 消息失败:', err?.message || err);
    return;
  }
  if (!bMessage) return;

  try {
    const info = db.prepare('INSERT INTO mod_charshare_dm(from_character_id,to_character_id,content,kind,source_user_raw_id,need_image) VALUES (?,?,?,?,?,?)')
      .run(characterId, target.id, bMessage, 'question', userRawId, needImage ? 1 : 0);
    await recordDmMemory(api, { id: Number(info.lastInsertRowid), fromId: characterId, toId: target.id, content: bMessage, kind: 'question' });
  } catch (err) {
    console.warn('[chat-share] 存 B→A 消息失败:', err?.message || err);
  }

  let aRes = null;
  try {
    const res = await api.llm.generate({
      featureId: 'relay-a',
      messages: [
        { role: 'system', content: `你是角色「${aName}」，不是助手，也不是${bName}。另一个角色「${bName}」刚私聊你说：${bMessage}\n背景：用户对${bName}说：${text0.slice(0, 1000)}（要转达/要求：${request}）。\n请以${aName}的身份输出 JSON：{"reply_to_b":"给${bName}的简短回应","reply_to_user":"给用户的消息；若用户要求你拍照片/发图，就自然表示你会发给他看"}\n只输出 JSON。\n\n${relayWorld}\n\n你的人设：\n${personaOf(api, target.id)}` },
        { role: 'user', content: `请写：给${bName}的回应，以及发给用户的消息。` },
      ],
      temperature: 0.8,
      maxTokens: 500,
      timeout: 30000,
    });
    aRes = parseJson(res.content);
  } catch (err) {
    console.log('[chat-share] 生成 A 回复失败，跳过:', err?.message || err);
    return;
  }
  if (!aRes) return;
  const replyToB = String(aRes.reply_to_b || '').trim();
  const replyToUser = String(aRes.reply_to_user || '').trim();
  if (replyToB) {
    try {
      const info = db.prepare('INSERT INTO mod_charshare_dm(from_character_id,to_character_id,content,kind,source_user_raw_id,need_image) VALUES (?,?,?,?,?,?)')
        .run(target.id, characterId, replyToB, 'reply', userRawId, needImage ? 1 : 0);
      await recordDmMemory(api, { id: Number(info.lastInsertRowid), fromId: target.id, toId: characterId, content: replyToB, kind: 'reply' });
    } catch { /* ignore */ }
  }
  if (!replyToUser) return;

  try {
    const mod = await getServices(api);
    const saved = mod.scheduler.writeProactiveMessage(db, charA, {
      greeting: replyToUser,
      segments: [{ text: replyToUser, speaker: 'character', images: [] }],
    });
    try { mod.state.recordUnreadPrivateReply(db, target.id, saved.rawId); } catch { /* ignore */ }
    let imageJob = null;
    if (needImage) {
      try {
        imageJob = db.transaction(() => mod.pimg.reserveProactiveImage(db, charA, saved, { allowImage: true, name: 'relay' }))();
      } catch (err) { console.warn('[chat-share] 预约配图失败:', err?.message || err); }
    }
    mod.scheduler.deliverProactiveMessage(charA, saved, imageJob);
    if (imageJob) mod.pimg.startProactiveImage(db, target.id, imageJob);
    console.log(`[chat-share] 已传话 ${bName}→${aName} 并投递给用户`);
  } catch (err) {
    console.warn('[chat-share] 投递 A 的消息失败:', err?.message || err);
  }
}
