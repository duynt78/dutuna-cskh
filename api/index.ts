/**
 * DUTUNA-CSKH V2.1 API — Vercel Function.
 *
 * Ported from the Cloudflare Worker (src/index.ts). Routes, auth and agent logic are
 * unchanged; only the database layer moved from Cloudflare D1 (SQLite) to Postgres
 * (Neon, via DATABASE_URL). vercel.json rewrites every /api/* request to this function.
 */
import { neon } from "@neondatabase/serverless";

type Row = Record<string, any>;
type QueryFn = (text: string, params: unknown[]) => Promise<Row[]>;

interface Env {
  ADMIN_TOKEN?: string;
  GEMINI_API_KEY?: string;
  GEMINI_MODEL?: string;
  DEEPSEEK_API_KEY?: string;
  XAI_API_KEY?: string;
  GEMINI_FREE_TIER_CONFIRMED?: string;
  AI_ALLOW_BILLABLE?: string;
  DAILY_AI_BUDGET_USD?: string;
}

/** Minimal D1-shaped wrapper over Postgres so the original route code stays the same. */
class Statement {
  private args: unknown[] = [];
  constructor(private query: QueryFn, private sql: string) {}
  bind(...args: unknown[]) {
    this.args = args;
    return this;
  }
  private text() {
    let i = 0;
    return this.sql.replace(/\?/g, () => `$${++i}`);
  }
  async all() {
    return { results: await this.query(this.text(), this.args) };
  }
  async first<T = Row>(): Promise<T | null> {
    const rows = await this.query(this.text(), this.args);
    return (rows[0] as T) ?? null;
  }
  async run() {
    await this.query(this.text(), this.args);
    return { success: true };
  }
}
class Database {
  constructor(private query: QueryFn) {}
  prepare(sql: string) {
    return new Statement(this.query, sql);
  }
}

let cachedDb: Database | null = null;
function getDb(): Database {
  const testQuery = (globalThis as { __CSKH_TEST_QUERY__?: QueryFn }).__CSKH_TEST_QUERY__;
  if (testQuery) return new Database(testQuery);
  if (cachedDb) return cachedDb;
  const url = process.env.DATABASE_URL?.trim();
  if (!url) throw new Error("DATABASE_URL is not set. Connect a Neon/Postgres database to this Vercel project.");
  const sql = neon(url);
  cachedDb = new Database((text, params) => sql.query(text, params) as Promise<Row[]>);
  return cachedDb;
}

function readEnv(): Env {
  const e = process.env;
  return {
    ADMIN_TOKEN: e.ADMIN_TOKEN,
    GEMINI_API_KEY: e.GEMINI_API_KEY,
    GEMINI_MODEL: e.GEMINI_MODEL,
    DEEPSEEK_API_KEY: e.DEEPSEEK_API_KEY,
    XAI_API_KEY: e.XAI_API_KEY,
    GEMINI_FREE_TIER_CONFIRMED: e.GEMINI_FREE_TIER_CONFIRMED,
    AI_ALLOW_BILLABLE: e.AI_ALLOW_BILLABLE,
    DAILY_AI_BUDGET_USD: e.DAILY_AI_BUDGET_USD,
  };
}

const cors = { "Access-Control-Allow-Methods": "GET,POST,PATCH,OPTIONS", "Access-Control-Allow-Headers": "Content-Type,Authorization", "Vary": "Origin" };
const json = (data: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(data), { status, headers: { ...cors, ...headers, "Content-Type": "application/json; charset=utf-8" } });
const now = () => new Date().toISOString();
const id = () => crypto.randomUUID();
const AGENTS: Record<string, { name: string; system: string; next: string[] }> = {
  inbox: { name: "Inbox Agent", system: "Bạn là Inbox Agent của DUTUNA. Phân loại ý định, tóm tắt và soạn phản hồi lịch sự. Chỉ tạo bản nháp, không tuyên bố đã gửi.", next: ["crm", "sales"] },
  sales: { name: "Sales Agent", system: "Bạn là Sales Agent. Đánh giá nhu cầu, lead, đề xuất bước bán hàng phù hợp. Không tự cam kết giá/khuyến mại không có trong dữ liệu.", next: ["crm", "marketing"] },
  marketing: { name: "Marketing Agent", system: "Bạn là Marketing Agent. Đề xuất phân khúc, chiến dịch và nội dung có trách nhiệm. Không tự chạy quảng cáo hay gửi hàng loạt.", next: ["content", "analytics"] },
  crm: { name: "CRM Agent", system: "Bạn là CRM Agent. Chuẩn hóa hồ sơ, tóm tắt lịch sử, gợi ý nhãn và bước chăm sóc. Không tự ghi đè dữ liệu khách hàng.", next: ["inbox", "sales"] },
  content: { name: "Content Agent", system: "Bạn là Content Agent. Viết nội dung gốc, phù hợp kênh, có CTA vừa phải. Đánh dấu nội dung là bản nháp.", next: ["marketing", "analytics"] },
  analytics: { name: "Analytics Agent", system: "Bạn là Analytics Agent. Phân tích số liệu được cung cấp, nêu giới hạn dữ liệu, không bịa KPI.", next: ["marketing", "workflow"] },
  workflow: { name: "Workflow Agent", system: "Bạn là Workflow Agent. Lập kế hoạch tác vụ, chia nhỏ và điều phối các agent. Mọi hành động bên ngoài phải qua approval.", next: ["inbox", "sales", "marketing", "crm", "content", "analytics"] },
};
function safeEqual(a: string, b: string) {
  const aa = new TextEncoder().encode(a), bb = new TextEncoder().encode(b);
  if (aa.length !== bb.length) return false;
  let v = 0;
  for (let i = 0; i < aa.length; i++) v |= aa[i] ^ bb[i];
  return v === 0;
}
async function body(req: Request) {
  try {
    return (await req.json()) as Record<string, any>;
  } catch {
    return {};
  }
}
async function rows(db: Database, sql: string, ...args: any[]) {
  return (await db.prepare(sql).bind(...args).all()).results as any[];
}

/** API path without the /api prefix. vercel.json may pass it as ?path=… on rewrite. */
function apiPath(url: URL) {
  const fromQuery = url.searchParams.get("path");
  if (fromQuery !== null) {
    url.searchParams.delete("path");
    return "/" + fromQuery.replace(/^\/+/, "");
  }
  return url.pathname.replace(/^\/api/, "") || "/";
}

async function run(env: Env, req: Request) {
  const url = new URL(req.url), p = apiPath(url), method = req.method;
  const origin = req.headers.get("Origin");
  const sameOrigin = !origin || origin === url.origin;
  const responseCors = sameOrigin ? { ...cors, ...(origin ? { "Access-Control-Allow-Origin": origin } : {}) } : { "Vary": "Origin" };
  if (method === "OPTIONS") return new Response(null, { status: sameOrigin ? 204 : 403, headers: responseCors });
  if (p === "/health") return json({ ok: true, service: "dutuna-cskh-v2.1", time: now() });
  const auth = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  if (!env.ADMIN_TOKEN || !safeEqual(auth, env.ADMIN_TOKEN)) return json({ error: "Unauthorized. Configure ADMIN_TOKEN and sign in." }, 401);
  const db = getDb();
  if (p === "/auth/check") return json({ ok: true });
  if (p === "/dashboard" && method === "GET") {
    const [c, v, t, a] = await Promise.all([
      db.prepare("SELECT COUNT(*)::int AS n FROM customers").first<any>(),
      db.prepare("SELECT COUNT(*)::int AS n FROM conversations").first<any>(),
      db.prepare("SELECT COUNT(*)::int AS n FROM agent_tasks").first<any>(),
      db.prepare("SELECT COUNT(*)::int AS n FROM approvals WHERE status='pending'").first<any>(),
    ]);
    return json({ customers: c?.n || 0, conversations: v?.n || 0, tasks: t?.n || 0, pending_approvals: a?.n || 0, activity: await rows(db, "SELECT title,detail,created_at FROM activity ORDER BY created_at DESC LIMIT 8") });
  }
  if (p === "/customers" && method === "GET") {
    const q = "%" + (url.searchParams.get("q") || "") + "%";
    return json({ items: await rows(db, "SELECT * FROM customers WHERE name ILIKE ? OR email ILIKE ? OR phone ILIKE ? ORDER BY created_at DESC LIMIT 200", q, q, q) });
  }
  if (p === "/customers" && method === "POST") {
    const b = await body(req);
    if (!String(b.name || "").trim()) return json({ error: "Customer name is required" }, 400);
    const k = id(), ts = now();
    await db.prepare("INSERT INTO customers(id,name,email,phone,segment,source,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)").bind(k, b.name, b.email || null, b.phone || null, b.segment || "New", b.source || "Manual", ts, ts).run();
    await log(db, "Customer created", b.name);
    return json({ id: k });
  }
  if (p === "/tasks" && method === "GET") return json({ items: await rows(db, "SELECT * FROM agent_tasks ORDER BY created_at DESC LIMIT 200") });
  if (p === "/tasks" && method === "POST") {
    const b = await body(req);
    if (!AGENTS[b.agent] || !b.title) return json({ error: "Valid agent and title required" }, 400);
    const k = id(), ts = now();
    await db.prepare("INSERT INTO agent_tasks(id,title,description,agent,priority,status,created_at,updated_at) VALUES(?,?,?,?,?,'queued',?,?)").bind(k, b.title, b.description || "", b.agent, b.priority || "normal", ts, ts).run();
    await log(db, "Task assigned", `${AGENTS[b.agent].name}: ${b.title}`);
    return json({ id: k });
  }
  const taskRun = p.match(/^\/tasks\/([^/]+)\/run$/);
  if (taskRun && method === "POST") {
    const task = await db.prepare("SELECT * FROM agent_tasks WHERE id=?").bind(taskRun[1]).first<any>();
    if (!task) return json({ error: "Task not found" }, 404);
    const result = await executeAgent(env, task.agent, task.description || task.title);
    await db.prepare("UPDATE agent_tasks SET status=?,result=?,updated_at=? WHERE id=?").bind(result.ok ? "completed" : "blocked", result.output, now(), task.id).run();
    await log(db, "Agent task processed", `${task.agent}: ${task.title}`);
    return json({ ok: result.ok, output: result.output, provider: result.provider || "none" });
  }
  const handoff = p.match(/^\/tasks\/([^/]+)\/handoff$/);
  if (handoff && method === "POST") {
    const b = await body(req);
    const target = String(b.target_agent || "");
    if (!AGENTS[target]) return json({ error: "Valid target_agent required" }, 400);
    const parent = await db.prepare("SELECT * FROM agent_tasks WHERE id=?").bind(handoff[1]).first<any>();
    if (!parent) return json({ error: "Parent task not found" }, 404);
    if (parent.agent === target) return json({ error: "Choose a different agent" }, 400);
    const child = id(), ts = now();
    const title = String(b.title || ("Handoff: " + parent.title)).slice(0, 180);
    const description = String(b.description || ("Context from " + parent.agent + ": " + (parent.result || parent.description || parent.title))).slice(0, 12000);
    await db.prepare("INSERT INTO agent_tasks(id,title,description,agent,priority,status,created_at,updated_at) VALUES(?,?,?,?,?,'queued',?,?)").bind(child, title, description, target, parent.priority || "normal", ts, ts).run();
    await db.prepare("INSERT INTO agent_handoffs(id,parent_task_id,child_task_id,from_agent,to_agent,note,created_at) VALUES(?,?,?,?,?,?,?)").bind(id(), parent.id, child, parent.agent, target, b.note || "", ts).run();
    await log(db, "Agent handoff", parent.agent + " → " + target + ": " + title);
    return json({ id: child, parent_task_id: parent.id, target_agent: target });
  }
  const agentRun = p.match(/^\/agents\/([a-z]+)\/run$/);
  if (agentRun && method === "POST") {
    const b = await body(req);
    if (!AGENTS[agentRun[1]]) return json({ error: "Unknown agent" }, 404);
    let context = "";
    if (b.conversation_id) {
      const msgs = await rows(db, "SELECT direction,body FROM messages WHERE conversation_id=? ORDER BY created_at DESC LIMIT 12", b.conversation_id);
      context = msgs.reverse().map((m) => `${m.direction}: ${m.body}`).join("\n");
    }
    const kb = await rows(db, "SELECT title,body FROM knowledge ORDER BY created_at DESC LIMIT 15");
    const prompt = `Nhiệm vụ: ${b.task || "Hỗ trợ khách hàng"}\nNgữ cảnh hội thoại:\n${context}\nKnowledge Base:\n${kb.map((x) => x.title + ": " + x.body).join("\n")}`;
    const result = await executeAgent(env, agentRun[1], prompt);
    await log(db, "Agent invoked", `${agentRun[1]} via ${result.provider || "no provider"}`);
    return json(result);
  }
  if (p === "/approvals" && method === "GET") return json({ items: await rows(db, "SELECT * FROM approvals ORDER BY created_at DESC LIMIT 200") });
  if (p === "/approvals" && method === "POST") {
    const b = await body(req);
    if (!b.title || !b.action_type) return json({ error: "title and action_type required" }, 400);
    const k = id(), ts = now();
    await db.prepare("INSERT INTO approvals(id,title,action_type,payload,conversation_id,status,created_at) VALUES(?,?,?,?,?,'pending',?)").bind(k, b.title, b.action_type, b.payload || "", b.conversation_id || null, ts).run();
    await log(db, "Approval requested", b.title);
    return json({ id: k });
  }
  const approval = p.match(/^\/approvals\/([^/]+)$/);
  if (approval && method === "PATCH") {
    const b = await body(req);
    if (!["approved", "rejected"].includes(b.decision)) return json({ error: "decision must be approved or rejected" }, 400);
    await db.prepare("UPDATE approvals SET status=?,decided_at=? WHERE id=? AND status='pending'").bind(b.decision, now(), approval[1]).run();
    await log(db, "Approval " + b.decision, approval[1]);
    return json({ ok: true });
  }
  if (p === "/knowledge" && method === "GET") return json({ items: await rows(db, "SELECT * FROM knowledge ORDER BY created_at DESC LIMIT 300") });
  if (p === "/knowledge" && method === "POST") {
    const b = await body(req);
    if (!b.title || !b.body) return json({ error: "title and body required" }, 400);
    const k = id();
    await db.prepare("INSERT INTO knowledge(id,title,category,body,created_at) VALUES(?,?,?,?,?)").bind(k, b.title, b.category || "General", b.body, now()).run();
    await log(db, "Knowledge added", b.title);
    return json({ id: k });
  }
  if (p === "/conversations" && method === "GET") return json({ items: await rows(db, "SELECT * FROM conversations ORDER BY updated_at DESC LIMIT 200") });
  if (p === "/conversations" && method === "POST") {
    const b = await body(req);
    if (!b.title) return json({ error: "title required" }, 400);
    const k = id(), ts = now();
    await db.prepare("INSERT INTO conversations(id,title,channel,customer_id,status,created_at,updated_at) VALUES(?,?,?,?,'open',?,?)").bind(k, b.title, b.channel || "Manual", b.customer_id || null, ts, ts).run();
    await log(db, "Conversation created", b.title);
    return json({ id: k });
  }
  const messages = p.match(/^\/conversations\/([^/]+)\/messages$/);
  if (messages && method === "GET") return json({ items: await rows(db, "SELECT * FROM messages WHERE conversation_id=? ORDER BY created_at ASC LIMIT 500", messages[1]) });
  if (messages && method === "POST") {
    const b = await body(req);
    if (!b.body) return json({ error: "message body required" }, 400);
    const k = id();
    await db.prepare("INSERT INTO messages(id,conversation_id,direction,body,status,created_at) VALUES(?,?,?,?,'draft',?)").bind(k, messages[1], b.direction === "inbound" ? "inbound" : "outbound", b.body, now()).run();
    await db.prepare("UPDATE conversations SET updated_at=? WHERE id=?").bind(now(), messages[1]).run();
    return json({ id: k, status: "draft" });
  }
  if (p === "/campaigns" && method === "GET") return json({ items: await rows(db, "SELECT * FROM campaigns ORDER BY created_at DESC LIMIT 200") });
  if (p === "/campaigns" && method === "POST") {
    const b = await body(req);
    if (!b.name) return json({ error: "campaign name required" }, 400);
    const k = id();
    await db.prepare("INSERT INTO campaigns(id,name,channel,goal,status,created_at) VALUES(?,?,?,?,'draft',?)").bind(k, b.name, b.channel || "Other", b.goal || "", now()).run();
    await log(db, "Campaign draft created", b.name);
    return json({ id: k });
  }
  if (p === "/reports" && method === "GET") {
    const [c, t, a, k] = await Promise.all([
      db.prepare("SELECT COUNT(*)::int AS n FROM customers").first<any>(),
      db.prepare("SELECT COUNT(*)::int AS n FROM agent_tasks WHERE status='completed'").first<any>(),
      db.prepare("SELECT COUNT(*)::int AS n FROM approvals WHERE status='pending'").first<any>(),
      db.prepare("SELECT COUNT(*)::int AS n FROM knowledge").first<any>(),
    ]);
    return json({ customers: c?.n || 0, completed_tasks: t?.n || 0, pending_approvals: a?.n || 0, knowledge_items: k?.n || 0, agent_workload: await rows(db, "SELECT agent,COUNT(*)::int AS count FROM agent_tasks GROUP BY agent") });
  }
  return json({ error: "Not found" }, 404);
}
async function log(db: Database, title: string, detail: string) {
  await db.prepare("INSERT INTO activity(id,title,detail,created_at) VALUES(?,?,?,?)").bind(id(), title, detail, now()).run();
}
async function executeAgent(env: Env, agent: string, prompt: string): Promise<{ ok: boolean; output: string; provider?: string }> {
  const a = AGENTS[agent];
  if (!a) return { ok: false, output: "Agent không tồn tại." };
  const system = `${a.system}\nPhối hợp: agent này có thể đề xuất chuyển tiếp tới ${a.next.join(", ")}. Không tự thực hiện hành động bên ngoài.`;
  const allowPaid = env.AI_ALLOW_BILLABLE === "true" && Number(env.DAILY_AI_BUDGET_USD || 0) > 0;
  // Default policy: no provider call. Gemini only after the operator confirms that
  // this API project is on an eligible free tier. DeepSeek/xAI require explicit paid opt-in.
  if (env.GEMINI_API_KEY && env.GEMINI_FREE_TIER_CONFIRMED === "true") {
    try {
      const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(env.GEMINI_MODEL || "gemini-3.6-flash")}:generateContent?key=${encodeURIComponent(env.GEMINI_API_KEY)}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ systemInstruction: { parts: [{ text: system }] }, contents: [{ parts: [{ text: prompt }] }], generationConfig: { maxOutputTokens: 700, temperature: 0.4 } }) });
      const j: any = await r.json();
      if (!r.ok) throw new Error(j.error?.message || "Gemini request failed");
      return { ok: true, output: j.candidates?.[0]?.content?.parts?.map((x: any) => x.text).join("\n") || "", provider: "Gemini" };
    } catch (e) {
      return { ok: false, output: "Gemini error: " + String(e), provider: "Gemini" };
    }
  }
  if (allowPaid && env.DEEPSEEK_API_KEY) return openAICompat(env.DEEPSEEK_API_KEY, "https://api.deepseek.com/chat/completions", "deepseek-flash", system, prompt, "DeepSeek");
  if (allowPaid && env.XAI_API_KEY) return openAICompat(env.XAI_API_KEY, "https://api.x.ai/v1/chat/completions", "grok-4.20-0309-non-reasoning", system, prompt, "Grok");
  return { ok: false, output: "AI provider đang tắt để bảo vệ ngân sách. Cấu hình Gemini free-tier đã xác nhận hoặc chủ động bật quyền dùng API tính phí với ngân sách ngày > 0. Nhiệm vụ được giữ trong hệ thống.", provider: "disabled" };
}
async function openAICompat(key: string, url: string, model: string, system: string, prompt: string, provider: string) {
  try {
    const r = await fetch(url, { method: "POST", headers: { "Authorization": "Bearer " + key, "Content-Type": "application/json" }, body: JSON.stringify({ model, messages: [{ role: "system", content: system }, { role: "user", content: prompt }], temperature: 0.4, max_tokens: 700 }) });
    const j: any = await r.json();
    if (!r.ok) throw new Error(j.error?.message || provider + " request failed");
    return { ok: true, output: j.choices?.[0]?.message?.content || "", provider };
  } catch (e) {
    return { ok: false, output: provider + " error: " + String(e), provider };
  }
}

export default {
  async fetch(req: Request): Promise<Response> {
    try {
      return await run(readEnv(), req);
    } catch (e) {
      return json({ error: String(e) }, 500);
    }
  },
};
