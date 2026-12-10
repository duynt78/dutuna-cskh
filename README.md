# DUTUNA-CSKH V2.1 — Vercel

Trung tâm chăm sóc khách hàng với 7 AI agent: CRM, hội thoại, giao việc agent, duyệt hành động, knowledge base, chiến dịch và báo cáo.

Bản này chuyển từ Cloudflare Workers + D1 sang **Vercel Functions + Neon Postgres**. Giao diện, các route API, cơ chế đăng nhập bằng `ADMIN_TOKEN` và chính sách chi phí AI giữ nguyên như bản gốc.

## Cấu trúc

| Đường dẫn | Vai trò |
| --- | --- |
| `public/index.html` | Giao diện (SPA tiếng Việt, mobile-first) |
| `api/index.ts` | API `/api/*` (Vercel Function, `fetch` handler) |
| `migrations/0001_initial.sql` | Schema Postgres |
| `scripts/migrate.mjs` | Chạy migration lúc build (bỏ qua nếu chưa có `DATABASE_URL`) |
| `scripts/smoke-test.ts` | Kiểm tra toàn bộ API trên Postgres trong bộ nhớ (PGlite) |
| `vercel.json` | Chuyển mọi `/api/*` về `api/index.ts`, phục vụ `public/` |

## Triển khai trên Vercel

1. **Import repo** vào Vercel (Framework Preset: Other — `vercel.json` đã cấu hình sẵn).
2. **Database:** project → **Storage** → thêm **Neon** và nối với project. Vercel tự điền `DATABASE_URL`.
3. **Mật khẩu quản trị:** Settings → Environment Variables → thêm `ADMIN_TOKEN` = một chuỗi ngẫu nhiên dài (từ 32 ký tự). Đây là mật khẩu để đăng nhập vào app. Không commit lên GitHub.
4. **Redeploy.** Lúc build, `scripts/migrate.mjs` tạo các bảng trong Neon.
5. Mở app → bấm **Đăng nhập** → nhập `ADMIN_TOKEN`.

Kiểm tra nhanh: `GET /api/health` trả về `{"ok":true,...}`.

## AI provider (tuỳ chọn, mặc định TẮT)

Mặc định app không gọi AI nào, để không phát sinh chi phí. Thêm vào Environment Variables nếu muốn bật:

- **Gemini (free tier):** `GEMINI_API_KEY`, `GEMINI_FREE_TIER_CONFIRMED=true` (chỉ đặt `true` sau khi đã tự kiểm tra trên Google AI Studio rằng tài khoản đang ở gói miễn phí), tuỳ chọn `GEMINI_MODEL` (mặc định `gemini-3.6-flash`).
- **DeepSeek / Grok (tính phí):** `AI_ALLOW_BILLABLE=true`, `DAILY_AI_BUDGET_USD` > 0, và `DEEPSEEK_API_KEY` hoặc `XAI_API_KEY`. Đây chỉ là công tắc bật/tắt, **không phải** giới hạn chi tiêu thật.

Thay đổi biến môi trường xong cần Redeploy.

## Chạy kiểm tra ở máy

```bash
npm install
npm test        # 27 kiểm tra API trên PGlite, không cần Neon
```

## Bảo mật và giới hạn (giữ nguyên từ bản gốc)

- `ADMIN_TOKEN` là một mật khẩu dùng chung, chưa phải hệ thống nhiều người dùng. Nên thêm đăng nhập thật (hoặc Vercel Deployment Protection) trước khi lưu dữ liệu khách hàng thật.
- App không tự gửi tin nhắn ra mạng xã hội, không tạo đơn, không chạy quảng cáo. Tin nhắn chỉ lưu dạng nháp; duyệt hành động chỉ là bản ghi kiểm duyệt.
- Agent chạy đồng bộ trong một request, chưa có hàng đợi nền.
- Sao lưu database (Neon có tính năng branch/restore) trước khi dùng dữ liệu thật.
