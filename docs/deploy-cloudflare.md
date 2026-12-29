# Deploy OpenDeck lên Cloudflare

Một Worker phục vụ frontend tĩnh và `/api/*`. D1 giữ tài khoản, phiên, khách, danh sách phòng.
Mỗi phòng là một Durable Object (`RoomObject`) giữ state và WebSocket của phòng đó.

Chạy bằng **gói Workers Free**. Free chỉ cho 10 ms CPU mỗi request, nên trình duyệt làm phần nặng của việc hash
mật khẩu (`apps/frontend/src/lib/stretch.ts`). Quá hạn mức ngày của Free thì request lỗi tới 00:00 UTC, không tính tiền.

Quên mật khẩu đang tắt vì chưa gửi mail; ai quên mật khẩu thì hiện chưa có cách tự lấy lại.

Đang chạy tại https://deck.viconsol.net (https://opendeck.manh-pham0997.workers.dev vẫn dùng được).

## Resource đang có

Khai báo trong `apps/backend/wrangler.jsonc`, trừ giá trị của secret.

| Resource | Tên | Dùng để |
|---|---|---|
| Worker | `opendeck` | Chạy `/api/*`, kèm file tĩnh của frontend (`apps/frontend/dist`) |
| Durable Object | `RoomObject` (binding `ROOMS`) | Mỗi phòng một object, có SQLite riêng: state, WebSocket, lịch sử vote |
| D1 | `opendeck` (binding `DB`, vùng APAC) | `users`, `auth_sessions`, `password_resets`, `guests`, `rooms`, `attempts` |
| Secret | `COOKIE_SECRET` | Ký cookie của khách và vé vào phòng; không xem lại được, chỉ thay mới |
| Domain | `deck.viconsol.net` | Custom domain; Cloudflare tự lo DNS và chứng chỉ HTTPS |
| Địa chỉ phụ | `opendeck.manh-pham0997.workers.dev` | Cùng một Worker và database |

Không dùng KV, R2, Queues, Email. Hạn mức Free tính chung cho mọi dự án trong tài khoản.

Xem trạng thái (trong `apps/backend`): `pnpm wrangler deployments status`, `pnpm wrangler d1 info opendeck`,
log trực tiếp: `pnpm wrangler tail opendeck`.

## Deploy lại

`pnpm run deploy` ở thư mục gốc: build frontend, chạy migration D1 rồi deploy. Trong khoảng nửa phút đầu, bản cũ và
bản mới có thể chạy song song.

## Quay lại bản trước

Trong `apps/backend`: `pnpm wrangler deployments list`, rồi `pnpm wrangler rollback <version-id>`. Lệnh này chỉ đổi code,
không hoàn tác dữ liệu hay migration D1. Đừng quay về bản đầu tiên (`b8ef217d`): nó không đọc được mật khẩu đã lưu sau đó.

## Dựng lại trên tài khoản khác

Chạy trong `apps/backend`:

1. `pnpm wrangler login`
2. `pnpm wrangler d1 create opendeck --location apac`, rồi thay `database_id` trong `wrangler.jsonc`.
3. `openssl rand -base64 32 | pnpm wrangler secret put COOKIE_SECRET` (đồng ý tạo Worker mới nếu được hỏi).
   Đổi secret này thì khách phải vào phòng lại từ đầu.

Rồi `pnpm run deploy` ở thư mục gốc.

## Kiểm tra sau khi deploy

- `https://<worker>/api/health` trả `{"status":"ok","db":"up"}`.
- `E2E_URL=https://<worker> pnpm e2e account voting` chạy test trình duyệt trên bản thật (tạo tài khoản `@example.com`).
- `LOAD_URL=https://<worker> pnpm load` đo độ trễ với 20 và 50 người (tạo dữ liệu thử trong D1).
- Dashboard → Worker → Metrics: không có lỗi `Exceeded CPU limit`. Đo ngày 2026-12-29: đăng nhập tốn 3–29 ms,
  giữa khoảng 10 ms, có lúc vượt mức nhưng chưa lần nào bị chặn.

## Đổi domain

Sửa `routes` trong `apps/backend/wrangler.jsonc`, thay tên miền cũ trong `apps/frontend` (`index.html`,
`src/components/RouteMeta.tsx`, `public/sitemap.xml`, `public/robots.txt`), rồi deploy lại. Zone phải nằm trong cùng
tài khoản và tên miền đó chưa có bản ghi DNS. Đăng nhập không dùng chung giữa các domain.

Gắn hay gỡ domain trên dashboard thì phải sửa `routes` cho khớp, vì lần deploy sau sẽ áp dụng lại những gì ghi trong file.

Từ 2026-12-29 `deck.viconsol.net` trỏ vào Worker này thay cho server cũ (NestJS, Postgres). Dữ liệu cũ chưa được chuyển sang.

## Phát triển

`pnpm dev:backend` và `pnpm dev:frontend` (http://localhost:5173), không cần tài khoản hay Docker.
Test: `pnpm test`, `pnpm --filter @opendeck/backend test:e2e`, `pnpm e2e`.
