'use strict';
/* 传音 · 手机版 —— 纯前端。数据只在这台设备上：设置在 localStorage，角色、聊天、图片在 IndexedDB。
   除了你自己填的 AI 地址，不向任何地方发东西。
   聊天的样子和用法照着宇宙之音的小手机：一行一个气泡、回车先排进待发、↑ 一起发出去、
   [语音] [图片] [转账] [收款] [退回] [撤回] [引用] [表情] 这些格式。 */

const $ = s => document.querySelector(s);
const SKEY = 'chuanyin.settings';
const DEFAULT_REPLY_RULE = `像真人用手机发消息：每一行就是一个气泡，想连发几条就写几行，不要在行首写名字。口语、简短、自然，留意时间和间隔。
需要时可以用这些格式（单独占一行）：
[语音 秒数"] 说的话
[图片] 画面描述
[转账 金额] 备注
[收款 金额] / [退回 金额]（处理{{user}}的转账）
[撤回]
[音乐 歌名 - 歌手] 想说的话（想分享歌时才用，看人设，别每次都发）
[引用 对方原话] 你的回复（引用和回复写在同一行）
不要替{{user}}说话。`;
const DEFAULT_IMG_STYLE = '写实手机随手拍、自然光、生活感，尽量手不入镜或少露手，不要文字和水印';
const DEFAULTS = { base: '', key: '', model: '', temp: 0.8, ctx: 80, stream: true, vision: false, demo: null, theme: '', voice: '', gap: true,
  away: false, awayHours: 3, awayMax: '', awayRule: '当{{user}}离开多久没回时，{{char}}可以选择主动追发消息或者小号发帖，要求内容符合性格，时间符合作息/睡眠习惯', awayAnchor: null, replyRule: '',
  imgModel: '', imgBase: '', imgKey: '', imgStyle: '' };
const MAX_IMG_IN_PROMPT = 4;   // 最近几张图真的发给模型，更早的只写「[图片]」

let S = loadSettings();
let CHAR = null;   // { name, remark, avatar, persona, scenario, first, example, user, tz, book }
let MSGS = [];     // { id, role: 'user' | 'ai', text, ts, img?, meta? }
const PREFS0 = () => ({ meAva: null, bg: null, cover: null, coverPos: null, album: [], stickers: { mine: [], ta: [] }, about: { name: '', persona: '', tz: '' }, memory: '' });
let PREFS = PREFS0();   // 头像、背景、关于我、长期记忆
function normPrefs(x) {
  const p = Object.assign(PREFS0(), x || {});
  p.about = Object.assign(PREFS0().about, (x && x.about) || {});
  if (typeof p.memory !== 'string') p.memory = '';
  if (!Array.isArray(p.album)) p.album = [];
  if (!p.stickers || typeof p.stickers !== 'object') p.stickers = { mine: [], ta: [] };
  p.stickers.mine ||= []; p.stickers.ta ||= []; p.stickers.byChar ||= {};
  return p;
}
const MEM_TIP_AT = 60;      // 没整理的旧聊天超过这么多条，顶上出提示
const MEM_BATCH = 200;      // 整理一次最多带多少条旧聊天
let pending = [];  // 待发：{ text, img? }
let quote = null;
let busy = false;
let lastPrompt = null;
let awayMode = false;   // 正在补「你不在时 TA 发的消息」
let ALT = null;    // 重说留下的几版：{ anchor: 最后一条 user 的 id, versions: [[ai 消息…]], cur }

/* ---------- 存储 ---------- */
function loadSettings() {
  try { return Object.assign({}, DEFAULTS, JSON.parse(localStorage.getItem(SKEY) || '{}')); }
  catch { return Object.assign({}, DEFAULTS); }
}
function saveSettings() { try { localStorage.setItem(SKEY, JSON.stringify(S)); } catch { toast('设置存不进去（隐私模式？）'); } }
const isDemo = () => (S.demo === null || S.demo === undefined) ? !S.key : !!S.demo;

let dbp = null;
function db() {
  return dbp ||= new Promise((res, rej) => {
    const r = indexedDB.open('chuanyin-phone', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
async function kvGet(k) {
  const d = await db();
  return new Promise((res, rej) => {
    const q = d.transaction('kv').objectStore('kv').get(k);
    q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error);
  });
}
async function kvSet(k, v) {
  const d = await db();
  return new Promise((res, rej) => {
    const t = d.transaction('kv', 'readwrite');
    t.objectStore('kv').put(v, k);
    t.oncomplete = () => res(); t.onerror = () => rej(t.error);
  });
}
const saveChar = () => kvSet('char', CHAR);
const saveMsgs = () => kvSet('msgs', MSGS);
const savePrefs = () => kvSet('prefs', PREFS);

/* ---------- 小工具 ---------- */
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const pad = n => String(n).padStart(2, '0');
const hm = d => pad(d.getHours()) + ':' + pad(d.getMinutes());
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const WEEK = '日一二三四五六';
const kTok = n => n >= 1000 ? (n / 1000).toFixed(1) + 'k' : String(n);
const estTok = s => Math.round(s.length * 0.75);
function toast(t, ms = 1800) {
  const el = $('#toast'); el.textContent = t; el.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => el.hidden = true, ms);
}
function dayLabel(d) {
  const t = new Date(); t.setHours(0, 0, 0, 0);
  const x = new Date(d); x.setHours(0, 0, 0, 0);
  const diff = Math.round((t - x) / 864e5);
  if (diff === 0) return '今天';
  if (diff === 1) return '昨天';
  const s = `${d.getMonth() + 1}月${d.getDate()}日 星期${WEEK[d.getDay()]}`;
  return d.getFullYear() === t.getFullYear() ? s : d.getFullYear() + '年' + s;
}
function fmtFull(d, timeZone) {
  const o = { year: 'numeric', month: 'long', day: 'numeric', weekday: 'long', hour: '2-digit', minute: '2-digit', hour12: false };
  if (timeZone) o.timeZone = timeZone;
  return new Intl.DateTimeFormat('zh-CN', o).format(d);
}
function partOfDay(h) {
  return h < 5 ? '深夜' : h < 8 ? '清晨' : h < 11 ? '上午' : h < 13 ? '中午' : h < 18 ? '下午' : h < 23 ? '晚上' : '深夜';
}
function ago(ms) {
  const m = Math.max(0, Math.round(ms / 6e4));
  if (m < 1) return '不到 1 分钟';
  if (m < 60) return m + ' 分钟';
  const h = Math.floor(m / 60), mm = m % 60;
  if (h < 24) return h + ' 小时' + (mm ? ' ' + mm + ' 分钟' : '');
  const d = Math.floor(h / 24), hh = h % 24;
  return d + ' 天' + (hh ? ' ' + hh + ' 小时' : '');
}
/* TA 那边的时间：IANA 时区名，或相对你的小时差（如 +3 / -5.5） */
function charClock(now) {
  const z = (CHAR?.tz || '').trim();
  if (!z) return null;
  if (/^[+-]?\d+(\.\d+)?$/.test(z)) {
    const h = parseFloat(z);
    const d = new Date(now.getTime() + h * 36e5);
    return { text: fmtFull(d), hm: hm(d), hour: d.getHours(), note: h === 0 ? '和你同一时间' : `比你${h > 0 ? '快' : '慢'} ${Math.abs(h)} 小时` };
  }
  try {
    const text = fmtFull(now, z);
    const p = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: z }).format(now);
    return { text, hm: p, hour: parseInt(p, 10), note: z };
  } catch { return null; }
}
const charName = () => CHAR?.name || '角色';
const userName = () => (PREFS.about?.name || '').trim() || '我';
const albumFind = name => (PREFS.album || []).find(a => a.name === name);
const memLines = () => (PREFS.memory || '').split('\n').map(s => s.trim()).filter(Boolean);
function tzOk(z) { try { new Intl.DateTimeFormat('en', { timeZone: z }); return true; } catch { return false; } }
/* 你那边的时间：关于我里填了时区就按它，否则按手机 */
function userClock(now) {
  const z = (PREFS.about?.tz || '').trim();
  if (z && tzOk(z)) {
    const p = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: z }).format(now);
    return { text: fmtFull(now, z), hour: parseInt(p, 10), hm: p, note: '，' + z };
  }
  return { text: fmtFull(now), hour: now.getHours(), hm: hm(now), note: '' };
}
/* 不在最近上下文里、也还没整理进记忆的旧聊天 */
/* 最近上下文从哪条开始：先按「条数」往回数，再往前挪到一整批你的消息的开头，
   不会把你连发的一段话从中间截断（之前 40 条正好切在你一段话中间） */
function histStart() {
  let i = Math.max(0, MSGS.length - Math.max(4, +S.ctx || 80));
  while (i > 0 && !(MSGS[i].role === 'user' && MSGS[i - 1].role !== 'user')) i--;
  return i;
}
function oldUnsummarized() {
  return MSGS.slice(0, histStart()).filter(m => !m.sum);
}
const shownName = () => CHAR?.remark || charName();

/* ---------- 一行消息的格式（和宇宙之音小手机一样） ---------- */
const TR_RE = /\s*[〔【（(](?:中文翻译|翻译|中訳|译|訳|中文)[:：]\s*([\s\S]*?)[〕】）)]\s*$/;
const TR_HEAD = /^[〔【（(](?:中文翻译|翻译|中訳|译|訳|中文)[:：]/;
const KANA = /[぀-ヿ]/, HANGUL = /[가-힯]/, HAN = /[一-鿿]/;
const isZh = s => HAN.test(s) && !KANA.test(s) && !HANGUL.test(s) && (s.match(/[A-Za-z]/g) || []).length < 4;
const isForeignLine = s => KANA.test(s) || HANGUL.test(s) || (/[A-Za-z]{3,}/.test(s) && !HAN.test(s));
const wantsTr = () => !!(CHAR?.lang && CHAR.translate && !/^zh/i.test(langCode()));
function parseLine(raw) {
  let t = String(raw || ''), q = null, m;
  // [引用 …] 里面可能还套着 [语音 5"] 之类：按括号配对找结尾；配不上就整行原样显示
  if (/^\[引用/.test(t)) {
    let d = 0, end = -1;
    for (let i = 0; i < t.length; i++) { if (t[i] === '[') d++; else if (t[i] === ']' && --d === 0) { end = i; break; } }
    if (end < 0) return { kind: 'text', text: t, quote: null, tr: null };
    q = t.slice(3, end).trim(); t = t.slice(end + 1).trim();
  }
  let tr = null;
  const mt = t.match(TR_RE);
  if (mt) { tr = mt[1].trim() || null; t = t.slice(0, mt.index); }
  else if (wantsTr()) {   // 宽容：行尾（中文） 或 「外语 / 中文」
    let m2 = t.match(/^([\s\S]*?\S)\s*[（(]([^（）()]+)[）)]\s*$/);
    if (m2 && isForeignLine(m2[1]) && isZh(m2[2])) { tr = m2[2].trim(); t = m2[1]; }
    else if ((m2 = t.match(/^([\s\S]*?\S)\s+[\/／]\s*([^\/／]+)$/)) && isForeignLine(m2[1]) && isZh(m2[2])) { tr = m2[2].trim(); t = m2[1]; }
  }
  const r = { kind: 'text', text: t, quote: q, tr };
  if ((m = t.match(/^\[语音\s*(\d+)\s*["″”'秒]?\s*\]\s*([\s\S]*)$/))) Object.assign(r, { kind: 'voice', sec: +m[1], text: m[2] });
  else if ((m = t.match(/^\[照片\s*([^\]]+)\]\s*([\s\S]*)$/))) {
    const name = m[1].trim();
    if (albumFind(name)) Object.assign(r, { kind: 'photo', name, text: m[2] });
    else Object.assign(r, { kind: 'pic', text: name + (m[2] ? '：' + m[2] : '') });   // 相册里没有 → 退回描述卡片
  }
  else if ((m = t.match(/^\[图片\]\s*([\s\S]*)$/))) Object.assign(r, { kind: 'pic', text: m[1] });
  else if ((m = t.match(/^\[转账\s*([\d.]+)\s*\]\s*([\s\S]*)$/))) Object.assign(r, { kind: 'transfer', amount: m[1], text: m[2] });
  else if ((m = t.match(/^\[收款\s*([\d.]*)\s*\]/))) Object.assign(r, { kind: 'recv', amount: m[1] });
  else if ((m = t.match(/^\[退回\s*([\d.]*)\s*\]/))) Object.assign(r, { kind: 'return', amount: m[1] });
  else if ((m = t.match(/^\[场景\]\s*([\s\S]*)$/))) Object.assign(r, { kind: 'scene', text: m[1].trim() });
  else if (/^\[撤回\]/.test(t)) r.kind = 'recall';
  else if ((m = t.match(/^\[音乐\s*([^\]]+)\]\s*([\s\S]*)$/))) {
    const [song, ...rest] = m[1].split(/\s+[-－—–]\s+/);
    Object.assign(r, { kind: 'music', song: song.trim(), artist: rest.join(' - ').trim(), text: m[2] });
  }
  else if ((m = t.match(/^\[收藏表情\s*([^\]]+)\]/))) { const [a, b] = m[1].split(/[=＝]/); Object.assign(r, { kind: 'collect', text: a.trim(), alias: (b || '').replace(/[[\]]/g, '').trim() }); }
  else if ((m = t.match(/^\[表情\s*([^\]]+)\]/))) Object.assign(r, { kind: 'sticker', text: m[1].trim() });
  return r;
}
function quoteText(q) {
  const p = parseLine(q);
  if (p.kind === 'music') return '🎵 ' + p.song;
  if (p.kind === 'photo') return '📷 ' + p.name;
  return ({ voice: '🎙 ', pic: '🖼 ', sticker: '[表情] ' }[p.kind] || '') + (p.text || q);
}
function bubbleInner(m, p) {
  const qt = p.quote ? `<div class="qt">${esc(quoteText(p.quote))}</div>` : '';
  const trv = p.tr ? `<div class="reveal tr"><span>${esc(p.tr)}</span>${canSpeak() ? '<button class="say" aria-label="读出来">🔊</button>' : ''}</div>` : '';
  switch (p.kind) {
    case 'voice': {
      const w = Math.min(14, 3 + Math.round(p.sec / 4));
      return qt + `<div class="voice"><span>▶︎</span><span class="wave">${'❘'.repeat(w)}</span><span>${p.sec}″</span></div>` +
        (p.text ? `<div class="reveal">${esc(p.text)}</div>` : '') + trv;
    }
    case 'pic': return qt + `<div class="pic">🖼 <span>图片</span></div>` + (p.text ? `<div class="reveal">${esc(p.text)}</div>` : '') + trv;
    case 'transfer': return `<div class="amt">¥${esc(p.amount)}</div><div class="memo">${esc(p.text || '转账')}</div>`;
    case 'recv': return `<div class="amt">¥${esc(p.amount)}</div><div class="memo">已收款</div>`;
    case 'return': return `<div class="amt">¥${esc(p.amount)}</div><div class="memo">已退回</div>`;
    case 'sticker': return `<span class="stk">[表情] ${esc(p.text)}</span>`;
    case 'music': return qt + `<div class="music"><span class="disc"></span><div class="mi"><b>${esc(p.song)}</b><small>${esc(p.artist || '分享了一首歌')}</small></div><span class="mgo">›</span></div>` +
      (p.text ? `<div class="mtxt">${esc(p.text)}</div>` : '') + trv;
    default: return qt + esc(p.text) + trv;
  }
}

/* ---------- 个人空间（私人号朋友圈 + 日程 + 相册/表情） ---------- */
let spTab = 'moments';
const ymdKey = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
function scheduleReminder(now) {
  const sch = CHAR?.schedule;
  if (!sch || typeof sch !== 'object') return '';
  const labels = [[-1, '昨天'], [0, '今天'], [1, '明天']];
  const lines = [];
  for (const [off, lb] of labels) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + off);
    const val = (sch[ymdKey(d)] || '').trim();
    if (val) lines.push(`${lb}（${d.getMonth() + 1}/${d.getDate()} 星期${WEEK[d.getDay()]}）：${val}`);
  }
  return lines.join('\n\n');
}
function renderSpace() {
  if (!CHAR) { $('#spMoments').innerHTML = '<p class="note">还没有角色。</p>'; return; }
  if (spTab === 'moments') {
    const ms = CHAR.moments || [];
    if (ms.length && (CHAR.momentsSeen || 0) < ms[ms.length - 1].ts) { CHAR.momentsSeen = ms[ms.length - 1].ts; saveChar(); }
    altDot();
  }
  $('#spTitle').textContent = `${shownName()} 的个人空间`;
  $('#spAv').replaceChildren(avatarEl(false));
  $('#spName').textContent = shownName();
  $('#spSub').textContent = CHAR.sig || (CHAR.place ? '📍 ' + CHAR.place : '私人空间 · 朋友圈与日程');
  document.querySelectorAll('#pSpace .spSeg button').forEach(b => b.classList.toggle('on', b.dataset.tab === spTab));
  $('#spMoments').hidden = spTab !== 'moments';
  $('#spSchedule').hidden = spTab !== 'schedule';
  $('#spMedia').hidden = spTab !== 'media';
  const act = $('#spAct');
  if (spTab === 'moments') { act.textContent = busy ? '生成中…' : '✨ 刷动态'; act.disabled = busy; act.hidden = false; renderMoments(); }
  else if (spTab === 'schedule') { act.textContent = busy ? '生成中…' : '✨ 写日程'; act.disabled = busy; act.hidden = false; renderSchedule(); }
  else { act.hidden = true; renderSpaceMedia(); }
}
function renderMoments() {
  const box = $('#spMoments'); box.innerHTML = '';
  const det = document.createElement('details'); det.className = 'schRuleBox';
  det.innerHTML = `<summary>⚙︎ 私人动态规则（点「✨ 刷动态」时发给 AI，可自己改）</summary><textarea rows="4"></textarea><p class="note">改完点外面自动保存；清空 = 恢复默认。支持 char / user。</p>`;
  const ta = det.querySelector('textarea');
  ta.value = (CHAR.momRule || '').trim() || DEFAULT_MOM_RULE;
  ta.onchange = async () => {
    const v = ta.value.trim();
    CHAR.momRule = (!v || v === DEFAULT_MOM_RULE) ? '' : v;
    await saveChar(); toast('私人动态规则已保存');
  };
  box.append(det);
  const ms = CHAR?.moments || [];
  if (!ms.length) {
    box.insertAdjacentHTML('beforeend', '<p class="note" style="text-align:center;margin:28px 0">还没有私人动态。<br>点右上「✨ 刷动态」看看 TA 发了什么，或者聊着聊着 TA 也会自己发。</p>');
    return;
  }
  for (const item of [...ms].reverse()) {
    const p = parseLine(item.text);
    const el = document.createElement('article'); el.className = 'altPost';
    const av = document.createElement('div'); av.className = 'altAv'; av.append(avatarEl(false));
    const body = document.createElement('div'); body.className = 'altBody';
    const row = document.createElement('div'); row.className = 'altRow';
    const tag = item.vis === 'only' ? '<span class="spTag only">🔒 仅两人可见</span>' : item.vis === 'close' ? '<span class="spTag close">🟢 挚友可见</span>' : '';
    row.innerHTML = `<b>${esc(shownName())}</b>${tag}<span>· ${esc(item.date || fmtPostTime(item.ts))}</span><button class="altMore" aria-label="更多">⋯</button>`;
    row.querySelector('.altMore').onclick = () => openSheet([
      ['编辑', async () => {
        const v = prompt('修改这条私人动态：', item.text);
        if (v === null) return;
        item.text = v.trim(); await saveChar(); renderMoments();
      }],
      ['切换可见范围', async () => {
        item.vis = item.vis === 'only' ? 'close' : item.vis === 'close' ? '' : 'only';
        await saveChar(); renderMoments();
      }],
      ['删除', async () => {
        if (!confirm('删除这条私人动态？')) return;
        CHAR.moments = (CHAR.moments || []).filter(x => x.id !== item.id);
        await saveChar(); renderMoments();
      }, 'danger'],
    ], '私人动态');
    const txt = document.createElement('div'); txt.className = 'altTxt' + (p.tr ? ' has-tr' : '');
    txt.innerHTML = esc(p.tr ? p.text : item.text) + (p.tr ? `<div class="reveal tr"><span>${esc(p.tr)}</span>${canSpeak() ? '<button class="say" aria-label="读出来">🔊</button>' : ''}</div>` : '');
    if (p.tr) txt.onclick = e => {
      if (e.target.closest('.say')) { e.stopPropagation(); speak(p.text); return; }
      txt.classList.toggle('open');
    };
    body.append(row, txt);
    const ph = item.photo && albumFind(item.photo);
    const imgSrc = item.img || ph?.img;
    if (imgSrc) {
      const im = document.createElement('img'); im.className = 'spPhoto'; im.src = imgSrc; im.alt = ph?.name || '配图';
      im.onclick = () => viewImage(imgSrc);
      body.append(im);
      if (item.img && item.pic) {
        const db = document.createElement('div'); db.className = 'picbtns';
        const b1 = document.createElement('button'); b1.textContent = developing.has(item.id) ? '冲洗中…' : '↻ 重洗'; b1.disabled = developing.has(item.id);
        b1.onclick = () => developMoment(item);
        const b2 = document.createElement('button'); b2.textContent = '📥 收进相册';
        b2.onclick = () => saveDevelopedToAlbum(item, item.pic);
        const b3 = document.createElement('button'); b3.textContent = '退回描述';
        b3.onclick = async () => { delete item.img; await saveChar(); renderMoments(); };
        db.append(b1, b2, b3); body.append(db);
      }
    } else if (item.pic) {
      const pc = document.createElement('div'); pc.className = 'note'; pc.style.marginTop = '6px';
      pc.textContent = '🖼 ' + item.pic;
      const db = document.createElement('div'); db.className = 'picbtns';
      const b1 = document.createElement('button'); b1.textContent = developing.has(item.id) ? '🎞️ 冲洗中…' : '🎞️ 冲洗'; b1.disabled = developing.has(item.id);
      b1.onclick = () => developMoment(item);
      db.append(b1); body.append(pc, db);
    }
    if (item.sticker) {
      const st = stkFind(item.sticker, 'ta') || stkFind(item.sticker, 'mine');
      if (st) body.append(stkImgEl(st, 'stkimg'));
      else { const sp = document.createElement('div'); sp.className = 'note'; sp.textContent = `[表情] ${item.sticker}`; body.append(sp); }
    }
    el.append(av, body); box.append(el);
  }
}
async function developMoment(item) {
  if (developing.has(item.id)) return;
  developing.add(item.id); renderMoments();
  try {
    item.img = await callImageApi(item.pic);
    await saveChar(); toast('冲洗好了');
  } catch (e) { toast('冲洗失败：' + e.message, 4500); }
  finally { developing.delete(item.id); renderMoments(); }
}
async function genMoment(mode) {
  if (busy || !CHAR) return;
  if (!mode) {
    openSheet([
      ['✨ 刷近期动态（结合最近聊天和此刻心情）', () => genMoment('recent')],
      ['🕰️ 翻过去的动态（翻出几年前 / 过往日常与回忆）', () => genMoment('past')],
    ], '刷私人动态');
    return;
  }
  busy = true; setBusy(); renderSpace();
  try {
    const p = buildPrompt(), c = charName();
    const rule = sub((CHAR.momRule || '').trim() || DEFAULT_MOM_RULE);
    const extra = mode === 'past'
      ? `\n这次请翻出一条【过去】的旧动态（几个月前或一两年前的日常、队友聚餐、练习室/旅行/工作回忆等，在正文最前面写上当时的日期，例如：[动态 2024-08-15 正文] 或 [动态 2025-03-02 挚友可见 正文]）。`
      : `\n这次请写一条【近期 / 此刻】的新动态。`;
    const ask = `# 刷一条私人动态\n${rule}${extra}` + ((PREFS.album || []).length ? '（想配相册里的图可在行末写 [照片 名字]）' : '');
    p.messages.push({ role: 'user', content: ask });
    let text;
    if (isDemo()) {
      await new Promise(r => setTimeout(r, 600));
      text = mode === 'past'
        ? `[动态 2024-07-21 （试玩）练习完和队友去吃了夜宵 [图片] 深夜烤肉桌和冰美式]`
        : `[动态 仅两人可见 （试玩）今天好安静，某人是不是又在偷偷熬夜]`;
    } else text = await callApi(p.messages, () => {}, false);
    const lines = splitReply(text);
    let { moments } = takePosts(lines);
    if (!moments.length && lines.length) moments = [{ vis: mode === 'past' ? '' : 'only', photo: '', pic: '', sticker: '', date: '', text: lines.join('\n') }];
    if (moments.length) {
      addMoments(moments, Date.now());
      CHAR.momentsSeen = CHAR.moments[CHAR.moments.length - 1].ts;
      await saveChar(); toast(mode === 'past' ? '翻出一条过去的动态' : '刷出一条新动态');
    }
  } catch (e) { toast('刷动态失败：' + e.message, 4000); }
  finally { busy = false; setBusy(); renderSpace(); }
}
const DEFAULT_SCH_RULE = '每天安排 1-3 个工作行程和 0-1 个个人行程（如健身、看电影、打游戏、休息等），标注具体时间段、名称、地点，符合作息与性格。工作行程一般要完成（特殊性格可摆烂或请假），和朋友有约一般会赴约，独处个人行程可选择性完成。';
let calYear = new Date().getFullYear(), calMonth = new Date().getMonth(), calSel = ymdKey(new Date()), calEditing = false;
/* 把一天的日程文本拆成多条，识别 [工作 …] / [个人 …] */
function parseSchItems(raw) {
  return String(raw || '').split(/\n+|[；;]/).map(s => s.trim()).filter(Boolean).map(s => {
    let m = s.match(/^\[?(工作|经纪人|官方|行程|演出|营业)(?:\]|[\s:：]+)([\s\S]+)$/);
    if (m) return { type: 'w', text: m[2].replace(/\]$/, '').trim() };
    m = s.match(/^\[?(个人|私人|自己|休假|生活)(?:\]|[\s:：]+)([\s\S]+)$/);
    if (m) return { type: 'p', text: m[2].replace(/\]$/, '').trim() };
    return { type: '', text: s };
  });
}
function renderSchedule() {
  const box = $('#spSchedule'); box.innerHTML = '';
  const sch = CHAR.schedule || {};
  const todayKey = ymdKey(new Date());

  // 折叠规则区
  const det = document.createElement('details'); det.className = 'schRuleBox';
  det.innerHTML = `<summary>⚙︎ 日程生成规则（只在点「✨ 写日程」时用，不占聊天 token）</summary><textarea rows="5" placeholder="写下这个角色的行程风格、参考项目…"></textarea><p class="note">改完点外面自动保存；清空 = 恢复默认。聊天只自动带昨天/今天/明天。</p>`;
  const ta = det.querySelector('textarea');
  ta.value = (CHAR.schRule || '').trim() || DEFAULT_SCH_RULE;
  ta.onchange = async () => {
    const v = ta.value.trim();
    CHAR.schRule = (!v || v === DEFAULT_SCH_RULE) ? '' : v;
    await saveChar(); toast('日程规则已保存');
  };
  box.append(det);

  // 月历头：‹ 2026年12月 › + 回到今天
  const nav = document.createElement('div'); nav.className = 'calNav';
  nav.innerHTML = `<button class="calBtn" aria-label="上个月">‹</button><b>${calYear}年${calMonth + 1}月</b><button class="calBtn" aria-label="下个月">›</button><button class="calToday">今天</button>`;
  nav.children[0].onclick = () => { if (--calMonth < 0) { calMonth = 11; calYear--; } renderSchedule(); };
  nav.children[2].onclick = () => { if (++calMonth > 11) { calMonth = 0; calYear++; } renderSchedule(); };
  nav.children[3].onclick = () => { const n = new Date(); calYear = n.getFullYear(); calMonth = n.getMonth(); calSel = todayKey; renderSchedule(); };
  box.append(nav);

  // 星期头 + 月历格（蓝点=工作，紫点=个人）
  const grid = document.createElement('div'); grid.className = 'calGrid';
  for (const w of WEEK) { const h = document.createElement('span'); h.className = 'calWk'; h.textContent = w; grid.append(h); }
  const firstDow = new Date(calYear, calMonth, 1).getDay();
  const daysInMon = new Date(calYear, calMonth + 1, 0).getDate();
  for (let i = 0; i < firstDow; i++) grid.append(document.createElement('span'));
  for (let day = 1; day <= daysInMon; day++) {
    const k = `${calYear}-${pad(calMonth + 1)}-${pad(day)}`;
    const items = parseSchItems(sch[k]);
    const btn = document.createElement('button');
    btn.className = 'calDay' + (k === todayKey ? ' today' : '') + (k === calSel ? ' sel' : '');
    btn.textContent = day;
    if (items.length) {
      const ds = document.createElement('span'); ds.className = 'calDots';
      items.slice(0, 5).forEach(x => ds.append(Object.assign(document.createElement('i'), { className: x.type === 'p' ? 'p' : 'w' })));
      btn.append(ds);
    }
    btn.onclick = () => { calSel = k; calEditing = false; renderSchedule(); };
    grid.append(btn);
  }
  box.append(grid);

  // 选中那天的详情卡（一行一条 + 彩色标签；点编辑就地展开多行框 + 重写这天）
  const [sy, sm, sd] = calSel.split('-').map(Number);
  const sDate = new Date(sy, sm - 1, sd);
  const val = (sch[calSel] || '').trim();
  const items = parseSchItems(val);
  const card = document.createElement('div'); card.className = 'calDetail';
  const hdr = document.createElement('div'); hdr.className = 'calDH';
  hdr.innerHTML = `<b>${sm}月${sd}日 星期${WEEK[sDate.getDay()]}${calSel === todayKey ? ' · 今天' : ''}</b><div class="calActs"></div>`;
  const acts = hdr.querySelector('.calActs');
  if (!calEditing) {
    const bRe = document.createElement('button'); bRe.className = 'ok'; bRe.textContent = '✨ 重写这天'; bRe.disabled = busy;
    bRe.onclick = () => genSchedule(new Date(sy, sm - 1, sd), 1);
    const bEd = document.createElement('button'); bEd.className = 'ok'; bEd.textContent = val ? '编辑' : '＋ 添加';
    bEd.onclick = () => { calEditing = true; renderSchedule(); };
    acts.append(bRe, bEd);
  }
  card.append(hdr);
  if (calEditing) {
    const ed = document.createElement('textarea'); ed.className = 'calEditBox'; ed.rows = Math.max(4, items.length + 1);
    ed.placeholder = '一行一条，例如：\n[工作 13:00-15:00 杂志拍摄 圣水洞]\n[个人 22:00-23:00 健身 汉南洞]';
    // 把分号隔开的旧数据自动拆成一行一条，方便手机直接改
    ed.value = items.length ? items.map(it => (it.type === 'w' ? `[工作 ${it.text}]` : it.type === 'p' ? `[个人 ${it.text}]` : it.text)).join('\n') : '';
    const btns = document.createElement('div'); btns.className = 'two';
    btns.innerHTML = '<button type="button">取消</button><button type="button" class="calSaveBtn">保存</button>';
    btns.children[0].onclick = () => { calEditing = false; renderSchedule(); };
    btns.children[1].onclick = async () => {
      const nv = ed.value.split('\n').map(s => s.trim()).filter(Boolean).join('\n');
      CHAR.schedule ||= {};
      if (nv) CHAR.schedule[calSel] = nv; else delete CHAR.schedule[calSel];
      calEditing = false;
      await saveChar(); renderSchedule(); toast('日程已保存');
    };
    card.append(ed, btns);
    setTimeout(() => ed.focus(), 0);
  } else if (!items.length) {
    card.insertAdjacentHTML('beforeend', '<div class="schVal empty">这天还没有写日程（蓝点=工作，紫点=个人）</div>');
  } else {
    for (const it of items) {
      const row = document.createElement('div'); row.className = 'schItem';
      const tag = it.type === 'w' ? '<span class="schTag w">工作</span>' : it.type === 'p' ? '<span class="schTag p">个人</span>' : '';
      row.innerHTML = `${tag}<span>${esc(it.text)}</span>`;
      card.append(row);
    }
  }
  box.append(card);
}
async function genSchedule(startDate, count = 7) {
  if (busy || !CHAR) return;
  const now = new Date();
  if (!startDate) {
    const sch = CHAR.schedule || {};
    const hasCur = Array.from({ length: 7 }, (_, i) => ymdKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() + i))).some(k => (sch[k] || '').trim());
    if (hasCur) {
      const future = Object.keys(sch).filter(k => (sch[k] || '').trim() && k >= ymdKey(now)).sort();
      const lastK = future[future.length - 1];
      const [ly, lm, ld] = lastK.split('-').map(Number);
      const nextStart = new Date(ly, lm - 1, ld + 1);
      openSheet([
        [`接着往后写 7 天（${nextStart.getMonth() + 1}/${nextStart.getDate()} 起，不覆盖已有）`, () => genSchedule(nextStart, 7)],
        [`重写今天起这 7 天（会覆盖这周已有日程）`, () => genSchedule(new Date(now.getFullYear(), now.getMonth(), now.getDate()), 7)],
      ], '这周已经有日程了');
      return;
    }
    startDate = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  }
  busy = true; setBusy(); renderSpace();
  try {
    const c = charName();
    const days = [];
    for (let off = 0; off < count; off++) {
      const d = new Date(startDate.getFullYear(), startDate.getMonth(), startDate.getDate() + off);
      days.push(`${ymdKey(d)}（星期${WEEK[d.getDay()]}）`);
    }
    const rule = sub((CHAR.schRule || '').trim() || DEFAULT_SCH_RULE);
    const messages = [
      { role: 'system', content: `你是「${c}」。根据你的人设、职业和作息习惯，写出以下 ${count} 天的日程安排。\n日程规则：${rule}\n严格按以下格式输出 ${count} 行（每天一行，当天多个行程用「；」隔开，每条用 [工作 时间段 名称 地点] 或 [个人 时间段 名称 地点] 标明分类），不要多余说明：\nYYYY-MM-DD | [工作 13:00-15:00 名称 地点]；[个人 21:00-22:30 名称 地点]` },
      { role: 'user', content: `【${c}的设定】\n${sub(CHAR.persona || '普通人')}\n\n【需要安排的日期】\n${days.join('\n')}` },
    ];
    let text;
    if (isDemo()) {
      await new Promise(r => setTimeout(r, 600));
      const samples = [
        '[工作 13:00-15:30 杂志拍摄 圣水洞摄影棚]；[工作 17:00-20:30 舞蹈练习 NOCTURNE练习室]；[个人 22:30-23:30 健身 汉南洞公寓健身房]',
        '[工作 10:00-14:00 画报拍摄 江南区]；[个人 19:00-21:00 看电影 宿舍]',
        '[个人 14:00-16:00 咖啡馆发呆 延南洞]；[个人 21:00-23:00 打游戏 宿舍]',
        '[工作 15:00-17:00 电台访问 SBS]；[工作 20:00-21:30 线上直播 公司]',
        '[工作 11:00-13:00 声乐训练 公司]；[个人 18:00-19:30 健身 健身房]',
        '[工作 08:00-18:00 打歌节目事前录制与生放送 电视台]',
        '[工作 14:00-17:00 粉丝签售会 龙山区]；[个人 21:00-22:00 散步 汉江边]',
      ];
      text = days.map((ds, i) => `${ds.slice(0, 10)} | ${samples[i]}`).join('\n');
    } else text = await callApi(messages, () => {}, false);
    CHAR.schedule ||= {};
    let n = 0;
    for (const raw of text.replace(/<think>[\s\S]*?<\/think>/g, '').split('\n')) {
      const m = raw.trim().match(/^(\d{4}-\d{2}-\d{2})\s*[|｜:：]\s*(.+)$/);
      if (m) { CHAR.schedule[m[1]] = m[2].trim(); n++; }
    }
    if (!n) toast('没读懂返回格式，再试一次');
    else { await saveChar(); toast(`已生成 ${n} 天日程`); }
  } catch (e) { toast('生成日程失败：' + e.message, 4000); }
  finally { busy = false; setBusy(); renderSpace(); }
}
function renderSpaceMedia() {
  const box = $('#spMedia'); box.innerHTML = '';
  const alN = (PREFS.album || []).length, stN = STK().ta.length;
  const c1 = document.createElement('button'); c1.className = 'spCard';
  c1.innerHTML = `<div><b>📷 ${esc(shownName())} 的相册</b><small>已存 ${alN} 张照片（上传的与冲洗收进来的）</small></div><span>›</span>`;
  c1.onclick = () => { renderAlbum(); $('#pAlbum').hidden = false; };
  const c2 = document.createElement('button'); c2.className = 'spCard';
  c2.innerHTML = `<div><b>😀 ${esc(shownName())} 的表情包</b><small>${stN} 个（含收藏的 ♡ 与 TA 自己的）</small></div><span>›</span>`;
  c2.onclick = () => { stkLib = 'ta'; renderStk(); $('#pStk').hidden = false; };
  box.append(c1, c2);
}

/* ---------- 提示词 ---------- */
function sub(s) {
  return (s || '')
    .replace(/(?<![A-Za-z])(?:\{\{char\}\}|<BOT>|char)(?![A-Za-z])/gi, charName())
    .replace(/(?<![A-Za-z])(?:\{\{user\}\}|<USER>|user)(?![A-Za-z])/gi, userName());
}
function worldHits() {
  const scan = MSGS.slice(-4).map(m => m.text).join('\n');
  const low = scan.toLowerCase();
  return (CHAR?.book || []).filter(e => e.enabled && (e.constant ||
    e.keys.some(k => e.cs ? scan.includes(k) : low.includes(k.toLowerCase()))));
}
function timeBlock(now) {
  const c = charName(), u = userName();
  const uc = userClock(now);
  const lines = [`${u}那边现在是：${uc.text}（${partOfDay(uc.hour)}${uc.note}）`];
  const cc = charClock(now);
  if (cc) lines.push(`${c}那边现在是：${cc.text}（${partOfDay(cc.hour)}，${cc.note}）`);
  // 「上一条」= 上一批（中间没隔着 TA 的回复的连发算一批）
  const idx = MSGS.map((m, i) => m.role === 'user' && (i === 0 || MSGS[i - 1].role !== 'user') ? i : -1).filter(i => i >= 0);
  const last = MSGS[idx[idx.length - 1]], prev = MSGS[idx[idx.length - 2]];
  if (S.gap === false) return lines.join('\n');   // 「告诉 TA 隔了多久」关着
  if (!last) lines.push(`${u}还没有发过消息。`);
  else if (!prev) lines.push(`这是${u}第一次发消息来。`);
  else lines.push(`距离${u}的上一条消息过了 ${ago(last.ts - prev.ts)}。`);
  if (last && now - last.ts > 6e4) lines.push(`${u}最新这条是 ${ago(now - last.ts)} 前发的。`);
  return lines.join('\n');
}
function defaultTip(c) {
  if (!c.lang) return '';
  return c.translate ? `（提醒：照 # 语言 那节来；${c.lang}的行末尾附〔译：…〕，中文的行不用）` : '（提醒：照 # 语言 那节来）';
}
/* ---------- forum（小号） ----------
   每次回复时带一段「小号提醒」（角色页可改，清空 = 不发）；TA 写的 [小号 马甲名@ID 帖子内容]（或 [小号 帖子内容]）不进气泡，变成时间线上的一条。
   最近几条小号帖原样放进提示词，让 TA 记得自己发过什么。 */
const ALT_TIP = '聊到这里，{{char}}想不想在自己的私人小号（forum，马甲账号，没人知道是谁）上发点什么？想发就在回复里单独写一行：[小号 马甲名@ID 帖子内容]（马甲名和@ID由{{char}}按人设自己起，起好后沿用同一个，也可以省略直接写 [小号 帖子内容]）；不想就别写。小号不点名道姓，语气和内容看人设和此刻的心情，别每次都发。';
const ALT_SHOW = 6;   // 最近几条小号帖放进提示词
const ALT_RE = /^\[小号(?:\]\s*|[\s:：]+)([\s\S]*?)\s*$/;
const altTip = () => sub(CHAR?.altTip ?? ALT_TIP).trim();
/* 解析 [小号 马甲名@ID 正文] 或 [小号 正文] */
function parseAltPost(raw) {
  let t = raw.replace(/\](\s*[〔【（(](?:中文翻译|翻译|中訳|译|訳|中文)[:：])/, '$1').replace(/\]\s*$/, '').trim();
  if (!t) return null;
  let name = '', handle = '';
  const m = t.match(/^([^\s@]{1,24})(@[A-Za-z0-9_.-]{1,24})(?:[\s:：]+)([\s\S]+)$/);
  if (m) { name = m[1].trim(); handle = m[2].trim(); t = m[3].trim(); }
  else {
    const m2 = t.match(/^(@[A-Za-z0-9_.-]{1,24})(?:[\s:：]+)([\s\S]+)$/);
    if (m2) { handle = m2[1].trim(); t = m2[2].trim(); }
  }
  return t ? { name, handle, text: t } : null;
}
/* 解析 [朋友圈/动态 仅两人可见 正文] / [朋友圈/动态 挚友可见 正文] / [朋友圈/动态 正文] */
const MOM_RE = /^\[(?:朋友圈|动态|私人动态)(?:\]\s*|[\s:：]+)([\s\S]*?)\s*$/;
const DEFAULT_MOM_RULE = '现在请{{char}}在自己的私人动态（类似微信朋友圈 / Ins 挚友，区别于公开的 forum，这是私人空间，{{user}}能看到）翻出一条过去或近期的动态。可以按此刻心情、和{{user}}最近的聊天，或写一条日常/碎碎念/暗戳戳撒娇或抱怨。只输出一行：[动态 仅两人可见 正文] 或 [动态 挚友可见 正文] 或 [动态 正文]（想配图可在行末写 [图片] 画面描述 或 [照片 相册名]，也可写 [表情 名字]）';
function parseMomentLine(raw) {
  let t = raw.replace(/\](\s*[〔【（(](?:中文翻译|翻译|中訳|译|訳|中文)[:：])/, '$1').replace(/\]\s*$/, '').trim();
  if (!t) return null;
  let vis = '', photo = '', pic = '', sticker = '', date = '';
  const md = t.match(/^(\d{4}[-/.年]\d{1,2}[-/.月]\d{1,2}日?(?:\s+\d{1,2}:\d{2})?)(?:[\s:：]+)([\s\S]+)$/);
  if (md) { date = md[1].trim(); t = md[2].trim(); }
  const mv = t.match(/^(?:🔒\s*)?(仅两人可见|仅你可见|挚友可见|挚友|密友|公开)(?:[\s:：]+)([\s\S]+)$/);
  if (mv) { vis = /仅/.test(mv[1]) ? 'only' : /挚|密/.test(mv[1]) ? 'close' : ''; t = mv[2].trim(); }
  const mp = t.match(/\[照片\s*([^\]]+)\]/);
  if (mp) { photo = mp[1].trim(); t = t.replace(mp[0], '').trim(); }
  const ms = t.match(/\[表情\s*([^\]]+)\]/);
  if (ms) { sticker = ms[1].trim(); t = t.replace(ms[0], '').trim(); }
  const mi = t.match(/\[图片\]\s*([^\n]+)$/);
  if (mi) { pic = mi[1].trim(); t = t.replace(mi[0], '').trim(); }
  return (t || photo || pic || sticker) ? { vis, photo, pic, sticker, date, text: t } : null;
}
/* 从 TA 的回复里拿出 [小号 …] 和 [朋友圈 …] 那几行：posts/moments 分别存，rest 照常当气泡 */
function takePosts(lines) {
  const posts = [], moments = [], rest = [];
  for (const l of lines) {
    const m = /^\[小号/.test(l) && l.match(ALT_RE);
    if (m) { const p = parseAltPost(m[1]); if (p) posts.push(p); continue; }
    const mm = /^\[(?:朋友圈|动态|私人动态)/.test(l) && l.match(MOM_RE);
    if (mm) { const p = parseMomentLine(mm[1]); if (p) moments.push(p); continue; }
    rest.push(l);
  }
  return { posts, moments, rest };
}
function addMoments(items, ts) {
  if (!items.length || !CHAR) return;
  CHAR.moments ||= [];
  items.forEach((it, i) => CHAR.moments.push({
    id: uid(), text: it.text || '', vis: it.vis || '', photo: it.photo || '', pic: it.pic || '', sticker: it.sticker || '',
    date: it.date || '', ts: ts + i,
  }));
  altDot();
}
function addPosts(items, ts) {
  if (!items.length || !CHAR) return;
  CHAR.posts ||= [];
  items.forEach((it, i) => {
    const p = typeof it === 'string' ? { text: it } : it;
    if (p.name) CHAR.altName = p.name;
    if (p.handle) CHAR.altHandle = p.handle;
    CHAR.posts.push({ id: uid(), text: p.text, name: p.name || CHAR.altName || '', handle: p.handle || CHAR.altHandle || '', ts: ts + i });
  });
  altDot();
}
function altUnread() {
  const ps = CHAR?.posts || [];
  return ps.length && ps[ps.length - 1].ts > (CHAR?.altSeen || 0);
}
function momentUnread() {
  const ms = CHAR?.moments || [];
  return ms.length && ms[ms.length - 1].ts > (CHAR?.momentsSeen || 0);
}
function altDot() {
  const a = !!altUnread(), s = !!momentUnread();
  $('#bMenu')?.classList.toggle('has-dot', a || s);
  if ($('#mAltDot')) $('#mAltDot').hidden = !a;
  if ($('#mSpaceDot')) $('#mSpaceDot').hidden = !s;
}
function altAvEl() {
  if (CHAR?.altAva) { const i = document.createElement('img'); i.src = CHAR.altAva; i.alt = ''; return i; }
  const s = document.createElement('span'); s.textContent = '🕶️'; return s;
}
function fmtPostTime(ts) {
  const d = new Date(ts), l = dayLabel(d);
  return l === '今天' ? hm(d) : l === '昨天' ? '昨天 ' + hm(d) : `${d.getMonth() + 1}月${d.getDate()}日 ${hm(d)}`;
}
function renderAlt() {
  if (!CHAR) { $('#altList').innerHTML = '<p class="note">还没有角色。</p>'; return; }
  const ps = CHAR.posts || [];
  if (ps.length && (CHAR.altSeen || 0) < ps[ps.length - 1].ts) {
    CHAR.altSeen = ps[ps.length - 1].ts;
    saveChar();
  }
  altDot();
  const nm = CHAR.altName || '（还没起马甲名）';
  const hd = CHAR.altHandle || '';
  $('#altTitle').textContent = '🕶️ forum';
  $('#altAvBtn').replaceChildren(altAvEl());
  $('#altName').textContent = nm;
  $('#altHandle').textContent = (hd ? hd + ' · ' : '') + `${ps.length} 条帖子`;
  $('#altBio').textContent = CHAR.altBio || '';
  const box = $('#altList'); box.innerHTML = '';
  if (!ps.length) {
    box.innerHTML = '<p class="note" style="text-align:center;margin:28px 0">还没有帖子。<br>聊着聊着 TA 想发就会自己起个马甲发在这里。</p>';
    return;
  }
  for (const post of [...ps].reverse()) {
    const p = parseLine(post.text);
    const pnm = post.name || CHAR.altName || '匿名';
    const phd = post.handle || CHAR.altHandle || '';
    const el = document.createElement('article'); el.className = 'altPost';
    const av = document.createElement('div'); av.className = 'altAv'; av.append(altAvEl());
    const body = document.createElement('div'); body.className = 'altBody';
    const row = document.createElement('div'); row.className = 'altRow';
    row.innerHTML = `<b>${esc(pnm)}</b><span>${phd ? esc(phd) + ' · ' : ''}${esc(fmtPostTime(post.ts))}</span><button class="altMore" aria-label="更多">⋯</button>`;
    row.querySelector('.altMore').onclick = () => openSheet([
      ['编辑', async () => {
        const v = prompt('修改这条小号帖：', post.text);
        if (v === null) return;
        const t = v.trim(); if (!t) { toast('不能改成空的'); return; }
        post.text = t; await saveChar(); renderAlt();
      }],
      ['复制', () => navigator.clipboard?.writeText(p.tr ? p.text : post.text).then(() => toast('已复制'), () => toast('复制不了'))],
      ['删除', async () => {
        if (!confirm('删除这条小号帖？')) return;
        CHAR.posts = (CHAR.posts || []).filter(x => x.id !== post.id);
        await saveChar(); renderAlt();
      }, 'danger'],
    ], '小号帖');
    const txt = document.createElement('div'); txt.className = 'altTxt' + (p.tr ? ' has-tr' : '');
    txt.innerHTML = esc(p.tr ? p.text : post.text) + (p.tr ? `<div class="reveal tr"><span>${esc(p.tr)}</span>${canSpeak() ? '<button class="say" aria-label="读出来">🔊</button>' : ''}</div>` : '');
    if (p.tr) txt.onclick = e => {
      if (e.target.closest('.say')) { e.stopPropagation(); speak(p.text); return; }
      txt.classList.toggle('open');
    };
    body.append(row, txt); el.append(av, body); box.append(el);
  }
}
async function editAltProfile() {
  if (!CHAR) return;
  const nm = prompt('小号昵称（空着 = 匿名小号）', CHAR.altName || '');
  if (nm === null) return;
  let hd = prompt('小号 @ID（如 @night_fox，可空）', CHAR.altHandle || '');
  if (hd === null) return;
  hd = hd.trim(); if (hd && !hd.startsWith('@')) hd = '@' + hd;
  const bio = prompt('小号简介（可空）', CHAR.altBio || '');
  if (bio === null) return;
  CHAR.altName = nm.trim(); CHAR.altHandle = hd; CHAR.altBio = bio.trim();
  await saveChar(); renderAlt(); toast('小号资料已更新');
}
function buildPrompt() {
  const now = new Date();
  const c = charName(), u = userName();
  const hits = worldHits();
  const sys = [];
  sys.push(`你是「${c}」，正在用手机聊天软件和${u}聊天。`);
  const charSec = [];
  if (CHAR?.persona) charSec.push(sub(CHAR.persona));
  if (CHAR?.example) charSec.push('## 对话示例\n' + sub(CHAR.example));
  if (charSec.length) sys.push(`# 关于${c}\n` + charSec.join('\n\n'));
  const about = sub(PREFS.about?.persona || '').trim();
  const callPref = (CHAR?.user || '').trim();
  const aboutFull = [about, callPref && callPref !== u ? `${u}偏好被${c}称呼为「${callPref}」` : ''].filter(Boolean).join('\n');
  if (aboutFull) sys.push(`# 关于${u}\n` + aboutFull);
  const mem = memLines();
  if (mem.length) sys.push(`# ${c}的记忆\n（「我」= ${c}，「你」= ${u}）\n` + mem.map(sub).join('\n'));
  if (hits.length) sys.push('# 相关设定\n' + hits.map(e => sub(e.content)).join('\n\n'));
  sys.push('# 时间\n' + timeBlock(now));
  const rem = scheduleReminder(now);
  if (rem) sys.push('# ⏰ 行程提醒\n' + rem);
  sys.push('# 回复方式\n' + sub((S.replyRule || '').trim() || DEFAULT_REPLY_RULE));

  const stk = STK();
  if (stk.ta.length) sys.push(`# ${c}的表情包\n想发表情时单独一行写：[表情 名字]（只能用这些名字；看心情，别每次都发）\n` + stk.ta.map(x => x.name).join('、'));
  const fresh = [];
  for (let i = MSGS.length - 1; i >= 0 && MSGS[i].role === 'user'; i--) {
    const q = parseLine(MSGS[i].text);
    const it = q.kind === 'sticker' && stk.mine.find(x => x.name === q.text);
    if (it && !stk.ta.some(x => x.url === it.url) && !fresh.includes(q.text)) fresh.push(q.text);
  }
  if (fresh.length) sys.push(`# 表情收藏\n${u}刚发的表情「${fresh.join('」「')}」你还没收藏。喜欢的话可以单独写一行 [收藏表情 原名 = 你给它起的名] 收进自己的表情包（不想改名就只写 [收藏表情 原名]；看人设，别每次都收）。以后用你起的名字发。`);
  const album = PREFS.album || [];
  if (album.length) sys.push(`# ${c}的相册\n发自己的照片时用：[照片 名字] 想说的话。只能用下面这些名字；相册里没有的东西，照旧用 [图片] 描述。\n` +
    album.map(a => '- ' + a.name + (a.desc ? '：' + sub(a.desc) : '')).join('\n'));
  const moms = (CHAR?.moments || []).slice(-3);
  if (moms.length) {
    const fmtYmd = ts => { const d = new Date(ts); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hm(d)}`; };
    sys.push(`# ${c}最近的私人动态\n` + moms.map(m => `[${fmtYmd(m.ts)}]${m.vis === 'only' ? '（仅两人可见）' : m.vis === 'close' ? '（挚友可见）' : ''} ${m.text}`).join('\n'));
  }
  const lang = (CHAR?.lang || '').trim();
  const posts = (CHAR?.posts || []).slice(-ALT_SHOW);
  const atip = altTip();
  if (atip || posts.length) {
    const sec = [];
    if (atip) sec.push(atip);
    if (CHAR?.altName || CHAR?.altHandle) sec.push(`当前马甲：${CHAR.altName || ''}${CHAR.altHandle || ''}`);
    if (posts.length) {
      const fmtYmd = ts => { const d = new Date(ts); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hm(d)}`; };
      sec.push('最近发的帖：\n' + posts.map(p => `[${fmtYmd(p.ts)}] ${p.text}`).join('\n'));
    }
    sys.push('# 小号\n' + sec.join('\n\n'));
  }
  if (lang) sys.push(`# 语言\n${c}用${lang}回复。就算${u}用中文或别的语言发消息，也照样用${lang}回；只有符合${c}的人设时，才偶尔夹一点中文。` +
    (CHAR.translate ? `\n每一行${lang}的末尾，在同一行里用〔译：中文翻译〕附上中文翻译，不要另起一行写翻译（小号帖和私人动态的外语行也照旧附翻译）。格式：\n（${lang}原文）〔译：（中文翻译）〕\n[语音 5"] （${lang}原文）〔译：（中文翻译）〕\n本来就是中文的行不用加。` : ''));
  const hist = MSGS.slice(histStart());
  const stkData = m => {   // 我发的表情：本机存的图才能给模型看，外链只给名字
    if (m.role !== 'user' || m.img) return null;
    const q = parseLine(m.text); if (q.kind !== 'sticker') return null;
    const it = STK().mine.find(x => x.name === q.text);
    return it && String(it.url).startsWith('data:image') ? it.url : null;
  };
  const imgOf = m => m.img || stkData(m);
  const imgIds = new Set(hist.filter(imgOf).slice(-MAX_IMG_IN_PROMPT).map(m => m.id));
  const messages = [{ role: 'system', content: sys.join('\n\n') }];
  for (const m of hist) {
    const role = m.role === 'user' ? 'user' : 'assistant';
    const parts = [];
    if (S.vision && role === 'user' && imgIds.has(m.id)) parts.push({ type: 'image_url', image_url: { url: imgOf(m) } });
    const txt = m.img && !(S.vision && imgIds.has(m.id) && role === 'user') ? ('[图片]' + (m.text ? ' ' + m.text : '')) : m.text;
    if (txt) parts.push({ type: 'text', text: txt });
    let prev = messages[messages.length - 1];
    if (prev.role !== role) { prev = { role, parts: [] }; messages.push(prev); }
    prev.parts.push(...parts);
  }
  for (const m of messages) {
    if (!m.parts) continue;
    const hasImg = m.parts.some(p => p.type === 'image_url');
    m.content = hasImg ? mergeText(m.parts) : m.parts.map(p => p.text).join('\n');
    delete m.parts;
  }
  const tip = sub(CHAR?.tip ?? defaultTip(CHAR || {})).trim();   // 每轮小提醒：角色页可改，清空 = 不加
  if (tip) {
    const lu = [...messages].reverse().find(m => m.role === 'user');
    if (lu) { if (typeof lu.content === 'string') lu.content = tip + '\n' + lu.content; else lu.content.unshift({ type: 'text', text: tip }); }
  }
  return { messages, hits: hits.length, hitNames: hits.map(e => e.name || e.keys[0] || '（无名）'), about: about.length, mem: mem.length, at: now };
}
/* 有图时 content 是数组；相邻的文字合成一段 */
function mergeText(parts) {
  const out = [];
  for (const p of parts) {
    const last = out[out.length - 1];
    if (p.type === 'text' && last?.type === 'text') last.text += '\n' + p.text;
    else out.push({ ...p });
  }
  return out;
}

/* ---------- 调 AI ---------- */
async function callApi(messages, onText, streamOverride) {
  let url = (S.base || '').trim().replace(/\/+$/, '');
  if (!url) throw new Error('还没填 API 地址');
  if (!/\/chat\/completions$/.test(url)) url += '/chat/completions';
  const stream = streamOverride ?? (S.stream !== false);
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + S.key },
    body: JSON.stringify({ model: S.model, messages, temperature: +S.temp, stream }),
  });
  if (!r.ok) throw new Error(r.status + ' ' + (await r.text()).slice(0, 200));
  const ct = r.headers.get('content-type') || '';
  if (!stream || !r.body || ct.includes('application/json')) {
    const j = await r.json();
    const t = j.choices?.[0]?.message?.content || '';
    onText(t); return t;
  }
  const rd = r.body.getReader(), dec = new TextDecoder();
  let buf = '', out = '';
  for (;;) {
    const { done, value } = await rd.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line.startsWith('data:')) continue;
      const d = line.slice(5).trim();
      if (d === '[DONE]') continue;
      try {
        const t = JSON.parse(d).choices?.[0]?.delta?.content;
        if (t) { out += t; onText(out); }
      } catch { /* 半行，忽略 */ }
    }
  }
  return out;
}
/* 试玩：不联网，回声 + 时间，用几种格式，假装逐字打出来 */
async function demoReply(p, onText) {
  const mine = [];
  for (let i = MSGS.length - 1; i >= 0 && MSGS[i].role === 'user'; i--) mine.unshift(MSGS[i]);
  const imgs = mine.filter(m => m.img).length;
  const last = mine.filter(m => m.text).pop();
  const pay = mine.map(m => parseLine(m.text)).find(x => x.kind === 'transfer');
  const now = p.at;
  const lines = [`（试玩）收到你 ${mine.length} 条${last ? '：「' + last.text.slice(0, 30) + '」' : ''}`];
  if (imgs) lines.push(`看到 ${imgs} 张图了（试玩不会真的看${S.vision ? '' : '；「模型能看图」也没开'}）`);
  if (pay) lines.push(`[收款 ${pay.amount}]`);
  const st = mine.map(m => parseLine(m.text)).find(x => { const it = x.kind === 'sticker' && STK().mine.find(a => a.name === x.text); return it && !STK().ta.some(t => t.url === it.url); });
  if (st) lines.push(`[收藏表情 ${st.text} = ${st.text}（试玩）]`);
  if (CHAR?.lang) {
    const v = [['こんばんは、試遊モードだよ〔译：晚上好，是试玩模式哦〕'], ['今日もお疲れさま（今天也辛苦了）'], ['ちゃんと寝てね / 要好好睡觉哦'],
      ['会いたいな', '好想见你'], ['[语音 3"] すぐ行く〔訳：马上就去〕'], ['これは翻訳なしの行だよ'], ['[引用 [语音 5"] 前の話] それ覚えてる〔译：那个我记得〕']];
    const k = MSGS.length % v.length;
    lines.push(...v[k], ...v[(k + 1) % v.length]);
  }
  if (last && /图片|照片|自拍|午餐|看看|画图|冲洗/.test(last.text)) lines.push('[图片] 傍晚咖啡馆窗边的冰美式和半张侧脸');
  lines.push(`[语音 4"] 现在是${partOfDay(now.getHours())} ${hm(now)}，世界书命中 ${p.hits} 条`);
  if (altTip() && MSGS.length % 2 === 0) lines.push(`[小号 凌晨不睡觉@night_000 （试玩）有些人回消息的速度真是让人火大]`);
  const full = lines.join('\n');
  await new Promise(r => setTimeout(r, 500));
  for (let i = 1; i <= full.length; i += 3) {
    onText(full.slice(0, i));
    await new Promise(r => setTimeout(r, 20));
  }
  onText(full);
  return full;
}
function splitReply(text) {
  const nm = charName().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pre = new RegExp(`^(?:${nm}|${esc('TA')})\\s*[:：]\\s*`);
  const out = [];
  for (const l of text.replace(/<think>[\s\S]*?<\/think>/g, '').split('\n').map(s => s.trim().replace(pre, '')).filter(Boolean)) {
    const prev = out[out.length - 1];
    const loneQuote = prev !== undefined && /^\[引用/.test(prev) && (p => p.quote && !p.text.trim() && !p.tr)(parseLine(prev));
    if (loneQuote) out[out.length - 1] = prev + ' ' + l;   // [引用 原话] 单独一行 → 接上下一行的回复
    else if (prev !== undefined && TR_HEAD.test(l)) out[out.length - 1] += l;
    else if (prev !== undefined && wantsTr() && isZh(l) && !/^\[/.test(l) && isForeignLine(prev) && !parseLine(prev).tr) out[out.length - 1] += '〔译：' + l + '〕';
    else out.push(l);
  }
  return out;
}

async function generate() {
  if (busy || !CHAR) return;
  busy = true; setBusy(); header();
  const p = buildPrompt(); lastPrompt = p;
  const draft = showDraft();
  let text = '';
  try {
    text = await (isDemo() ? demoReply(p, draft.update) : callApi(p.messages, draft.update));
  } catch (e) {
    draft.remove(); busy = false; setBusy(); header();
    toast('出错了：' + e.message, 4000);
    return;
  }
  draft.remove();
  const { posts, moments, rest: parts } = takePosts(splitReply(text));
  const up = estTok(JSON.stringify(p.messages.map(m => typeof m.content === 'string' ? m.content : m.content.map(x => x.text || '[img]'))));
  const t0 = Date.now();
  if (posts.length) addPosts(posts, t0);
  if (moments.length) addMoments(moments, t0);
  if (posts.length || moments.length) await saveChar();
  parts.forEach((t, i) => MSGS.push({ id: uid(), role: 'ai', text: t, ts: t0 + i }));
  await applyCollect(MSGS.slice(-parts.length));
  if (parts.length) MSGS[MSGS.length - 1].meta = { up, down: estTok(text) };
  await saveMsgs();
  busy = false; setBusy(); render();
}

/* 回车：排进待发；↑：待发 + 输入框一起发出去 */
function stage() {
  const el = $('#input'), t = el.value.trim();
  if (!t) return false;
  const q = quote && quote.replace(/[[\]]/g, '').replace(/\s+/g, ' ').slice(0, 40);
  pending.push({ text: q ? `[引用 ${q}] ${t}` : t });
  el.value = ''; setQuote(null); autoGrow(); renderPending();
  return true;
}
async function fire(extra = []) {
  if (busy) return;
  if (!CHAR) { toast('先建一个角色'); return; }
  togglePanel(false);
  stage();
  const items = [...pending, ...extra.map(text => ({ text }))];
  if (!items.length) return;
  pending = [];
  ALT = null; saveAlt();   // 发了新消息：当前那版就定下来
  const t0 = Date.now();
  items.forEach((it, i) => MSGS.push({ id: uid(), role: 'user', text: it.text || '', img: it.img, ts: t0 + i }));
  await saveMsgs(); render();
  generate();
}
const lastUserId = () => { for (let i = MSGS.length - 1; i >= 0; i--) if (MSGS[i].role === 'user') return MSGS[i].id; return null; };
const tailAi = () => { const out = []; for (let i = MSGS.length - 1; i >= 0 && MSGS[i].role === 'ai'; i--) out.unshift(MSGS[i]); return out; };
const saveAlt = () => kvSet('alt', ALT);
const dropTail = () => { while (MSGS.length && MSGS[MSGS.length - 1].role === 'ai') MSGS.pop(); };
async function regen(skipAsk) {
  if (busy || !CHAR) return;
  const anchor = lastUserId();
  if (!anchor) { toast('还没有可以重说的回复'); return; }
  if (skipAsk !== true && !confirm('重说最后一次回复？\n旧的会留着，可以用 ‹ › 切回来。')) return;
  const tail = tailAi();
  if (!ALT || ALT.anchor !== anchor) ALT = { anchor, versions: tail.length ? [tail] : [], cur: 0 };
  else if (tail.length) ALT.versions[ALT.cur] = tail;
  dropTail(); await saveMsgs(); render();
  await generate();
  const now = tailAi();
  if (now.length) { ALT.versions.push(now); ALT.cur = ALT.versions.length - 1; }
  else if (ALT.versions[ALT.cur]) { MSGS.push(...ALT.versions[ALT.cur]); await saveMsgs(); }   // 失败了：旧的放回来
  await saveAlt(); render();
}
async function switchAlt(d) {
  if (busy || !ALT || ALT.versions.length < 2) return;
  const tail = tailAi(); if (tail.length) ALT.versions[ALT.cur] = tail;
  ALT.cur = (ALT.cur + d + ALT.versions.length) % ALT.versions.length;
  dropTail(); MSGS.push(...ALT.versions[ALT.cur]);
  await saveMsgs(); await saveAlt(); render();
}

/* ---------- 画面 ---------- */
function setBusy() { $('#bSend').disabled = busy; $('#bRegen').disabled = busy; }
function applyTheme() {
  if (S.theme) document.documentElement.dataset.theme = S.theme; else delete document.documentElement.dataset.theme;
  const dark = S.theme ? S.theme === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
  $('#mTheme').textContent = dark ? '浅色手机' : '深色手机';
}
function offsetOf(tz, now) {   // 这个时区比 UTC 快多少分钟
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' })
    .formatToParts(now).map(x => [x.type, x.value]));
  return Math.round((Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute) - now.getTime()) / 9e5) * 15;
}
function tzDiff(now) {   // TA 比你快多少分钟
  const dev = -now.getTimezoneOffset();
  const ut = (PREFS.about?.tz || '').trim();
  const uo = ut && tzOk(ut) ? offsetOf(ut, now) : dev;
  const z = (CHAR?.tz || '').trim();
  if (!z) return 0;
  const co = /^[+-]?\d+(\.\d+)?$/.test(z) ? dev + parseFloat(z) * 60 : tzOk(z) ? offsetOf(z, now) : uo;
  return co - uo;
}
const fmtHours = m => +(m / 60).toFixed(1) + ' 小时';
function header() {
  const nm = CHAR ? shownName() : '传音';
  $('#hName').textContent = nm; $('#miniName').textContent = nm;
  $('#avMe').replaceChildren(avatarEl(true));
  $('#avThem').replaceChildren(avatarEl(false));
  $('#miniAv').replaceChildren(avatarEl(false));
  $('#hSig').textContent = CHAR?.sig || ''; $('#hSig').hidden = !CHAR?.sig;
  const tags = (CHAR?.tags || '').split(/[,，、]/).map(x => x.trim()).filter(Boolean).slice(0, 3);
  $('#hTags').innerHTML = tags.map(x => `<span>${esc(x)}</span>`).join(''); $('#hTags').hidden = !tags.length;
  document.querySelectorAll('.demoTag').forEach(e => e.hidden = !isDemo());
  let s = '';
  if (busy) s = awayMode ? 'TA 在你不在时发来了消息…' : '正在输入…';
  else if (CHAR) {
    const now = new Date(), cc = charClock(now), d = tzDiff(now);
    const bits = ['TA 当地 ' + (cc ? cc.hm : userClock(now).hm), d === 0 ? '没有时差' : `时差 ${d > 0 ? '快' : '慢'} ${fmtHours(Math.abs(d))}`];
    if (CHAR.place) bits.push('📍 ' + CHAR.place);
    s = bits.join(' · ');
  }
  $('#hSub').textContent = s;
  $('#miniSub').textContent = busy ? '正在输入…' : '';
  const ci = $('#coverImg');
  if (PREFS.cover) { ci.src = PREFS.cover; ci.hidden = false; applyPos(ci, PREFS.coverPos); } else { ci.removeAttribute('src'); ci.hidden = true; }
  $('#scroller').style.backgroundImage = PREFS.bg ? `url(${PREFS.bg})` : '';
  const n = CHAR ? oldUnsummarized().length : 0;
  $('#memTip').hidden = n <= MEM_TIP_AT;
  $('#memTip').textContent = `有 ${n} 条旧聊天还没整理进记忆 ›`;
  altDot();
}
function scrollEnd() { const sc = $('#scroller'); sc.scrollTop = sc.scrollHeight; }
function onScroll() {}   // 顶部现在固定，不再收起成细栏
function avatarEl(me) {
  const src = me ? PREFS.meAva : CHAR?.avatar;
  if (src) { const i = document.createElement('img'); i.className = 'av'; i.src = src; return i; }
  const s = document.createElement('span'); s.className = 'av0'; s.textContent = me ? '我' : shownName().slice(0, 1); return s;
}
function msgRow(m, p, runEnd, opts = {}) {
  const me = m.role === 'user';
  if (p.kind === 'collect') {
    const d = document.createElement('div'); d.className = 'sys';
    d.textContent = `${shownName()} 收藏了这个表情，叫它「${p.alias || p.text}」`;
    return d;
  }
  if (p.kind === 'scene') {
    const d = document.createElement('div'); d.className = 'sys';
    d.textContent = p.text;
    return d;
  }
  if (p.kind === 'recall') {
    const d = document.createElement('div'); d.className = 'sys';
    d.textContent = me ? '你撤回了一条消息' : `${shownName()} 撤回了一条消息`;
    return d;
  }
  const row = document.createElement('div');
  row.className = 'msg' + (me ? ' me' : '') + (runEnd ? ' run-end' : '') + (opts.pending ? ' pending' : '');
  if (m.id) row.dataset.id = m.id;
  if (runEnd) row.append(avatarEl(me)); else { const g = document.createElement('span'); g.className = 'av-gap'; row.append(g); }
  const col = document.createElement('div'); col.className = 'col';
  const b = document.createElement('div'); b.className = 'bubble';
  const src = m.img || (p.kind === 'photo' ? albumFind(p.name)?.img : null);
  if (src) {
    b.classList.add('has-photo');
    const im = document.createElement('img'); im.className = 'photo'; im.src = src; im.alt = p.name || '图片';
    im.onclick = e => { e.stopPropagation(); viewImage(src); };
    b.append(im);
    const capText = m.developed ? '' : (m.img ? m.text : p.text);
    if (capText) { const cap = document.createElement('div'); cap.className = 'cap'; cap.textContent = capText; b.append(cap); }
  } else {
    if (['transfer', 'recv', 'return'].includes(p.kind)) b.classList.add('card');
    if (p.kind !== 'transfer' && b.classList.contains('card')) b.classList.add('done');
    const st = p.kind === 'sticker' && stkFind(p.text, me ? 'mine' : 'ta');
    if (st) {
      b.classList.add('stkb');
      const im = stkImgEl(st, 'stkimg');
      im.onerror = () => { b.classList.remove('stkb'); b.innerHTML = bubbleInner(m, p); };
      b.append(im);
    } else b.innerHTML = bubbleInner(m, p);
    if (p.kind === 'music') b.classList.add('musicb');
    if (!opts.pending && (p.kind === 'voice' || p.kind === 'pic' || p.kind === 'music' || p.tr)) b.onclick = e => {
      if (e.target.closest('.say')) { e.stopPropagation(); speak(p.text); return; }
      if (p.kind === 'music') { musicSheet(p); return; }
      b.classList.toggle('open');
    };
  }
  col.append(b);
  if (opts.payBtns) {
    const pb = document.createElement('div'); pb.className = 'paybtns';
    pb.innerHTML = '<button>收款</button><button>退回</button>';
    pb.children[0].onclick = () => fire([`[收款 ${p.amount}]`]);
    pb.children[1].onclick = () => fire([`[退回 ${p.amount}]`]);
    col.append(pb);
  }
  if (!opts.pending && m.id && !me && p.kind === 'pic') {
    const db = document.createElement('div'); db.className = 'picbtns';
    if (!m.img) {
      const b1 = document.createElement('button');
      b1.textContent = developing.has(m.id) ? '🎞️ 冲洗中…' : '🎞️ 冲洗';
      b1.disabled = developing.has(m.id);
      b1.onclick = () => developMsg(m, p.text);
      db.append(b1);
    } else if (m.developed) {
      const b1 = document.createElement('button');
      b1.textContent = developing.has(m.id) ? '冲洗中…' : '↻ 重洗';
      b1.disabled = developing.has(m.id);
      b1.onclick = () => developMsg(m, p.text);
      const b2 = document.createElement('button');
      b2.textContent = '📥 收进相册';
      b2.onclick = () => saveDevelopedToAlbum(m, p.text);
      const b3 = document.createElement('button');
      b3.textContent = '退回描述';
      b3.onclick = async () => { delete m.img; delete m.developed; await saveMsgs(); render(); };
      db.append(b1, b2, b3);
    }
    if (db.children.length) col.append(db);
  }
  if (runEnd && m.ts) { const t = document.createElement('div'); t.className = 'time'; t.textContent = hm(new Date(m.ts)) + (m.edited ? ' · 已编辑' : ''); col.append(t); }
  row.append(col);
  if (m.id && !opts.pending) longPress(b, () => bubbleActions(m, p));
  return row;
}
function render() {
  header();
  const list = $('#list'); list.innerHTML = '';
  if (!CHAR) {
    list.innerHTML = '<div class="empty">还没有角色<br><button id="eNew">新建 / 导入角色</button></div>';
    $('#eNew').onclick = () => openPanel('pChar');
    return;
  }
  if (!MSGS.length) list.innerHTML = `<div class="empty">还没有消息，开始和 ${esc(shownName())} 聊天吧<br><i>No message, waiting…</i></div>`;
  const parsed = MSGS.map(m => parseLine(m.text));
  let lastDay = '', lastTs = 0;
  const lastMe = MSGS.map((m, i) => m.role === 'user' && parsed[i].kind !== 'recall' ? i : -1).filter(i => i >= 0).pop() ?? -1;
  MSGS.forEach((m, i) => {
    const d = new Date(m.ts), day = d.toDateString();
    if (day !== lastDay || m.ts - lastTs > 30 * 6e4) {
      const s = document.createElement('div'); s.className = 'sep'; s.dataset.ts = m.ts;
      s.textContent = dayLabel(d) + ' ' + hm(d);
      list.append(s); lastDay = day;
    }
    lastTs = m.ts;
    const n = MSGS[i + 1];
    const runEnd = !n || n.role !== m.role || n.ts - m.ts > 30 * 6e4 || new Date(n.ts).toDateString() !== day;
    const p = parsed[i];
    const payBtns = p.kind === 'transfer' && m.role === 'ai' && !busy &&
      !MSGS.slice(i + 1).some((x, j) => x.role === 'user' && ['recv', 'return'].includes(parsed[i + 1 + j].kind));
    list.append(msgRow(m, p, runEnd, { payBtns }));
    if (i === lastMe) {
      const r = document.createElement('div'); r.className = 'read';
      r.textContent = MSGS.slice(i + 1).some(x => x.role === 'ai') || busy ? '已读' : '已送达';
      list.append(r);
    }
  });
  const tl = tailAi();
  if (ALT && ALT.anchor === lastUserId() && ALT.versions.length > 1 && tl.length) {
    const a = document.createElement('div'); a.className = 'alts';
    a.innerHTML = `<button aria-label="上一版">‹</button><span>${ALT.cur + 1}/${ALT.versions.length}</span><button aria-label="下一版">›</button>`;
    a.children[0].onclick = () => switchAlt(-1); a.children[2].onclick = () => switchAlt(1);
    list.append(a);
  }
  const pend = document.createElement('div'); pend.id = 'pend'; list.append(pend);
  renderPending();
  scrollEnd();
}
function renderPending() {
  const box = $('#pend'); if (!box) return;
  box.innerHTML = '';
  pending.forEach((it, i) => {
    const row = msgRow({ role: 'user', text: it.text, img: it.img }, parseLine(it.text), i === pending.length - 1, { pending: true });
    row.title = '还没发出去（点 ↑ 一起发）';
    row.querySelector('.bubble').addEventListener('click', () => { if (confirm('从待发里拿掉这条？')) { pending.splice(i, 1); renderPending(); } });
    box.append(row);
  });
  const list = $('#list'); scrollEnd();
}
/* AI 正在写：先是三个点，流式时一行一个气泡长出来 */
function showDraft() {
  const list = $('#list');
  const box = document.createElement('div');
  const dots = () => { box.innerHTML = ''; const r = msgRow({ role: 'ai', text: '' }, { kind: 'text', text: '' }, true); r.classList.add('typing');
    r.querySelector('.bubble').innerHTML = '<span class="dots"><span></span><span></span><span></span></span>'; box.append(r); };
  dots(); list.append(box); scrollEnd();
  return {
    update: t => {
      const lines = takePosts(splitReply(t)).rest;
      if (!lines.length) return dots();
      box.innerHTML = '';
      lines.forEach((l, i) => box.append(msgRow({ role: 'ai', text: l }, parseLine(l), i === lines.length - 1)));
      scrollEnd();
    },
    remove: () => box.remove(),
  };
}
function longPress(el, fn) {
  let timer = null, x = 0, y = 0, fired = false;
  const stop = () => { clearTimeout(timer); timer = null; el.classList.remove('press'); };
  el.addEventListener('pointerdown', e => {
    x = e.clientX; y = e.clientY; fired = false; el.classList.add('press');
    timer = setTimeout(() => { stop(); fired = true; fn(); }, 500);
  });
  el.addEventListener('pointermove', e => { if (Math.hypot(e.clientX - x, e.clientY - y) > 8) stop(); });
  ['pointerup', 'pointercancel', 'pointerleave'].forEach(ev => el.addEventListener(ev, stop));
  el.addEventListener('click', e => { if (fired) { e.stopPropagation(); e.preventDefault(); fired = false; } }, true);
  el.addEventListener('contextmenu', e => e.preventDefault());
}
function plainOf(m, p) {
  if (m.img) return '[图片]' + (m.text ? ' ' + m.text : '');
  return p.kind === 'text' ? p.text : m.text.replace(TR_RE, '');
}
function bubbleActions(m, p) {
  if (busy) return;
  const me = m.role === 'user';
  const items = [
    ['引用', () => setQuote(plainOf(m, p))],
    ['复制', () => navigator.clipboard?.writeText(plainOf(m, p)).then(() => toast('已复制'), () => toast('复制不了'))],
  ];
  if (!m.img || m.text) items.push(['编辑', () => editMsg(m)]);
  items.push(['删除', async () => {
    if (!confirm(`删掉这一条${me ? '' : `（${shownName()} 的）`}？\n只删这一个气泡，删掉后 TA 也看不到了，就像没说过。`)) return;
    MSGS = MSGS.filter(x => x.id !== m.id); await saveMsgs(); render();
  }, 'danger']);
  openSheet(items);
}
/* 长按 → 编辑：你的和 TA 的都能改；改的是你最后一条、后面有 TA 的回复时，问要不要照新的重说 */
async function editMsg(m) {
  const v = prompt(m.role === 'user' ? '改成：' : `把 ${shownName()} 这条改成：`, m.text);
  if (v === null) return;
  const t = v.trim();
  if (!t && !m.img) { toast('不能改成空的，想删就长按选「删除」'); return; }
  if (t === m.text) return;
  m.text = t; m.edited = true;
  await saveMsgs(); render();
  if (m.role === 'user' && m.id === lastUserId() && tailAi().length && confirm('改好了。要 TA 照新的这句重说吗？\n（旧回复会留着，可以用 ‹ › 切回来）')) regen(true);
}
function setQuote(t) {
  quote = t;
  $('#quoteBar').hidden = !t;
  $('#quoteText').textContent = t || '';
  if (t) $('#input').focus();
}
function viewImage(src) { const v = $('#viewer'); v.querySelector('img').src = src; v.hidden = false; }
function togglePanel(open) {
  const p = $('#toolPanel'), b = $('#tPlus');
  open = open ?? p.hidden;
  p.hidden = !open; b.classList.toggle('on', open); b.setAttribute('aria-expanded', open);
}
function autoGrow() {
  const el = $('#input'); el.style.height = 'auto'; el.style.height = Math.min(el.scrollHeight, 112) + 'px';
}

/* ---------- 读出来（浏览器自带的声音，不花 token） ---------- */
const LANGS = { '日语': 'ja-JP', '日文': 'ja-JP', '日本語': 'ja-JP', 'japanese': 'ja-JP', '英语': 'en-US', '英文': 'en-US', 'english': 'en-US',
  '韩语': 'ko-KR', '韩文': 'ko-KR', '한국어': 'ko-KR', 'korean': 'ko-KR', '法语': 'fr-FR', 'french': 'fr-FR', '德语': 'de-DE', 'german': 'de-DE',
  '西班牙语': 'es-ES', 'spanish': 'es-ES', '俄语': 'ru-RU', '意大利语': 'it-IT', '粤语': 'zh-HK', '中文': 'zh-CN' };
function langCode() {
  const l = (CHAR?.lang || '').trim();
  if (!l) return '';
  if (/^[a-z]{2,3}(-[a-z]{2,4})?$/i.test(l)) return l;
  return LANGS[l.toLowerCase()] || '';
}
const vnorm = x => x.replace('_', '-').toLowerCase();
function voicesFor(code) {
  if (!code || !('speechSynthesis' in window)) return [];
  const p = code.slice(0, 2).toLowerCase();
  return speechSynthesis.getVoices().filter(v => vnorm(v.lang).startsWith(p));
}
function pickVoice(uri = S.voice) {
  const code = langCode(), vs = voicesFor(code);
  return vs.find(v => uri && v.voiceURI === uri) || vs.find(v => vnorm(v.lang) === code.toLowerCase()) || vs[0] || null;
}
function fillVoices() {
  const sel = $('#sVoice'), code = langCode(), vs = voicesFor(code);
  sel.innerHTML = '';
  const add = (v, t) => { const o = document.createElement('option'); o.value = v; o.textContent = t; sel.append(o); };
  if (!code) { add('', '先在角色页填「TA 说的语言」'); sel.disabled = true; return; }
  sel.disabled = !vs.length;
  add('', vs.length ? `默认（${vs[0].name}）` : `这台设备没有给网页用的${CHAR.lang}声音`);
  vs.forEach(v => add(v.voiceURI, `${v.name}（${v.lang}）`));
  sel.value = vs.some(v => v.voiceURI === S.voice) ? S.voice : '';
}
const SAMPLE = { ja: 'こんにちは、聞こえる？', ko: '안녕, 들려?', en: 'Hi, can you hear me?', fr: 'Salut, tu m’entends ?', de: 'Hallo, hörst du mich?', es: 'Hola, ¿me oyes?' };
const canSpeak = () => !!pickVoice();
function speak(text, uri) {
  const v = pickVoice(uri); if (!v || !text) return;
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text); u.voice = v; u.lang = v.lang; u.rate = 0.95;
  speechSynthesis.speak(u);
}

/* ---------- 封面位置 ---------- */
function applyPos(img, p) {
  p = p || { x: 50, y: 50, z: 1 };
  img.style.objectPosition = img.style.transformOrigin = `${p.x}% ${p.y}%`;
  img.style.transform = `scale(${p.z})`;
}
let crop = null;
function openCrop() {
  if (!PREFS.cover) { toast('先换一张封面'); return; }
  closeSheets();
  crop = Object.assign({ x: 50, y: 50, z: 1 }, PREFS.coverPos || {});
  $('#pCrop').hidden = false;
  const box = $('#crBox'), cv = $('#cover');
  box.style.height = Math.round(cv.offsetHeight / cv.offsetWidth * box.clientWidth) + 'px';
  $('#crImg').src = PREFS.cover; $('#crZoom').value = crop.z; applyPos($('#crImg'), crop);
}
function bindCrop() {
  const box = $('#crBox'), img = $('#crImg');
  let st = null;
  const clamp = v => Math.max(0, Math.min(100, v));
  box.addEventListener('pointerdown', e => { st = { px: e.clientX, py: e.clientY, x: crop.x, y: crop.y }; box.setPointerCapture(e.pointerId); });
  box.addEventListener('pointermove', e => {
    if (!st) return;
    crop.x = clamp(st.x - (e.clientX - st.px) / box.clientWidth * 100 / crop.z);
    crop.y = clamp(st.y - (e.clientY - st.py) / box.clientHeight * 100 / crop.z);
    applyPos(img, crop);
  });
  ['pointerup', 'pointercancel'].forEach(ev => box.addEventListener(ev, () => st = null));
  $('#crZoom').oninput = e => { crop.z = +e.target.value; applyPos(img, crop); };
  $('#crReset').onclick = () => { crop = { x: 50, y: 50, z: 1 }; $('#crZoom').value = 1; applyPos(img, crop); };
  $('#crCancel').onclick = () => $('#pCrop').hidden = true;
  $('#crSave').onclick = async () => { PREFS.coverPos = crop; await savePrefs(); header(); $('#pCrop').hidden = true; };
}

/* ---------- 分享音乐：只打开各平台的搜索页，不联网取封面 ---------- */
function musicSheet(p) {
  const q = encodeURIComponent(`${p.song} ${p.artist}`.trim());
  const go = u => window.open(u, '_blank', 'noopener');
  openSheet([
    ['Apple Music', () => go('https://music.apple.com/search?term=' + q)],
    ['网易云音乐', () => go('https://music.163.com/#/search/m/?s=' + q)],
    ['Spotify', () => go('https://open.spotify.com/search/' + q)],
  ], `🎵 ${p.song}${p.artist ? ' - ' + p.artist : ''}`);
}

/* ---------- 画图（冲洗照片 + 立绘参考锁脸） ---------- */
const developing = new Set();
function demoPhoto(desc) {
  const cv = document.createElement('canvas'); cv.width = 480; cv.height = 600;
  const g = cv.getContext('2d');
  const gr = g.createLinearGradient(0, 0, 480, 600);
  gr.addColorStop(0, '#2c243b'); gr.addColorStop(0.55, '#47365c'); gr.addColorStop(1, '#1e283a');
  g.fillStyle = gr; g.fillRect(0, 0, 480, 600);
  g.fillStyle = 'rgba(255,255,255,.12)'; g.fillRect(28, 28, 424, 430);
  g.fillStyle = '#fff'; g.font = '600 22px -apple-system, PingFang SC, sans-serif';
  g.fillText('🎞️ 试玩冲洗样本', 46, 84);
  g.font = '18px -apple-system, PingFang SC, sans-serif'; g.fillStyle = 'rgba(255,255,255,.88)';
  const s = String(desc || '一张生活照');
  for (let i = 0, y = 136; i < s.length && y < 430; i += 18, y += 30) g.fillText(s.slice(i, i + 18), 46, y);
  g.fillStyle = 'rgba(255,255,255,.6)'; g.font = '15px ui-monospace, monospace';
  const d = new Date(); g.fillText(`${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hm(d)} · ${charName()}`, 46, 540);
  return cv.toDataURL('image/jpeg', 0.86);
}
async function dataUrlToSmall(src) {
  if (!src) throw new Error('模型没有返回图片');
  try {
    const r = await fetch(src);
    return await shrinkImage(await r.blob(), 1024, 0.84);
  } catch { return src; }
}
async function callImageApi(desc) {
  if (isDemo()) { await new Promise(r => setTimeout(r, 700)); return demoPhoto(desc); }
  const model = (S.imgModel || '').trim();
  if (!model) throw new Error('先在「⚙︎ 设置 → 画图」里填画图模型（如 gemini-2.5-flash-image）');
  const base = (S.imgBase || S.base || '').trim().replace(/\/+$/, '');
  const key = (S.imgKey || S.key || '').trim();
  if (!base || !key) throw new Error('画图需要 API 地址和 API Key');
  const ref = CHAR?.refImg || CHAR?.avatar || null;
  const style = (S.imgStyle || '').trim() || DEFAULT_IMG_STYLE;
  const prompt = (ref ? `参考图里是「${charName()}」，请保持与参考图一致的长相、五官、发色、发型和气质，画出同一个人。\n` : `角色：${charName()}。\n`) +
    `画面内容：${desc || '一张生活照'}\n风格要求：${style}`;

  // 1) Google Gemini 官方原生接口（自动把 /v1beta/openai 转成原生 generateContent）
  if (/generativelanguage\.googleapis\.com/i.test(base)) {
    const root = base.replace(/\/openai.*$/i, '').replace(/\/models.*$/i, '');
    const url = `${root}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key)}`;
    const parts = [];
    if (ref && ref.startsWith('data:')) {
      const m = ref.match(/^data:([^;]+);base64,(.+)$/);
      if (m) parts.push({ inlineData: { mimeType: m[1], data: m[2] } });
    }
    parts.push({ text: prompt });
    const r = await fetch(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ contents: [{ parts }], generationConfig: { responseModalities: ['IMAGE', 'TEXT'] } }),
    });
    if (!r.ok) throw new Error(r.status + ' ' + (await r.text()).slice(0, 200));
    const j = await r.json();
    const ps = j.candidates?.[0]?.content?.parts || [];
    const imgPart = ps.find(x => x.inlineData?.data);
    if (!imgPart) throw new Error('Gemini 没返回图片：' + (ps.find(x => x.text)?.text || '空响应').slice(0, 100));
    return await dataUrlToSmall(`data:${imgPart.inlineData.mimeType || 'image/png'};base64,${imgPart.inlineData.data}`);
  }

  // 2) 中转站的 Gemini 生图模型：走 /chat/completions
  if (/gemini/i.test(model)) {
    const url = /\/chat\/completions$/.test(base) ? base : base + '/chat/completions';
    const content = ref ? [{ type: 'image_url', image_url: { url: ref } }, { type: 'text', text: prompt }] : prompt;
    const r = await fetch(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
      body: JSON.stringify({ model, messages: [{ role: 'user', content }], modalities: ['image', 'text'] }),
    });
    if (!r.ok) throw new Error(r.status + ' ' + (await r.text()).slice(0, 200));
    const j = await r.json();
    const msg = j.choices?.[0]?.message || {};
    const imgUrl = msg.images?.[0]?.image_url?.url || msg.images?.[0]?.url
      || (typeof msg.content === 'string' && (msg.content.match(/data:image\/[a-zA-Z+]+;base64,[A-Za-z0-9+/=]+/)?.[0]
        || msg.content.match(/!\[[^\]]*\]\((https?:\/\/[^)\s]+)\)/)?.[1]))
      || (Array.isArray(msg.content) && msg.content.find(x => x.type === 'image_url')?.image_url?.url);
    if (!imgUrl) throw new Error('返回里没找到图片（可试试把画图 API 地址改成 Google 官方）');
    return await dataUrlToSmall(imgUrl);
  }

  // 3) 其他 OpenAI 兼容生图模型（gpt-image-1 / dall-e-3 / imagen 等）
  const url = /\/images\/generations$/.test(base) ? base : base.replace(/\/chat\/completions$/, '') + '/images/generations';
  const r = await fetch(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
    body: JSON.stringify({ model, prompt, n: 1, response_format: 'b64_json' }),
  });
  if (!r.ok) throw new Error(r.status + ' ' + (await r.text()).slice(0, 200));
  const j = await r.json();
  const d = j.data?.[0];
  const src = d?.b64_json ? 'data:image/png;base64,' + d.b64_json : d?.url;
  return await dataUrlToSmall(src);
}
async function developMsg(m, desc) {
  if (developing.has(m.id)) return;
  developing.add(m.id); render();
  try {
    const img = await callImageApi(desc);
    m.img = img; m.developed = true;
    await saveMsgs();
    toast('冲洗好了');
  } catch (e) { toast('冲洗失败：' + e.message, 4500); }
  finally { developing.delete(m.id); render(); }
}
async function saveDevelopedToAlbum(m, desc) {
  if (!m.img) return;
  const n = prompt('收进 TA 的相册，起个名字（以后 TA 可以用名字发它）', (desc || '生活照').slice(0, 12));
  if (n === null) return;
  const d = prompt('一句描述（可空）', desc || '');
  if (d === null) return;
  PREFS.album.push({ id: uid(), name: uniqName(n.replace(/[[\]]/g, '').trim() || '照片', null), desc: d.trim(), img: m.img });
  await savePrefs();
  toast('已收进 TA 的相册');
}

/* ---------- TA 的相册 ---------- */
function renderAlbum() {
  const g = $('#alGrid'); g.innerHTML = '';
  const al = PREFS.album;
  if (!al.length) { g.innerHTML = '<p class="note">还没有照片。点右上「＋ 上传」。</p>'; return; }
  al.forEach((a, i) => {
    const f = document.createElement('button'); f.className = 'alItem';
    f.innerHTML = `<img alt=""><b>${esc(a.name)}</b><small>${esc(a.desc || '')}</small>`;
    f.querySelector('img').src = a.img;
    f.onclick = () => openSheet([
      ['看大图', () => viewImage(a.img)],
      ['改名字 / 描述', async () => {
        const n = prompt('名字', a.name); if (n === null) return;
        const d = prompt('一句描述（可空）', a.desc || ''); if (d === null) return;
        a.name = uniqName(n.replace(/[[\]]/g, '').trim() || a.name, a); a.desc = d.trim(); await savePrefs(); renderAlbum();
      }],
      ['删除', async () => { if (!confirm(`删除「${a.name}」？`)) return; al.splice(i, 1); await savePrefs(); renderAlbum(); }, 'danger'],
    ], a.name);
    g.append(f);
  });
}
function uniqName(n, self) {
  let x = n, k = 2;
  while (PREFS.album.some(a => a !== self && a.name === x)) x = n + k++;
  return x;
}
async function addAlbum(files) {
  for (const f of files) {
    const img = await shrinkImage(f, 1280, 0.82);
    const n = prompt('给这张照片起个名字（TA 用名字来发它）', '照片' + (PREFS.album.length + 1));
    if (n === null) continue;
    const desc = prompt('一句描述（可空，帮 TA 知道照片里是什么）', '') || '';
    PREFS.album.push({ id: uid(), name: uniqName(n.replace(/[[\]]/g, '').trim() || '照片', null), desc: desc.trim(), img });
  }
  await savePrefs(); renderAlbum();
}

/* ---------- 回来时 TA 先说话 ---------- */
function parseAway(text, gapMs, max) {
  const items = [];
  for (const raw of text.replace(/<think>[\s\S]*?<\/think>/g, '').split('\n')) {
    const l = raw.trim(); if (!l) continue;
    const m = l.match(/^@-\s*(?:(\d+(?:\.\d+)?)\s*d)?\s*(?:(\d+(?:\.\d+)?)\s*h)?\s*(?:(\d+)\s*m(?:in)?)?\s*(.*)$/i);
    if (m && (m[1] || m[2] || m[3])) items.push({ ago: ((+m[1] || 0) * 24 * 60 + (+m[2] || 0) * 60 + (+m[3] || 0)) * 6e4, text: m[4] });
    else if (items.length) items[items.length - 1].text += '\n' + l;
    else items.push({ ago: null, text: l });
  }
  const list = items.filter(x => x.text.trim()).slice(0, max);
  list.forEach((x, i) => { if (x.ago === null) x.ago = gapMs * (1 - (i + 1) / (list.length + 1)); });
  return list;
}
async function checkAway() {
  if (!S.away || busy || !CHAR || !MSGS.length) return;
  const now = Date.now(), last = MSGS[MSGS.length - 1], gap = now - last.ts;
  if (gap < Math.max(0.1, +S.awayHours || 3) * 36e5) return;
  const anchor = lastUserId() || 'none';
  if (S.awayAnchor === anchor) return;   // 这段空档补过了（你发新消息后才会再补）
  const prevAnchor = S.awayAnchor;
  S.awayAnchor = anchor; saveSettings();
  const n = parseInt(S.awayMax, 10), max = n > 0 ? Math.min(8, n) : 8;
  const c = charName(), u = userName();
  busy = true; awayMode = true; setBusy(); header();
  try {
    const p = buildPrompt();
    const awayAsk = `【你不在的时候】\n现在是 ${fmtFull(new Date(now))}。${u}已经 ${ago(gap)} 没有消息了。\n规则：${sub(S.awayRule || DEFAULTS.awayRule)}\n` +
      `请写出${c}在这段时间里的动静${n > 0 ? `，共 ${max} 条` : `（几条由你按性格决定，最多 ${max} 条，也可以只发 1 条）`}：可以给${u}发消息，也可以不发消息只去小号发帖（写 [小号 马甲名@ID 内容]），或两边都发；时间符合作息和睡眠习惯。` +
      `每条单独一行，行首写 @-多久以前，例如 @-2h30m、@-40m，时间在 0 到 ${ago(gap)} 之间，从早到晚排列；其余格式照【回复方式】和【小号】。只输出这些内容。`;
    p.messages.push({ role: 'user', content: awayAsk });
    let text;
    if (isDemo()) {
      await new Promise(r => setTimeout(r, 700));
      const h = Math.max(1, Math.floor(gap / 36e5 / 2));
      text = `@-${h}h （试玩）在忙吗？\n@-40m [语音 3"] まだ起きてる？〔译：还醒着吗？〕\n@-5m 回来了记得说一声`;
    } else text = await callApi(p.messages, () => {}, false);
    const list = parseAway(text, gap, max);
    const out = [], postsOut = [], momsOut = [];
    list.forEach(x => {
      const ts = Math.round(Math.max(last.ts + 6e4, Math.min(now - 6e4, now - x.ago)));
      const { posts, moments, rest } = takePosts(splitReply(x.text));
      posts.forEach(t => postsOut.push([t, ts]));
      moments.forEach(t => momsOut.push([t, ts]));
      rest.forEach((t, j) => out.push({ id: uid(), role: 'ai', text: t, ts: ts + j * 1000 }));
    });
    if (postsOut.length) { postsOut.forEach(([t, ts]) => addPosts([t], ts)); CHAR.posts.sort((a, b) => a.ts - b.ts); }
    if (momsOut.length) { momsOut.forEach(([t, ts]) => addMoments([t], ts)); CHAR.moments.sort((a, b) => a.ts - b.ts); }
    if (postsOut.length || momsOut.length) await saveChar();
    out.sort((a, b) => a.ts - b.ts);
    if (out.length) { MSGS.push(...out); await applyCollect(out); await saveMsgs(); }
  } catch { S.awayAnchor = prevAnchor; saveSettings(); }   // 失败了：不锁空档，下次切回来还能重试
  finally { busy = false; awayMode = false; setBusy(); render(); }
}

/* ---------- 表情包：我的 / TA 收藏的 ---------- */
let stkLib = 'mine';
const taName = () => (CHAR?.name || 'TA') + ' 的表情包';
function taLib() {   // 按角色名分开存；旧版或改名后留下的收藏自动找回
  const s = PREFS.stickers, k = CHAR?.name || '';
  if (!s.byChar[k] || !s.byChar[k].length) {
    if (s.ta.length) { s.byChar[k] = s.ta; s.ta = []; savePrefs(); }
    else if (k) {
      const keys = Object.keys(s.byChar).filter(x => x !== k && Array.isArray(s.byChar[x]) && s.byChar[x].length);
      const match = keys.find(x => x.includes(k) || k.includes(x)) || (keys.length === 1 ? keys[0] : null);
      if (match) { s.byChar[k] = s.byChar[match]; delete s.byChar[match]; savePrefs(); }
    }
    s.byChar[k] ||= [];
  }
  return s.byChar[k];
}
const STK = () => ({ mine: PREFS.stickers.mine, ta: taLib() });
function stkFind(name, prefer) {
  const k = STK();
  return (prefer && k[prefer].find(x => x.name === name)) || k.mine.find(x => x.name === name) || k.ta.find(x => x.name === name) || null;
}
function stkImgEl(it, cls) {
  const im = document.createElement('img'); im.className = cls; im.alt = it.name;
  im.referrerPolicy = 'no-referrer'; im.src = it.url; return im;
}
function stkThumb(it) {
  const im = stkImgEl(it, '');
  im.onerror = () => { const sp = document.createElement('span'); sp.className = 'stkFail'; sp.textContent = it.name; im.replaceWith(sp); };
  return im;
}
const stkUniq = (lib, n, self) => { let x = n, k = 2; while (lib.some(a => a !== self && a.name === x)) x = n + k++; return x; };
function renderStk() {
  document.querySelectorAll('#pStk .seg button').forEach(b => b.classList.toggle('on', b.dataset.lib === stkLib));
  $('#pStk .seg [data-lib=ta]').textContent = taName();
  const g = $('#stkGrid'); g.innerHTML = '';
  const lib = STK()[stkLib];
  if (!lib.length) {
    g.innerHTML = `<p class="note">${stkLib === 'mine' ? '还没有表情，用下面的方式导入。' : `${CHAR?.name || 'TA'} 还没有表情。你发过的表情，TA 可能会自己收藏（♡）；也可以在下面专门给 TA 传 TA 性格会发的。`}</p>`;
    return;
  }
  lib.forEach((it, i) => {
    const b = document.createElement('button'); b.className = 'stkItem';
    const nm = document.createElement('small'); nm.textContent = (stkLib === 'ta' && PREFS.stickers.mine.some(x => x.url === it.url) ? '♡ ' : '') + it.name;
    b.append(stkThumb(it), nm);
    b.onclick = () => openSheet([
      ['改名', async () => {
        const n = prompt('名字', it.name); if (!n) return;
        it.name = stkUniq(lib, n.replace(/[[\]]/g, '').trim() || it.name, it); await savePrefs(); renderStk();
      }],
      ['删除', async () => { if (!confirm(`删除「${it.name}」？`)) return; lib.splice(i, 1); await savePrefs(); renderStk(); }, 'danger'],
    ], it.name);
    g.append(b);
  });
}
async function importStkText(text) {
  const lib = STK()[stkLib], added = [];
  for (const m of String(text).matchAll(/!\[([^\]]*)\]\(\s*<?([^)\s>]+)>?[^)]*\)/g)) {
    if (lib.some(a => a.url === m[2])) continue;
    const it = { id: uid(), name: stkUniq(lib, m[1].replace(/[[\]]/g, '').trim() || '表情'), url: m[2] };
    lib.push(it); added.push(it);
  }
  if (!added.length) { toast('没找到 ![名字](链接) 这样的行'); return; }
  await savePrefs(); renderStk(); toast(`导入了 ${added.length} 个`);
}
async function addStkImages(files) {
  const lib = STK()[stkLib];
  for (const f of files) {
    const url = await shrinkImage(f, 320, 0.86);
    const n = prompt('这个表情叫什么？', '表情' + (lib.length + 1)); if (n === null) continue;
    lib.push({ id: uid(), name: stkUniq(lib, n.replace(/[[\]]/g, '').trim() || '表情'), url });
  }
  await savePrefs(); renderStk();
}
function stickerPicker() {
  const mine = STK().mine;
  const toLib = () => { stkLib = 'mine'; openPanel('pStk'); };
  const addFromAlbum = () => { stkLib = 'mine'; $('#stkImg').click(); };
  if (!mine.length) {
    openSheet([['＋ 从相册上传表情', addFromAlbum], ['去表情包页导入 / 管理', toLib]], '我的表情包（空）');
    return;
  }
  openSheet([['＋ 从相册上传表情', addFromAlbum], ['管理表情包 ›', toLib]], '我的表情包');
  const g = document.createElement('div'); g.className = 'stkPick';
  mine.forEach(it => {
    const b = document.createElement('button'); b.append(stkThumb(it));
    b.onclick = () => { pending.push({ text: `[表情 ${it.name}]` }); renderPending(); closeSheets(); };
    g.append(b);
  });
  const sh = $('#sheet'); sh.insertBefore(g, sh.lastChild);
}
async function applyCollect(list) {   // TA 写了 [收藏表情 名字] → 收进「TA 收藏的」
  let changed = false;
  for (const m of list) {
    const q = parseLine(m.text);
    if (q.kind !== 'collect') continue;
    const it = STK().mine.find(x => x.name === q.text), ta = STK().ta;
    if (it && !ta.some(x => x.url === it.url)) { ta.push({ ...it, id: uid(), name: stkUniq(ta, q.alias || it.name) }); changed = true; }
  }
  if (changed) await savePrefs();
}

/* ---------- 底部弹出 ---------- */
function openSheet(items, title, html) {
  const sh = $('#sheet'); sh.innerHTML = '';
  if (title) { const h = document.createElement('h4'); h.textContent = title; sh.append(h); }
  if (html) { const d = document.createElement('div'); d.innerHTML = html; sh.append(d); }
  for (const [label, fn, cls] of items) {
    const b = document.createElement('button'); b.textContent = label; if (cls) b.className = cls;
    b.onclick = () => { closeSheets(); fn(); };
    sh.append(b);
  }
  const c = document.createElement('button'); c.textContent = '取消'; c.onclick = closeSheets; sh.append(c);
  sh.hidden = false; $('#shade').hidden = false;
}
function closeSheets() { $('#sheet').hidden = true; $('#menu').hidden = true; $('#shade').hidden = true; }
function findByTime() {
  const seps = [...document.querySelectorAll('#list .sep')];
  if (!seps.length) { toast('还没有消息'); return; }
  openSheet(seps.reverse().map(s => [s.textContent, () => {
    s.scrollIntoView({ behavior: 'smooth', block: 'start' });
    const row = s.nextElementSibling; row?.classList.add('hit'); setTimeout(() => row?.classList.remove('hit'), 2500);
  }]), '按时间查找');
}
function tokenSheet() {
  const ms = MSGS.filter(m => m.meta);
  if (!ms.length) { openSheet([], 'Token 用量', '<p class="note">还没有回复。</p>'); return; }
  const last = ms[ms.length - 1].meta;
  const sum = ms.reduce((a, m) => ({ up: a.up + m.meta.up, down: a.down + m.meta.down }), { up: 0, down: 0 });
  openSheet([], 'Token 用量（估算）',
    `<div class="kv"><span>上一条回复</span><span>≈ ${kTok(last.up)} ↑ · ${kTok(last.down)} ↓</span></div>
     <div class="kv"><span>一共 ${ms.length} 次回复</span><span>≈ ${kTok(sum.up)} ↑ · ${kTok(sum.down)} ↓</span></div>
     <p class="note">↑ 发给模型的（设定 + 聊天记录），↓ 模型回的。按字数粗估，图片没算，准确数字以 API 后台为准。</p>`);
}

/* ---------- 面板 ---------- */
function openPanel(id) {
  closeSheets();
  if (id === 'pSettings') fillSettings();
  if (id === 'pChar') fillChar(CHAR || {});
  if (id === 'pPrompt') fillPrompt();
  if (id === 'pAbout') fillAbout();
  if (id === 'pMem') fillMem();
  if (id === 'pSpace') renderSpace();
  if (id === 'pAlbum') renderAlbum();
  if (id === 'pAlt') renderAlt();
  if (id === 'pStk') renderStk();
  $('#' + id).hidden = false;
}
const closePanels = () => document.querySelectorAll('.panel').forEach(p => p.hidden = true);

function fillSettings() {
  $('#sDemo').checked = isDemo();
  $('#sBase').value = S.base; $('#sKey').value = S.key; $('#sModel').value = S.model;
  $('#sVision').checked = !!S.vision;
  $('#sTemp').value = S.temp; $('#sTempOut').textContent = S.temp;
  $('#sCtx').value = S.ctx; $('#sStream').checked = S.stream !== false; $('#sGap').checked = S.gap !== false;
  $('#sAway').checked = !!S.away; $('#sAwayH').value = S.awayHours; $('#sAwayN').value = S.awayMax; $('#sAwayRule').value = S.awayRule;
  $('#sReplyRule').value = (S.replyRule || '').trim() || DEFAULT_REPLY_RULE;
  $('#sImgModel').value = S.imgModel || ''; $('#sImgBase').value = S.imgBase || ''; $('#sImgKey').value = S.imgKey || '';
  $('#sImgStyle').value = (S.imgStyle || '').trim() || DEFAULT_IMG_STYLE;
  fillVoices();
}
function saveSettingsForm() {
  const hadKey = !!S.key, wasAuto = S.demo === null || S.demo === undefined;
  S.base = $('#sBase').value.trim(); S.key = $('#sKey').value.trim(); S.model = $('#sModel').value.trim();
  S.vision = $('#sVision').checked; S.gap = $('#sGap').checked;
  S.away = $('#sAway').checked; S.awayHours = Math.max(0.5, +$('#sAwayH').value || 3);
  S.awayMax = $('#sAwayN').value.trim(); S.awayRule = $('#sAwayRule').value.trim() || DEFAULTS.awayRule;
  const rr = $('#sReplyRule').value.trim(); S.replyRule = (!rr || rr === DEFAULT_REPLY_RULE) ? '' : rr;
  S.imgModel = $('#sImgModel').value.trim(); S.imgBase = $('#sImgBase').value.trim(); S.imgKey = $('#sImgKey').value.trim();
  const isty = $('#sImgStyle').value.trim(); S.imgStyle = (!isty || isty === DEFAULT_IMG_STYLE) ? '' : isty;
  if (!$('#sVoice').disabled) S.voice = $('#sVoice').value;
  S.temp = +$('#sTemp').value; S.ctx = Math.max(4, +$('#sCtx').value || 80); S.stream = $('#sStream').checked;
  const demo = $('#sDemo').checked;
  // 第一次填上钥匙、又没手动动过开关 → 保持「自动」，于是试玩自动关掉
  S.demo = (!hadKey && S.key && wasAuto && demo) ? null : demo;
  saveSettings(); closePanels(); header();
  toast(isDemo() ? '已保存（试玩模式）' : '已保存');
}

let draftAvatar = null, draftRefImg = null, draftBook = null;
function fillChar(c) {
  draftAvatar = c.avatar || null; draftRefImg = c.refImg || null; draftBook = c.book || [];
  if (draftAvatar) $('#cAvPrev').src = draftAvatar; else $('#cAvPrev').removeAttribute('src');
  if (draftRefImg) $('#cRefPrev').src = draftRefImg; else $('#cRefPrev').removeAttribute('src');
  $('#cRefDel').hidden = !draftRefImg;
  $('#cName').value = c.name || ''; $('#cPersona').value = c.persona || ''; $('#cScenario').value = c.scenario || '';
  $('#cFirst').value = c.first || ''; $('#cExample').value = c.example || '';
  $('#cUser').value = c.user || ''; $('#cTz').value = c.tz || '';
  $('#cLang').value = c.lang || ''; $('#cTrans').checked = !!c.translate;
  $('#cTip').value = c.tip ?? defaultTip(c);
  $('#cAltTip').value = c.altTip ?? ALT_TIP;
  $('#cPlace').value = c.place || ''; $('#cSig').value = c.sig || ''; $('#cTags').value = c.tags || '';
  $('#cUser').placeholder = '可空（不影响「关于我」里的名字：' + userName() + '）';
  updateBookBtn();
}

/* ---------- 世界书 ---------- */
let editIdx = -1;
const openGroups = new Set();
function updateBookBtn() { $('#cBook').textContent = `📖 世界书 ${(draftBook || []).length} 条 ›`; }
const bookGroup = e => { const n = e.name || '', i = n.indexOf('·'); return i > 0 ? n.slice(0, i).trim() : ''; };
async function commitBook() {
  // 表单里还是同一个角色时，世界书改动直接存（不用再点角色的「保存」）
  if (CHAR && $('#cName').value.trim() === CHAR.name) { CHAR.book = draftBook; await saveChar(); }
  updateBookBtn();
}
function renderBook() {
  const bk = draftBook || [];
  $('#bkInfo').textContent = bk.length
    ? `${bk.length} 条 · 启用 ${bk.filter(e => e.enabled).length} · 常驻 ${bk.filter(e => e.constant).length}。最近几条消息里出现关键词时才放进提示词。`
    : '还没有条目，点右上「＋ 新加」。';
  const box = $('#bkList'); box.innerHTML = '';
  const groups = new Map();
  bk.forEach((e, i) => { const g = bookGroup(e); if (!groups.has(g)) groups.set(g, []); groups.get(g).push(i); });
  const fold = bk.length > 12 && groups.size > 1;
  for (const [g, idxs] of groups) {
    let host = box;
    if (fold) {
      const d = document.createElement('details'), s = document.createElement('summary');
      s.textContent = `${g || '未分组'}（${idxs.length}）`;
      d.open = openGroups.has(g);
      d.ontoggle = () => d.open ? openGroups.add(g) : openGroups.delete(g);
      d.append(s); box.append(d); host = d;
    }
    for (const i of idxs) host.append(bookRow(bk[i], i));
  }
}
function bookRow(e, i) {
  const r = document.createElement('div'); r.className = 'bkrow' + (e.enabled ? '' : ' off');
  const t = document.createElement('button'); t.className = 'bkmain';
  t.innerHTML = `<b>${esc(e.name || e.keys[0] || '（无名）')}</b><small>${e.constant ? '📌 常驻' : esc(e.keys.join('、'))}</small>`;
  t.onclick = () => openEntry(i);
  const sw = document.createElement('input'); sw.type = 'checkbox'; sw.checked = e.enabled; sw.title = '启用';
  sw.onchange = async () => { e.enabled = sw.checked; r.classList.toggle('off', !sw.checked); await commitBook(); };
  r.append(t, sw); return r;
}
function openEntry(i) {
  editIdx = i;
  const e = i >= 0 ? draftBook[i] : { name: '', keys: [], content: '', constant: false, enabled: true };
  $('#enName').value = e.name; $('#enKeys').value = e.keys.join(', '); $('#enContent').value = e.content;
  $('#enConst').checked = e.constant; $('#enOn').checked = e.enabled;
  $('#enDel').hidden = i < 0;
  $('#pEntry').hidden = false;
}
async function saveEntry() {
  const keys = $('#enKeys').value.split(/[,，、]/).map(s => s.trim()).filter(Boolean);
  const content = $('#enContent').value.trim(), constant = $('#enConst').checked;
  if (!content) { toast('内容不能空'); return; }
  if (!keys.length && !constant) { toast('写个关键词，或者勾「常驻」'); return; }
  const old = editIdx >= 0 ? draftBook[editIdx] : {};
  const e = Object.assign({}, old, { name: $('#enName').value.trim(), keys, content, constant, enabled: $('#enOn').checked, cs: !!old.cs });
  draftBook = draftBook || [];
  if (editIdx >= 0) draftBook[editIdx] = e; else draftBook.push(e);
  const g = bookGroup(e); if (g) openGroups.add(g);
  await commitBook(); $('#pEntry').hidden = true; renderBook();
}
async function delEntry() {
  if (editIdx < 0 || !confirm(`删除「${draftBook[editIdx].name || draftBook[editIdx].keys[0] || '这条'}」？`)) return;
  draftBook.splice(editIdx, 1);
  await commitBook(); $('#pEntry').hidden = true; renderBook();
}

/* ---------- 关于我 ---------- */
function fillAbout() {
  const a = PREFS.about;
  $('#aName').value = a.name; $('#aPersona').value = a.persona; $('#aTz').value = a.tz;
}
async function saveAbout() {
  const tz = $('#aTz').value.trim();
  if (tz && !tzOk(tz)) { toast('时区认不出：' + tz); return; }
  PREFS.about = { name: $('#aName').value.trim(), persona: $('#aPersona').value.trim(), tz };
  await savePrefs(); closePanels(); render(); toast('已保存');
}

/* ---------- 记忆 ---------- */
let memDraft = null;   // { text, ids }：整理出来、还没换上的
function fillMem() {
  $('#mText').value = PREFS.memory;
  const old = oldUnsummarized().length, done = MSGS.filter(m => m.sum).length;
  $('#mInfo').textContent = `已整理 ${done} 条 · 还没整理的旧聊天 ${old} 条（最近的 ${MSGS.length - histStart()} 条本来就会完整带上，不用整理）。` +
    `「整理记忆」只会写出新的几条、接在现有记忆后面，不会改动或删掉上面已有的；一次最多带 ${MEM_BATCH} 条，${isDemo() ? '现在是试玩，不联网' : '会花 token'}。`;
  $('#mPrevBox').hidden = !memDraft;
  if (memDraft) $('#mPrev').value = memDraft.text;
}
async function saveMemText() {
  PREFS.memory = $('#mText').value.trim(); await savePrefs(); header(); toast('记忆已保存');
}
async function summarize() {
  if (busy) return;
  const old = oldUnsummarized().slice(0, MEM_BATCH);
  if (!old.length) { toast('没有要整理的旧聊天'); return; }
  const c = charName(), u = userName();
  const day = m => { const d = new Date(m.ts); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hm(d)}`; };
  const log = old.map(m => `[${day(m)}] ${m.role === 'user' ? u : c}：${m.img ? '[图片] ' : ''}${m.text}`).join('\n');
  const cur = $('#mText').value.trim() || '（还没有）';
  const today = fmtFull(new Date());
  const messages = [
    { role: 'system', content: `你在帮「${c}」记下和${u}之间的长期记忆。今天是 ${today}；聊天记录里每条前面写着完整的年月日，写日期时照抄记录里的年份，不要自己猜。
读【现有记忆】和一段【较早的聊天】，只写出现有记忆里还没有的、新的重要事实（${u}的喜好、经历、约定、两人关系的变化、重要日期），不要重复、不要改写已有的条目。
用${c}的视角写：「我」= ${c}，「你」= ${u}，例如「你一开始并没有认出我是现役爱豆」。一条一行，不加编号或符号；不记闲聊细节；没有新东西就只输出「（无）」。只输出新条目本身。` },
    { role: 'user', content: `【现有记忆】\n${cur}\n\n【较早的聊天（${old.length} 条）】\n${log}` },
  ];
  busy = true; setBusy();
  const btn = $('#mSum'); btn.textContent = '整理中…'; btn.disabled = true;
  try {
    let text;
    if (isDemo()) {
      await new Promise(r => setTimeout(r, 600));
      text = `（试玩）整理了 ${old.length} 条旧聊天：${day(old[0])} 到 ${day(old[old.length - 1])}`;
    } else text = await callApi(messages, () => {}, false);
    text = text.replace(/<think>[\s\S]*?<\/think>/g, '').split('\n')
      .map(s => s.replace(/^\s*(?:[-*•·]|\d+[.、)）])\s*/, '').trim()).filter(s => s && !/^[（(]无[）)]$/.test(s)).join('\n');
    memDraft = { text, ids: old.map(m => m.id) };
    fillMem(); $('#mPrevBox').scrollIntoView({ behavior: 'smooth' });
  } catch (e) { toast('整理失败：' + e.message, 4000); }
  finally { busy = false; setBusy(); btn.textContent = '整理记忆'; btn.disabled = false; }
}
async function acceptMem() {
  if (!memDraft) return;
  const add = $('#mPrev').value.trim();
  const base = $('#mText').value.trim();
  PREFS.memory = [base, add].filter(Boolean).join('\n');   // 接在后面，不覆盖
  const ids = new Set(memDraft.ids);
  MSGS.forEach(m => { if (ids.has(m.id)) m.sum = true; });
  memDraft = null;
  await savePrefs(); await saveMsgs(); fillMem(); header(); toast(add ? '已接在记忆后面' : '没有新条目，这段算整理过了');
}
async function saveCharForm() {
  const name = $('#cName').value.trim();
  if (!name) { toast('名字不能空'); return; }
  const tz = $('#cTz').value.trim();
  if (tz && !/^[+-]?\d+(\.\d+)?$/.test(tz)) {
    try { new Intl.DateTimeFormat('en', { timeZone: tz }); } catch { toast('时区认不出：' + tz); return; }
  }
  const isNew = !CHAR;
  const oldName = CHAR?.name || '';
  const sameChar = !isNew && name === oldName;
  let cleared = false;
  if (!isNew && !sameChar && MSGS.length &&
      confirm(`换成了「${name}」。清空和「${oldName}」的旧聊天，从开场白重新开始？\n（想留着就点取消；建议先备份）`)) { MSGS = []; cleared = true; }
  if (!isNew && !sameChar && !cleared && PREFS.stickers?.byChar?.[oldName]?.length) {
    PREFS.stickers.byChar[name] = [...(PREFS.stickers.byChar[name] || []), ...PREFS.stickers.byChar[oldName]];
    delete PREFS.stickers.byChar[oldName];
    await savePrefs();
  }
  const keepAlt = (!isNew && !cleared) ? { posts: CHAR.posts, altName: CHAR.altName, altHandle: CHAR.altHandle, altBio: CHAR.altBio, altAva: CHAR.altAva, altSeen: CHAR.altSeen,
    moments: CHAR.moments, momentsSeen: CHAR.momentsSeen, momRule: CHAR.momRule, schedule: CHAR.schedule, schRule: CHAR.schRule } : {};
  CHAR = {
    ...keepAlt,
    name, remark: sameChar ? CHAR.remark || '' : '', avatar: draftAvatar, refImg: draftRefImg,
    persona: $('#cPersona').value, scenario: $('#cScenario').value,
    first: $('#cFirst').value, example: $('#cExample').value, user: $('#cUser').value.trim(), tz, book: draftBook || [],
    lang: $('#cLang').value.trim(), translate: $('#cTrans').checked,
    place: $('#cPlace').value.trim(), sig: $('#cSig').value.trim(), tags: $('#cTags').value.trim(),
    tip: (t => t === defaultTip({ lang: $('#cLang').value.trim(), translate: $('#cTrans').checked }) ? undefined : t)($('#cTip').value.trim()),
    altTip: (t => t === ALT_TIP ? undefined : t)($('#cAltTip').value.trim()),
  };
  await saveChar();
  if ((isNew || !MSGS.length) && CHAR.first.trim()) await addFirst();
  closePanels(); render();
}
async function addFirst() {
  const t0 = Date.now();
  let off = 0;
  if (CHAR.scenario && CHAR.scenario.trim()) {
    MSGS.push({ id: uid(), role: 'ai', text: '[场景] ' + sub(CHAR.scenario).trim(), ts: t0 + off++ });
  }
  sub(CHAR.first).split(/\n+/).map(s => s.trim()).filter(Boolean)
    .forEach(t => MSGS.push({ id: uid(), role: 'ai', text: t, ts: t0 + off++ }));
  await saveMsgs();
}
function fillPrompt() {
  if (!CHAR) { $('#pInfo').textContent = '还没有角色。'; $('#pBody').innerHTML = ''; return; }
  const p = buildPrompt();
  $('#pInfo').innerHTML = esc(`下一次发送会带上这些（共 ${p.messages.length} 段，看图${S.vision ? '开' : '关'}）。` +
    (lastPrompt ? ` 上一次真正发出是 ${hm(lastPrompt.at)}。` : '')) + '<br>' +
    esc(`【关于${userName()}】${p.about ? p.about + ' 字' : '空'} · 【记忆】${p.mem} 条 · 【相关设定】命中 ${p.hits} 条`) +
    (p.hits ? '：' + esc(p.hitNames.join('、')) : '');
  const body = $('#pBody'); body.innerHTML = '';
  for (const m of p.messages) {
    const d = document.createElement('div'); d.className = 'pmsg';
    const b = document.createElement('b'); b.textContent = m.role;
    const pre = document.createElement('pre');
    pre.textContent = typeof m.content === 'string' ? m.content
      : m.content.map(x => x.type === 'text' ? x.text : `[image_url：JPEG ${Math.round(x.image_url.url.length * 0.75 / 1024)} KB]`).join('\n');
    d.append(b, pre); body.append(d);
  }
}

/* ---------- 图片 / 角色卡 ---------- */
function shrinkImage(blob, max = 320, q = 0.86) {
  return new Promise((res, rej) => {
    const url = URL.createObjectURL(blob), img = new Image();
    img.onload = () => {
      const k = Math.min(1, max / Math.max(img.width, img.height));
      const cv = document.createElement('canvas');
      cv.width = Math.round(img.width * k); cv.height = Math.round(img.height * k);
      const g = cv.getContext('2d');
      g.fillStyle = '#fff'; g.fillRect(0, 0, cv.width, cv.height);   // 透明 PNG 转 JPEG 不变黑
      g.drawImage(img, 0, 0, cv.width, cv.height);
      URL.revokeObjectURL(url); res(cv.toDataURL('image/jpeg', q));
    };
    img.onerror = () => { URL.revokeObjectURL(url); rej(new Error('图片读不了（HEIC 的话请在相册里选「最兼容」）')); };
    img.src = url;
  });
}
async function addPhotos(files) {
  for (const f of files) {
    const img = await shrinkImage(f, 1280, 0.82);
    pending.push({ text: '', img });
  }
  renderPending();
  toast(`已放进待发，点 ↑ 发出去`);
}
/* PNG 卡：在 tEXt / iTXt 块里找 chara（v2）或 ccv3，base64 → UTF-8 → JSON */
function readPngCard(bytes) {
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  if (!sig.every((v, i) => bytes[i] === v)) throw new Error('不是 PNG');
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const latin = new TextDecoder('latin1'), utf8 = new TextDecoder('utf-8');
  const found = {};
  let p = 8;
  while (p + 8 <= bytes.length) {
    const len = dv.getUint32(p);
    const type = latin.decode(bytes.subarray(p + 4, p + 8));
    const data = bytes.subarray(p + 8, p + 8 + len);
    if (type === 'tEXt') {
      const z = data.indexOf(0);
      found[latin.decode(data.subarray(0, z)).toLowerCase()] = latin.decode(data.subarray(z + 1));
    } else if (type === 'iTXt') {
      const z = data.indexOf(0);
      const kw = latin.decode(data.subarray(0, z)).toLowerCase();
      if (data[z + 1] === 0) { // 未压缩
        let q = data.indexOf(0, z + 3); q = data.indexOf(0, q + 1);
        found[kw] = utf8.decode(data.subarray(q + 1));
      }
    } else if (type === 'IEND') break;
    p += 12 + len;
  }
  const raw = found.chara || found.ccv3;
  if (!raw) throw new Error('这张 PNG 里没有角色卡数据');
  const bin = atob(raw.trim());
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return JSON.parse(utf8.decode(arr));
}
function normBook(b) {
  if (!b || !b.entries) return [];
  const es = Array.isArray(b.entries) ? b.entries : Object.values(b.entries);
  return es.map(e => {
    let keys = e.keys ?? e.key ?? [];
    if (typeof keys === 'string') keys = keys.split(',');
    return {
      name: e.name || e.comment || '',
      keys: keys.map(k => String(k).trim()).filter(Boolean),
      content: e.content || '',
      constant: !!e.constant,
      enabled: e.enabled !== false && !e.disable,
      cs: !!e.case_sensitive,
    };
  }).filter(e => e.content && (e.constant || e.keys.length));
}
async function importCard(file) {
  let json, avatar = null;
  if (/\.png$/i.test(file.name) || file.type === 'image/png') {
    json = readPngCard(new Uint8Array(await file.arrayBuffer()));
    avatar = await shrinkImage(file).catch(() => null);
  } else {
    json = JSON.parse(await file.text());
  }
  const d = json.data && typeof json.data === 'object' ? json.data : json;  // v2/v3 在 data 里，v1 在顶层
  if (!d.name && !d.description && !d.first_mes) throw new Error('看不懂这个文件');
  const persona = [d.description, d.personality ? '性格：' + d.personality : ''].filter(Boolean).join('\n\n');
  fillChar({
    name: d.name || '', avatar: avatar || (typeof d.avatar === 'string' && d.avatar.startsWith('data:image') ? d.avatar : CHAR?.avatar),
    persona: [d.system_prompt, persona].filter(Boolean).join('\n\n'), scenario: d.scenario || '',
    first: d.first_mes || '', example: d.mes_example || '',
    user: $('#cUser').value || CHAR?.user || '', tz: $('#cTz').value || CHAR?.tz || '',
    lang: $('#cLang').value || CHAR?.lang || '', translate: $('#cTrans').checked,
    book: normBook(d.character_book),
  });
  toast('已读入，检查一下再点「保存」');
}

/* ---------- 备份 ---------- */
function backupJson() {
  const s = Object.assign({}, S); delete s.key; delete s.imgKey;
  return JSON.stringify({ app: 'chuanyin-phone', version: 3, exportedAt: new Date().toISOString(), settings: s, char: CHAR, msgs: MSGS, prefs: PREFS, alt: ALT });
}
async function exportAll() {
  const d = new Date();
  const name = `传音备份-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}.json`;
  const file = new File([backupJson()], name, { type: 'application/json' });
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent);
  if (ios && navigator.canShare?.({ files: [file] })) {
    // 不带 title：iOS 存到「文件」时会把 title 另存成一个「文本.txt」
    try { await navigator.share({ files: [file] }); return; } catch (e) { if (e.name === 'AbortError') return; }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}
async function importBackup(file, skipConfirm) {
  const j = JSON.parse(await file.text());
  if (j.app !== 'chuanyin-phone') throw new Error('不是传音的备份文件');
  if (!skipConfirm && !confirm(`用这份备份覆盖当前全部数据？\n（${j.char?.name || '无角色'}，${(j.msgs || []).length} 条消息）`)) return false;
  CHAR = j.char || null; MSGS = Array.isArray(j.msgs) ? j.msgs : [];
  PREFS = normPrefs(j.prefs); ALT = j.alt || null; await saveAlt();
  if (j.settings) { const key = S.key; S = Object.assign({}, DEFAULTS, j.settings, { key }); saveSettings(); applyTheme(); }
  await saveChar(); await saveMsgs(); await savePrefs();
  closePanels(); render(); toast('已恢复');
  return true;
}

/* ---------- 绑定 ---------- */
function pick(input, fn) {
  input.onchange = async () => {
    const fs = [...input.files]; input.value = '';
    if (!fs.length) return;
    try { await fn(input.multiple ? fs : fs[0]); } catch (e) { toast('失败：' + e.message, 3500); }
  };
  return () => input.click();
}
async function pickModel(forImg) {
  const base = ((forImg && $('#sImgBase').value.trim()) || $('#sBase').value.trim()).replace(/\/+$/, '');
  const key = (forImg && $('#sImgKey').value.trim()) || $('#sKey').value.trim();
  if (!base || !key) { toast('先填好 API 地址和 API Key'); return; }
  const btn = $(forImg ? '#sImgModelPick' : '#sModelPick');
  btn.disabled = true; btn.textContent = '获取中…';
  try {
    let ids = [];
    if (/generativelanguage\.googleapis\.com/i.test(base)) {
      const root = base.replace(/\/openai.*$/i, '').replace(/\/models.*$/i, '');
      const r = await fetch(`${root}/models?key=${encodeURIComponent(key)}`);
      if (!r.ok) throw new Error(r.status + ' ' + (await r.text()).slice(0, 120));
      const j = await r.json();
      ids = (j.models || []).map(m => String(m.name || '').replace(/^models\//, '')).filter(Boolean);
    } else {
      const url = base.replace(/\/chat\/completions$/, '') + '/models';
      const r = await fetch(url, { headers: { Authorization: 'Bearer ' + key } });
      if (!r.ok) throw new Error(r.status + ' ' + (await r.text()).slice(0, 120));
      const j = await r.json();
      ids = (j.data || j.models || []).map(m => typeof m === 'string' ? m : (m.id || m.name || '')).filter(Boolean);
    }
    ids = [...new Set(ids)].sort();
    if (forImg) ids.sort((a, b) => (/image|imagen|dall|flux|midjourney/i.test(b) ? 1 : 0) - (/image|imagen|dall|flux|midjourney/i.test(a) ? 1 : 0));
    if (!ids.length) { toast('这个地址没返回模型列表'); return; }
    const target = $(forImg ? '#sImgModel' : '#sModel');
    openSheet(ids.slice(0, 80).map(id => [id, () => { target.value = id; toast('已选 ' + id); }]),
      forImg ? `选画图模型（共 ${ids.length} 个）` : `选聊天模型（共 ${ids.length} 个）`);
  } catch (e) { toast('拉取模型失败：' + e.message, 4000); }
  finally { btn.disabled = false; btn.textContent = '选模型'; }
}
function bind() {
  $('#bSend').onclick = () => fire();
  $('#bRegen').onclick = regen;
  $('#input').addEventListener('input', autoGrow);
  $('#input').addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); stage(); }
  });
  $('#quoteX').onclick = () => setQuote(null);
  $('#tVoice').onclick = () => {
    const s = prompt('语音条几秒？', '8'); if (!s) return;
    const el = $('#input'); el.value = `[语音 ${parseInt(s, 10) || 8}"] ` + el.value; el.focus();
  };
  $('#tPay').onclick = () => {
    const a = prompt('转账金额', '52.0'); if (!a) return;
    const el = $('#input'); el.value = `[转账 ${a}] ` + (el.value || '转账'); el.focus();
  };
  $('#tPlus').onclick = () => togglePanel();
  document.querySelectorAll('#toolPanel .tgrid button').forEach(b => b.addEventListener('click', () => togglePanel(false)));
  $('#tImg').onclick = pick($('#imgFile'), addPhotos);
  $('#alAdd').onclick = pick($('#alFile'), addAlbum);
  $('#altEdit').onclick = editAltProfile;
  $('#altAvBtn').onclick = pick($('#altAvFile'), async f => { if (!CHAR) return; CHAR.altAva = await shrinkImage(f); await saveChar(); renderAlt(); });
  $('#avThem').onclick = () => { if (CHAR) openPanel('pSpace'); };
  document.querySelectorAll('#pSpace .spSeg button').forEach(b => b.onclick = () => { spTab = b.dataset.tab; renderSpace(); });
  $('#spAct').onclick = () => { if (spTab === 'moments') genMoment(); else if (spTab === 'schedule') genSchedule(); };
  $('#tStk').onclick = stickerPicker;
  document.querySelectorAll('#pStk .seg button').forEach(b => b.onclick = () => { stkLib = b.dataset.lib; renderStk(); });
  $('#stkImport').onclick = async () => { const t = $('#stkPaste').value; if (!t.trim()) return; await importStkText(t); $('#stkPaste').value = ''; };
  $('#stkFileBtn').onclick = pick($('#stkFile'), async f => importStkText(await f.text()));
  $('#stkImgBtn').onclick = pick($('#stkImg'), addStkImages);
  $('#tMusic').onclick = () => {
    const clean = x => (x || '').replace(/[[\]]/g, '').trim();
    const song = clean(prompt('分享哪首歌？歌名：', '')); if (!song) return;
    const artist = clean(prompt('歌手（可空）：', '') || '');
    pending.push({ text: `[音乐 ${song}${artist ? ' - ' + artist : ''}]` }); renderPending();
    toast('已放进待发，点 ↑ 发出去');
  };
  $('#hName').onclick = async () => {
    if (!CHAR) return;
    const v = prompt('给 TA 写个备注（空着 = 用原名）', CHAR.remark || '');
    if (v === null) return;
    CHAR.remark = v.trim(); await saveChar(); render();
  };
  $('#bMenu').onclick = $('#bMenu2').onclick = () => { $('#menu').hidden = false; $('#shade').hidden = false; };
  $('#scroller').addEventListener('scroll', onScroll, { passive: true });
  $('#shade').onclick = closeSheets;
  $('#menu [data-close]').onclick = closeSheets;
  document.querySelectorAll('[data-open]').forEach(b => b.onclick = () => openPanel(b.dataset.open));
  const acts = {
    meAva: pick($('#meAvFile'), async f => { PREFS.meAva = await shrinkImage(f); await savePrefs(); render(); }),
    bg: () => {
      if (PREFS.bg && confirm('去掉现在的聊天背景？（取消 = 换一张）')) { PREFS.bg = null; savePrefs(); header(); return; }
      $('#bgFile').click();
    },
    theme: () => { const dark = $('#mTheme').textContent === '深色手机'; S.theme = dark ? 'dark' : 'light'; saveSettings(); applyTheme(); },
    cover: () => {
      if (PREFS.cover && confirm('换回默认封面？（取消 = 换一张）')) { PREFS.cover = null; savePrefs(); header(); return; }
      $('#coverFile').click();
    },
    coverPos: openCrop,
    find: findByTime,
    tokens: tokenSheet,
  };
  pick($('#coverFile'), async f => { PREFS.cover = await shrinkImage(f, 1400, 0.85); PREFS.coverPos = null; await savePrefs(); header(); openCrop(); });
  bindCrop();
  $('#sVoiceTry').onclick = () => {
    const v = pickVoice($('#sVoice').value);
    if (!v) { toast('没有可用的声音'); return; }
    speak(SAMPLE[langCode().slice(0, 2).toLowerCase()] || CHAR?.name || '你好', $('#sVoice').value);
  };
  pick($('#bgFile'), async f => { PREFS.bg = await shrinkImage(f, 1200, 0.8); await savePrefs(); header(); });
  document.querySelectorAll('[data-act]').forEach(b => b.onclick = () => { closeSheets(); acts[b.dataset.act](); });
  $('#viewer').onclick = () => $('#viewer').hidden = true;
  document.querySelectorAll('.panel .back').forEach(b => b.onclick = closePanels);
  $('#sTemp').oninput = e => $('#sTempOut').textContent = e.target.value;
  $('#sModelPick').onclick = () => pickModel(false);
  $('#sImgModelPick').onclick = () => pickModel(true);
  $('#sSave').onclick = saveSettingsForm;
  $('#cSave').onclick = saveCharForm;
  $('#cImport').onclick = pick($('#cFile'), importCard);
  $('#cAvBtn').onclick = pick($('#cAvFile'), async f => { draftAvatar = await shrinkImage(f); $('#cAvPrev').src = draftAvatar; });
  $('#cRefBtn').onclick = pick($('#cRefFile'), async f => { draftRefImg = await shrinkImage(f, 1024, 0.86); $('#cRefPrev').src = draftRefImg; $('#cRefDel').hidden = false; });
  $('#cRefDel').onclick = () => { draftRefImg = null; $('#cRefPrev').removeAttribute('src'); $('#cRefDel').hidden = true; };
  $('#cClear').onclick = async () => {
    if (!confirm('清空和 TA 的全部聊天记录？（不能撤销，建议先备份）')) return;
    MSGS = []; ALT = null; saveAlt(); if (CHAR?.first?.trim()) await addFirst(); else await saveMsgs();
    closePanels(); render();
  };
  $('#cBook').onclick = () => { renderBook(); $('#pBook').hidden = false; };
  $('#bkBack').onclick = () => $('#pBook').hidden = true;
  $('#bkAdd').onclick = () => openEntry(-1);
  $('#enBack').onclick = () => $('#pEntry').hidden = true;
  $('#enSave').onclick = saveEntry;
  $('#enDel').onclick = delEntry;
  $('#aSave').onclick = saveAbout;
  $('#mSave').onclick = saveMemText;
  $('#mSum').onclick = summarize;
  $('#mAccept').onclick = acceptMem;
  $('#mDrop').onclick = () => { memDraft = null; fillMem(); };
  $('#memTip').onclick = () => openPanel('pMem');
  $('#bExport').onclick = exportAll;
  $('#bImport').onclick = pick($('#bFile'), importBackup);
  setInterval(header, 60e3);
}

async function boot() {
  bind(); applyTheme();
  if ('speechSynthesis' in window) speechSynthesis.addEventListener?.('voiceschanged', () => { if (!$('#pSettings').hidden) fillVoices(); if (CHAR?.lang && !busy) render(); });
  try {
    CHAR = (await kvGet('char')) || null;
    MSGS = (await kvGet('msgs')) || [];
    PREFS = normPrefs(await kvGet('prefs'));
    ALT = (await kvGet('alt')) || null;
  } catch (e) { toast('本地数据库打不开：' + e.message, 5000); }
  render();
  checkAway();
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkAway(); });
  if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});
  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
}
boot();
