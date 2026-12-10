/**
 * Local smoke test: runs every API route against an in-memory Postgres (PGlite)
 * with the real migration file, without needing Neon or Vercel.
 *
 *   npm test
 */
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";

const pg = new PGlite();
await pg.exec(readFileSync(new URL("../migrations/0001_initial.sql", import.meta.url), "utf8"));
(globalThis as any).__CSKH_TEST_QUERY__ = async (text: string, params: unknown[]) => (await pg.query(text, params)).rows;
process.env.ADMIN_TOKEN = "test-token-123";

const { default: handler } = await import("../api/index.ts");
const BASE = "https://dutuna-cskh.vercel.app";
let failures = 0;

async function call(method: string, path: string, body?: unknown, opts: { token?: string | null; viaRewrite?: boolean } = {}) {
  const token = opts.token === undefined ? "test-token-123" : opts.token;
  const [p, q] = path.split("?");
  // viaRewrite mimics vercel.json: /api/x/y?q=1 -> /api/index?path=x/y&q=1
  const url = opts.viaRewrite
    ? `${BASE}/api/index?path=${encodeURIComponent(p.replace(/^\//, ""))}${q ? "&" + q : ""}`
    : `${BASE}/api${path}`;
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await handler.fetch(new Request(url, { method, headers, body: body ? JSON.stringify(body) : undefined }));
  return { status: res.status, data: await res.json().catch(() => null) };
}
function check(label: string, ok: boolean, detail?: unknown) {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${ok ? "" : "  " + JSON.stringify(detail)}`);
  if (!ok) failures++;
}

let r = await call("GET", "/health", undefined, { token: null });
check("health without token", r.status === 200 && r.data.ok === true, r);
r = await call("GET", "/dashboard", undefined, { token: null });
check("dashboard rejects missing token", r.status === 401, r);
r = await call("GET", "/dashboard", undefined, { token: "wrong" });
check("dashboard rejects wrong token", r.status === 401, r);
r = await call("GET", "/auth/check");
check("auth check", r.status === 200 && r.data.ok, r);

r = await call("POST", "/customers", { name: "Nguyễn Văn A", email: "a@example.com", phone: "0900000000" });
check("create customer", r.status === 200 && typeof r.data.id === "string", r);
const customerId = r.data.id;
r = await call("POST", "/customers", { name: "" });
check("customer name required", r.status === 400, r);
r = await call("GET", "/customers?q=nguy", undefined, { viaRewrite: true });
check("search customers (case-insensitive, via rewrite)", r.status === 200 && r.data.items.length === 1, r);

r = await call("POST", "/conversations", { title: "Hỏi giá", channel: "Zalo", customer_id: customerId });
check("create conversation", r.status === 200, r);
const convId = r.data.id;
r = await call("POST", `/conversations/${convId}/messages`, { body: "Xin chào", direction: "inbound" }, { viaRewrite: true });
check("add message (via rewrite)", r.status === 200 && r.data.status === "draft", r);
r = await call("GET", `/conversations/${convId}/messages`);
check("list messages", r.status === 200 && r.data.items.length === 1, r);
r = await call("GET", "/conversations");
check("list conversations", r.status === 200 && r.data.items.length === 1, r);

r = await call("POST", "/tasks", { title: "Phân loại tin", agent: "inbox", description: "Khách hỏi giá" });
check("create task", r.status === 200, r);
const taskId = r.data.id;
r = await call("POST", "/tasks", { title: "x", agent: "nope" });
check("task rejects unknown agent", r.status === 400, r);
r = await call("POST", `/tasks/${taskId}/run`);
check("run task (AI disabled -> blocked)", r.status === 200 && r.data.ok === false && r.data.provider === "disabled", r);
r = await call("POST", `/tasks/${taskId}/handoff`, { target_agent: "sales" });
check("handoff task", r.status === 200 && r.data.target_agent === "sales", r);
r = await call("GET", "/tasks");
check("list tasks", r.status === 200 && r.data.items.length === 2, r);

r = await call("POST", "/agents/inbox/run", { task: "Soạn trả lời", conversation_id: convId });
check("run agent directly", r.status === 200 && r.data.provider === "disabled", r);

r = await call("POST", "/approvals", { title: "Gửi trả lời", action_type: "send_message", conversation_id: convId });
check("create approval", r.status === 200, r);
r = await call("PATCH", `/approvals/${r.data.id}`, { decision: "approved" });
check("approve", r.status === 200 && r.data.ok, r);
r = await call("GET", "/approvals");
check("list approvals", r.status === 200 && r.data.items[0].status === "approved", r);

r = await call("POST", "/knowledge", { title: "Giờ mở cửa", body: "8h-17h" });
check("add knowledge", r.status === 200, r);
r = await call("GET", "/knowledge");
check("list knowledge", r.status === 200 && r.data.items.length === 1, r);

r = await call("POST", "/campaigns", { name: "Tết 2027", channel: "Facebook" });
check("create campaign", r.status === 200, r);
r = await call("GET", "/campaigns");
check("list campaigns", r.status === 200 && r.data.items.length === 1, r);

r = await call("GET", "/dashboard");
check("dashboard counts are numbers", r.status === 200 && r.data.customers === 1 && r.data.tasks === 2 && typeof r.data.pending_approvals === "number" && r.data.activity.length > 0, r.data);
r = await call("GET", "/reports");
check("reports", r.status === 200 && r.data.customers === 1 && r.data.knowledge_items === 1 && r.data.agent_workload.every((w: any) => typeof w.count === "number"), r.data);

r = await call("GET", "/does-not-exist");
check("unknown route 404", r.status === 404, r);

console.log(failures === 0 ? "\nAll checks passed." : `\n${failures} check(s) failed.`);
process.exit(failures === 0 ? 0 : 1);
