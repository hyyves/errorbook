// 错题本全栈后端：Node 内置 http + node:sqlite，零外部依赖
// 密钥只在服务端（环境变量），前端不持有 Key；AI 变式走服务端代理。
// 云平台（Render/ Railway 等）适配：ACCESS_TOKEN 口令、DB 路径可配置、空库自动种子导入。
const http = require('http');
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const PORT = process.env.PORT || 8080;
const HOST = process.env.HOST || '0.0.0.0';
const WEB_DIR = path.join(__dirname, 'public');
// 数据库路径：云平台持久卷用 DB_PATH 指定（如 /data/errorbook.db），缺省用本地 data/
// Serverless（Netlify/Vercel）只有 /tmp 可写，自动退到临时目录（重启即清空，仅供演示）
const IS_SERVERLESS = !!(process.env.NETLIFY || process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME);
const DEFAULT_DB = IS_SERVERLESS
  ? path.join(require('os').tmpdir(), 'errorbook.db')
  : path.join(__dirname, 'data', 'errorbook.db');
const DB_PATH = process.env.DB_PATH || DEFAULT_DB;
// 访问口令：设置 ACCESS_TOKEN 后，所有 /api 与页面都需口令（登录页输入，存 localStorage）。
// 不设置则不校验（仅本机/内网自用）。
const ACCESS_TOKEN = (process.env.ACCESS_TOKEN || '').trim();

// 零依赖读取同目录 .env（不覆盖已存在的真实环境变量）
(function loadDotEnv(){
  try {
    const fp = path.join(__dirname, '.env');
    if (!fs.existsSync(fp)) return;
    for (const line of fs.readFileSync(fp, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
      if (!m) continue;
      let v = m[2].trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
      if (!(m[1] in process.env)) process.env[m[1]] = v;
    }
  } catch (e) { console.warn('.env 读取失败:', e.message); }
})();

// 确保 DB 所在目录存在（云平台持久卷可能未建目录）
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
const db = new DatabaseSync(DB_PATH);

// ---------- 建表 ----------
db.exec(`
CREATE TABLE IF NOT EXISTS questions (
  id TEXT PRIMARY KEY, uid TEXT NOT NULL DEFAULT 'local',
  subject TEXT, chapter TEXT, qtype TEXT, stem TEXT, answer TEXT,
  steps TEXT, wrong TEXT, errorReason TEXT, methods TEXT, knowledge TEXT,
  variants TEXT, note TEXT, difficulty TEXT,
  must INTEGER DEFAULT 0, often INTEGER DEFAULT 0, source TEXT,
  "order" INTEGER DEFAULT 0, mastery INTEGER DEFAULT 0, stage INTEGER DEFAULT 0,
  nextReview TEXT, reviews TEXT, image TEXT, createdAt TEXT, updatedAt TEXT,
  deleted INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS cards (
  id TEXT PRIMARY KEY, uid TEXT NOT NULL DEFAULT 'local',
  subject TEXT, chapter TEXT, front TEXT, back TEXT,
  mastered INTEGER DEFAULT 0, must INTEGER DEFAULT 0, often INTEGER DEFAULT 0,
  difficulty TEXT, "order" INTEGER DEFAULT 0, updatedAt TEXT, deleted INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS practice_logs (
  id TEXT PRIMARY KEY, uid TEXT NOT NULL DEFAULT 'local',
  date TEXT, subject TEXT, total INTEGER, right INTEGER, wrong INTEGER,
  paperIds TEXT, createdAt TEXT
);
`);

// ---------- 空库自动种子导入（云平台冷启动/持久卷重置后）----------
function seedIfEmpty() {
  try {
    const cnt = db.prepare('SELECT COUNT(*) c FROM questions').get().c;
    if (cnt > 0) return;
    const qf = path.join(__dirname, 'seed', 'questions.json');
    const cf = path.join(__dirname, 'seed', 'cards.json');
    if (!fs.existsSync(qf)) return;
    const qs = JSON.parse(fs.readFileSync(qf, 'utf8'));
    const cs = fs.existsSync(cf) ? JSON.parse(fs.readFileSync(cf, 'utf8')) : [];
    const now = new Date().toISOString();
    const insQ = db.prepare(`INSERT OR REPLACE INTO questions
      (id,uid,subject,chapter,qtype,stem,answer,steps,wrong,errorReason,methods,knowledge,variants,note,difficulty,must,often,source,"order",mastery,stage,nextReview,reviews,image,createdAt,updatedAt,deleted)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0)`);
    for (const q of qs) {
      insQ.run(q.id, 'local', q.subject || 'math', q.chapter || '', q.qtype || '',
        q.stem || '', q.answer || '', JSON.stringify(q.steps || []), q.wrong || '',
        q.errorReason || '', JSON.stringify(q.methods || []), JSON.stringify(q.knowledge || []),
        JSON.stringify(q.variants || []), q.note || '', q.difficulty || 'mid',
        q.must ? 1 : 0, q.often ? 1 : 0, q.source || '', q.order || 0,
        q.mastery || 0, q.stage || 0, q.nextReview || '', JSON.stringify(q.reviews || []),
        q.image || null, q.createdAt || now, now);
    }
    const insC = db.prepare(`INSERT OR REPLACE INTO cards
      (id,uid,subject,chapter,front,back,mastered,must,often,difficulty,"order",updatedAt,deleted)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,0)`);
    for (const c of cs) {
      insC.run(c.id, 'local', c.subject || '', c.chapter || '', c.front || '', c.back || '',
        c.mastered ? 1 : 0, c.must ? 1 : 0, c.often ? 1 : 0, c.difficulty || '',
        c.order || 0, now);
    }
    console.log(`种子导入：题 ${qs.length}、卡 ${cs.length}`);
  } catch (e) { console.warn('种子导入失败:', e.message); }
}
seedIfEmpty();

// ---------- AI 服务端配置（密钥来自环境变量，绝不返回给前端）----------
const AI = {
  baseUrl: process.env.AI_BASE_URL || '',
  apiKey: process.env.AI_API_KEY || '',
  model: process.env.AI_MODEL || '',
};

function json(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type,Authorization' });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let d = '';
    req.on('data', c => { d += c; if (d.length > 4e6) { reject(new Error('body too large')); req.destroy(); } });
    req.on('end', () => { try { resolve(d ? JSON.parse(d) : {}); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}

// ---------- 访问口令校验 ----------
function checkAuth(req) {
  if (!ACCESS_TOKEN) return true; // 未设口令不校验
  const h = req.headers['authorization'] || '';
  const bearer = h.startsWith('Bearer ') ? h.slice(7) : '';
  const q = new URL(req.url, 'http://x').searchParams.get('token') || '';
  return bearer === ACCESS_TOKEN || q === ACCESS_TOKEN;
}

// ---------- 同步：全量拉取 ----------
function getQuestions(uid) {
  const rows = db.prepare('SELECT * FROM questions WHERE uid=? AND deleted=0').all(uid || 'local');
  return rows.map(r => ({
    ...r,
    must: !!r.must, often: !!r.often, mastered: undefined,
    steps: safeParse(r.steps, []), methods: safeParse(r.methods, []),
    knowledge: safeParse(r.knowledge, []), variants: safeParse(r.variants, []),
    reviews: safeParse(r.reviews, []),
  }));
}
function getCards(uid) {
  const rows = db.prepare('SELECT * FROM cards WHERE uid=? AND deleted=0').all(uid || 'local');
  return rows.map(r => ({ ...r, mastered: !!r.mastered, must: !!r.must, often: !!r.often }));
}
function safeParse(s, fb) { try { return JSON.parse(s); } catch { return fb; } }

// ---------- 同步：批量 upsert ----------
function upsertQuestions(uid, list) {
  const ins = db.prepare(`INSERT OR REPLACE INTO questions
  (id,uid,subject,chapter,qtype,stem,answer,steps,wrong,errorReason,methods,knowledge,variants,note,difficulty,must,often,source,"order",mastery,stage,nextReview,reviews,image,createdAt,updatedAt,deleted)
  VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  let n = 0;
  for (const q of list || []) {
    if (!q || !q.id) continue;
    ins.run(q.id, uid, q.subject || '', q.chapter || '', q.qtype || '',
      q.stem || '', q.answer || '',
      JSON.stringify(q.steps || []), q.wrong || '', q.errorReason || '',
      JSON.stringify(q.methods || []), JSON.stringify(q.knowledge || []),
      JSON.stringify(q.variants || []), q.note || '', q.difficulty || 'mid',
      q.must ? 1 : 0, q.often ? 1 : 0, q.source || '', q.order || 0,
      q.mastery || 0, q.stage || 0, q.nextReview || '', JSON.stringify(q.reviews || []),
      q.image || null, q.createdAt || new Date().toISOString(),
      new Date().toISOString(), q.deleted ? 1 : 0);
    n++;
  }
  return n;
}
function upsertCards(uid, list) {
  const ins = db.prepare(`INSERT OR REPLACE INTO cards
  (id,uid,subject,chapter,front,back,mastered,must,often,difficulty,"order",updatedAt,deleted)
  VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  let n = 0;
  for (const c of list || []) {
    if (!c || !c.id) continue;
    ins.run(c.id, uid, c.subject || '', c.chapter || '', c.front || '', c.back || '',
      c.mastered ? 1 : 0, c.must ? 1 : 0, c.often ? 1 : 0, c.difficulty || '', c.order || 0,
      new Date().toISOString(), c.deleted ? 1 : 0);
    n++;
  }
  return n;
}

// ---------- AI 代理：服务端持有 Key，调用 OpenAI 兼容接口 ----------
async function aiChat(messages, maxTokens) {
  if (!AI.apiKey || !AI.baseUrl || !AI.model) {
    throw new Error('服务端未配置 AI 环境变量（AI_BASE_URL / AI_API_KEY / AI_MODEL）');
  }
  const url = AI.baseUrl.replace(/\/+$/, '') + '/chat/completions';
  const body = JSON.stringify({ model: AI.model, messages, temperature: 0.7, max_tokens: maxTokens || 3000 });
  let lastErr = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    const ctrl = new AbortController();
    const tm = setTimeout(() => ctrl.abort(), 90000);
    try {
      const resp = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + AI.apiKey },
        body, signal: ctrl.signal,
      });
      clearTimeout(tm);
      if (resp.ok) {
        const data = await resp.json();
        return (data?.choices?.[0]?.message?.content) || '';
      }
      const t = await resp.text().catch(() => '');
      lastErr = new Error('AI 厂商返回 HTTP ' + resp.status + (resp.status === 401 || resp.status === 403 ? '（API Key 无效、过期或无权限，请检查 AI_API_KEY）' : resp.status === 404 ? '（接口地址或模型名/接入点 ID 不正确，请检查 AI_BASE_URL、AI_MODEL）' : resp.status === 429 ? '（触发限流或免费额度不足，请稍后再试或更换模型/平台）' : '') + '：' + t.slice(0, 200));
      if ([429, 500, 502, 503, 504].includes(resp.status) && attempt < 2) { await new Promise(r => setTimeout(r, 1200 * (attempt + 1))); continue; }
      throw lastErr;
    } catch (e) {
      clearTimeout(tm);
      lastErr = e;
      if (attempt < 2 && /abort|network|fetch|reset|termination/i.test(String(e && e.message))) { await new Promise(r => setTimeout(r, 1200 * (attempt + 1))); continue; }
      throw e;
    }
  }
  throw lastErr || new Error('AI 调用失败');
}

const SYS_PROMPT = `你是大学学习出题助手。根据用户给出的一道错题，生成 3 道同考点、同题型、难度相近的变式练习题，供学生巩固。
严格只输出一个 JSON 数组，不要输出任何解释、markdown 代码块或多余文字。每项字段：
{
  "stem": "题目题干。数学公式一律用纯文本表示：分式写成 (分子)/(分母)，极限写成 lim(x→0)，上下标用 ^ 和 _，例如 lim(x→0) (sin 3x)/x；不要使用 LaTeX 反斜杠命令（不要出现 \\frac、\\lim、\\to 等），避免 JSON 转义错误。",
  "answer": "参考答案（同样用纯文本公式）",
  "steps": ["分步解析1","分步解析2"],
  "knowledge": ["相关知识点"],
  "difficulty": "basic|mid|hard"
}
JSON 字符串中不要出现未转义的反斜杠；内容仅供参考，请学生对照教材核对。`;

// ---------- 路由 ----------
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (req.method === 'OPTIONS') return json(res, 200, {});

  try {
    // 口令校验：除健康检查、登录接口与登录页外，受 ACCESS_TOKEN 保护
    if (ACCESS_TOKEN && url.pathname !== '/api/health' && url.pathname !== '/api/login' && url.pathname !== '/login' && !checkAuth(req)) {
      // 页面请求返回登录页；API 返回 401
      if (url.pathname.startsWith('/api/')) return json(res, 401, { error: 'unauthorized' });
      return serveLogin(res);
    }

    // 健康检查（不校验口令，便于平台探活）
    if (url.pathname === '/api/health') return json(res, 200, { ok: true, ai: !!(AI.apiKey && AI.baseUrl && AI.model), auth: !!ACCESS_TOKEN });

    // 登录校验接口
    if (url.pathname === '/api/login' && req.method === 'POST') {
      const body = await readBody(req);
      if (!ACCESS_TOKEN || body.token === ACCESS_TOKEN) return json(res, 200, { ok: true });
      return json(res, 401, { error: '口令错误' });
    }

    // 拉取全量数据
    if (url.pathname === '/api/sync/pull' && req.method === 'GET') {
      const uid = url.searchParams.get('uid') || 'local';
      return json(res, 200, { questions: getQuestions(uid), cards: getCards(uid), ts: Date.now() });
    }

    // 推送本地变更
    if (url.pathname === '/api/sync/push' && req.method === 'POST') {
      const body = await readBody(req);
      const uid = body.uid || 'local';
      const qn = upsertQuestions(uid, body.questions);
      const cn = upsertCards(uid, body.cards);
      return json(res, 200, { ok: true, pushed: { questions: qn, cards: cn } });
    }

    // AI 变式代理（密钥在服务端）
    if (url.pathname === '/api/ai/variants' && req.method === 'POST') {
      const body = await readBody(req);
      const q = body.question || {};
      const user = `原题：【${q.subject || ''}/${q.chapter || ''}】${q.stem || ''}\n答案：${q.answer || ''}\n原解析：${JSON.stringify(q.steps || []).slice(0, 1500)}`;
      const content = await aiChat([
        { role: 'system', content: SYS_PROMPT },
        { role: 'user', content: user },
      ], 3000);
      let arr = [];
      let t = String(content || '').trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
      const start = t.indexOf('[');
      if (start >= 0) {
        let depth = 0, end = -1, inStr = false, esc = false;
        for (let i = start; i < t.length; i++) {
          const ch = t[i];
          if (inStr) { if (esc) esc = false; else if (ch === '\\') esc = true; else if (ch === '"') inStr = false; continue; }
          if (ch === '"') inStr = true;
          else if (ch === '[') depth++;
          else if (ch === ']') { depth--; if (depth === 0) { end = i; break; } }
        }
        if (end > start) t = t.slice(start, end + 1);
      }
      const fixEscapes = s => {
        let out = '', inStr = false;
        for (let i = 0; i < s.length; i++) {
          const c = s[i];
          if (!inStr) { out += c; if (c === '"') inStr = true; continue; }
          if (c === '"') { out += c; inStr = false; continue; }
          if (c === '\\') {
            const n = s[i + 1];
            const validSimple = n === '"' || n === '\\' || n === '/';
            const validU = n === 'u' && /^[0-9a-fA-F]{4}/.test(s.slice(i + 2, i + 6));
            if (validSimple) { out += c + n; i++; }
            else if (validU) { out += c + s.slice(i + 1, i + 6); i += 5; }
            else { out += '\\\\'; }
          } else out += c;
        }
        return out;
      };
      const tryParse = str => { try { return JSON.parse(str); } catch { return null; } };
      let parsed = tryParse(t);
      if (!parsed) parsed = tryParse(fixEscapes(t));
      if (Array.isArray(parsed)) arr = parsed;
      if (!arr.length) {
        const fixed = fixEscapes(t);
        arr = [...fixed.matchAll(/\{[\s\S]*?\}/g)].map(m => tryParse(m[0])).filter(Boolean);
      }
      return json(res, 200, { ok: true, variants: arr, raw: content });
    }

    // 静态前端
    if (req.method === 'GET') {
      let p = url.pathname === '/' ? '/index.html' : url.pathname;
      const fp = path.join(WEB_DIR, path.normalize(p).replace(/^(\.\.[/\\])+/, ''));
      if (fs.existsSync(fp) && fs.statSync(fp).isFile()) {
        const ext = path.extname(fp).toLowerCase();
        const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml' }[ext] || 'application/octet-stream';
        res.writeHead(200, { 'Content-Type': mime });
        return fs.createReadStream(fp).pipe(res);
      }
    }
    json(res, 404, { error: 'not found' });
  } catch (e) {
    json(res, 500, { error: e.message });
  }
});

// 简易登录页（设置 ACCESS_TOKEN 后未登录访问时返回）
function serveLogin(res) {
  const html = `<!doctype html><html lang="zh"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>登录 · 错题本</title>
<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#eef3fb;font-family:system-ui,-apple-system,"PingFang SC",sans-serif}
.box{background:#fff;padding:28px;border-radius:16px;box-shadow:0 8px 30px rgba(40,80,160,.12);width:min(92vw,360px)}
h2{margin:0 0 6px;color:#2b5cb8;font-size:20px}p{color:#666;font-size:14px;margin:0 0 16px}
input{width:100%;box-sizing:border-box;padding:12px;border:1.5px solid #d6e0f0;border-radius:10px;font-size:16px}
button{width:100%;margin-top:14px;padding:12px;border:0;border-radius:10px;background:#2b5cb8;color:#fff;font-size:16px;font-weight:700;cursor:pointer}
.err{color:#c0392b;font-size:13px;margin-top:10px;min-height:18px}</style></head>
<body><div class="box"><h2>📒 错题本</h2><p>请输入访问口令进入</p>
<form id="f"><input id="t" type="password" placeholder="访问口令" autofocus><button type="submit">进入</button><div class="err" id="e"></div></form></div>
<script>
const KEY='eb_token';
document.getElementById('f').onsubmit=async(ev)=>{ev.preventDefault();const v=document.getElementById('t').value.trim();
const e=document.getElementById('e');
try{const r=await fetch('/api/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token:v})});
if(r.ok){localStorage.setItem(KEY,v);location.href='/';}else{e.textContent='口令错误，请重试';}}catch(x){e.textContent='网络错误，请重试';}};
</script></body></html>`;
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(html);
}

// 请求处理器：本地/常驻平台自行监听；Serverless 平台（Vercel）直接调用导出的 handler
const handler = server.listeners('request')[0];

if (require.main === module) {
  server.listen(PORT, HOST, () => console.log(`错题本后端运行: http://${HOST}:${PORT}  (AI ${AI.apiKey ? '已配置' : '未配置'}${ACCESS_TOKEN ? '，口令已启用' : ''})`));
}

module.exports = handler;
module.exports.handler = handler;
