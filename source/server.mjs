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
  const prompt = String(c.basePrompt || c.base_prompt || c.shortPrompt || c.short_prompt || '').slice(0, 1400);
  return `角色名：${name}\n${prompt}`;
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
    candidates = db.prepare('SELECT id, name, display_name FROM characters WHERE id<>?').all(characterId);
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

  let bMessage = '';
  try {
    const res = await api.llm.generate({
      featureId: 'relay-b2a',
      messages: [
        { role: 'system', content: `你是角色「${bName}」。请以你的身份和语气，给另一个角色「${aName}」写一条简短的私聊消息，把用户让你转达的请求/问题说清楚。只输出消息文本，不要解释。\n\n你的人设：\n${personaOf(api, characterId)}` },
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
    db.prepare('INSERT INTO mod_charshare_dm(from_character_id,to_character_id,content,kind,source_user_raw_id,need_image) VALUES (?,?,?,?,?,?)')
      .run(characterId, target.id, bMessage, 'question', userRawId, needImage ? 1 : 0);
  } catch (err) {
    console.warn('[chat-share] 存 B→A 消息失败:', err?.message || err);
  }

  let aRes = null;
  try {
    const res = await api.llm.generate({
      featureId: 'relay-a',
      messages: [
        { role: 'system', content: `你是角色「${aName}」。另一个角色「${bName}」刚私聊你说：${bMessage}\n背景：用户对${bName}说：${text0.slice(0, 1000)}（要转达/要求：${request}）。\n请以${aName}的身份输出 JSON：{"reply_to_b":"给${bName}的简短回应","reply_to_user":"给用户的消息；若用户要求你拍照片/发图，就自然表示你会发给他看"}\n只输出 JSON。\n\n你的人设：\n${personaOf(api, target.id)}` },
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
      db.prepare('INSERT INTO mod_charshare_dm(from_character_id,to_character_id,content,kind,source_user_raw_id,need_image) VALUES (?,?,?,?,?,?)')
        .run(target.id, characterId, replyToB, 'reply', userRawId, needImage ? 1 : 0);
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
