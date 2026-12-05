# DECISIONS

Nhật ký quyết định đã chốt. Mỗi dòng gồm ngày, quyết định và lý do hoặc nguồn. Chỉ ghi thêm; muốn đổi quyết định thì thêm dòng mới ghi rõ thay thế dòng nào.

## 2026-12-04: Kiến trúc nền
- D1. **Hạ tầng:** deploy lên VPS bằng Docker Compose. Cloudflare đứng trước để lo DNS, CDN, WAF. Build game lưu trên Cloudflare R2; khi dev dùng MinIO. Nguồn: chủ dự án.
- D2. **Ngôn ngữ:** TypeScript cho toàn bộ hệ thống: portal, API, SDK, worker.
- D3. **Thị trường:** toàn cầu. UI có 2 ngôn ngữ EN (mặc định) và VI. Cần CMP/consent cho quảng cáo.
- D4. **Chia doanh thu như Poki:** doanh thu quảng cáo từ traffic của portal chia 50/50; studio nhận 100% với traffic họ tự mang đến (đo bằng link giới thiệu có mã studio). Nhãn "55%" trong thiết kế Stitch là sai, phải sửa theo quyết định này.
- D5. **Tích hợp:** chỉ có một chế độ: studio **upload build client**. Không làm chế độ nhúng URL ngoài. Game có backend thì studio khai báo domain backend; ta sinh CSP `connect-src` từ danh sách đó (docs/research mục 8.4).
- D6. **Thiết kế UI:** bắt buộc theo Stitch project `8484477096318547387` (design system Kinetic Play), đồng bộ bằng `scripts/stitch-sync.sh` vào `design/stitch/`.
- D7. **Màn quảng cáo:** giữ phần khung theo thiết kế (header, nhãn "Quảng cáo", thanh tải game, nền tối). Nội dung quảng cáo và nút skip do Google SDK render. Thẻ tài trợ tự thiết kế chỉ dùng cho house ads khi Google không có quảng cáo để lấp.
- D8. **Phạm vi v1:** MVP pha 1 cộng tài khoản và thành tích: hồ sơ, XP/cấp, achievements, đã lưu, chơi gần đây. SDK v1 gồm thêm các module `data` (cloud save), `leaderboard`, `banner` và plugin Unity.
- D9. **Backend:** Fastify + zod + Drizzle ORM (Postgres). Redis dùng cho presence, rate-limit và hàng đợi job (BullMQ).
- D10. **Auth:** Better Auth tự host (Google, Discord, email/password). Token cho game là JWT RS256 do API tự ký, có JWKS, `aud = gameId`, TTL 1h.
- D11. **Thương hiệu:** "Kinetic Play" là tên tạm. Tên và các domain portal/CDN/SDK đọc từ cấu hình; package code dùng scope trung tính `@gp/*`; SDK global là `window.GPSDK`.
- D12. **Tiêu chí DONE cho UI:** có Playwright E2E cho luồng chính, và chụp ảnh ở 1280px và 390px để so với ảnh render từ Stitch.

## 2026-12-04: Auth & email
- D13. **Bỏ Discord** (thay một phần D10): v1 chỉ đăng nhập bằng Google và email/password. Nút Discord trong thiết kế Stitch sẽ bị ẩn.
- D14. **Email:** dev và E2E dùng mailpit; staging và giai đoạn đầu production gửi qua Gmail SMTP (app password, cấu hình trong `.env`). Khi lượng mail tăng thì chuyển sang dịch vụ gửi mail giao dịch.
- D15. **Secret** chỉ nằm trong `.env` (đã gitignore) và trên VPS. Không bao giờ ghi vào tài liệu hay commit; `.env.example` chỉ chứa tên biến.

## 2026-12-04: Storage
- D16. **Object storage dùng MinIO trên VPS** (thay phần "R2" trong D1). Mọi code chỉ đi qua S3 API (`@aws-sdk/client-s3`), nên đổi sang R2 hoặc dịch vụ S3 khác chỉ cần sửa cấu hình. `apps/game-edge` (Node) phục vụ file game và đặt header; Cloudflare gói Free đứng trước để cache (asset có `immutable` nên tỉ lệ cache cao). Chưa dùng Cloudflare Workers. Điều kiện chuyển sang R2: băng thông VPS hoặc dung lượng đĩa thành nút thắt, hoặc khi cần lưu trữ dự phòng ngoài VPS.
- D17. **Object storage: RustFS** (thay MinIO trong D16). RustFS là mã nguồn mở Apache-2.0, tương thích S3, phiên bản ổn định 1.0.7 (2026-11-26). Image `rustfs/rustfs:1.0.7`, **pin đúng phiên bản**, không dùng `latest`. Cổng 9000 cho S3 API, 9001 cho console; console **không được public**. Container chạy với UID 10001, nên volume dữ liệu phải chown đúng UID này. Code vẫn chỉ đi qua S3 API, path-style.

## 2026-12-04: Ads
- D18. **Quảng cáo v1 dùng `AD_PROVIDER=mock`** ở mọi môi trường, kể cả staging trên VPS. Provider `h5` vẫn được viết sau interface `AdProvider`, nhưng chỉ bật khi tài khoản AdSense H5 Games được duyệt.

## 2026-12-04: Domain & hạ tầng thật
- D19. **VPS:** `103.121.89.182`. **Portal:** `https://play.demover.site`. API nằm trên cùng host ở đường dẫn `/api` (Better Auth ở `/api/auth/*`), SDK ở `/sdk/v1.js`. Không dùng subdomain `api.` riêng; cookie chỉ gắn với host này. Điều này thay mục 9.13 của SPEC.
- D20. **Game:** `https://g-<gameId>.demotevi.space`, dùng bản ghi wildcard `*.demotevi.space` trỏ về VPS. Các bản ghi đang có trên 2 zone (cms, gitlab, tunnel…) **không được sửa**. Tiền tố `g-` để không trùng tên subdomain hiện có.
- D21. **SSL:** không đổi cài đặt chung của zone (demover.site đang Flexible, demotevi.space đang Full). Cấu hình theo từng host:
  - Configuration Rule Full (strict) cho `play.demover.site` và `g-*.demotevi.space`.
  - Redirect HTTP→HTTPS cho `play.demover.site`.
  - Cache Rule cho `g-*.demotevi.space` (cache mọi file, tôn trọng `Cache-Control` của origin).
  - Origin Certificate ECC 15 năm (hết hạn 2041-11-30) cho `play.demover.site` và `*.demotevi.space`; file nằm ở `infra/certs/` (đã gitignore), dùng cho Caddy trên VPS.

## 2026-12-04: v1.1 production
- D22. **Deploy:** GitHub Actions build 2 image (`game-platform-web`, `game-platform-server`) lên GHCR với tag `sha-<commit>`, sau đó SSH vào VPS chạy `infra/deploy.sh` (pull, migrate, up, health check, tự rollback). Image không chứa secret.
- D23. **Theo dõi mức nhẹ:** pino JSON log, Docker healthcheck + restart, synthetic check mỗi giờ có mail cảnh báo, uptime check bên ngoài miễn phí. Chưa dùng Sentry/GlitchTip.
- D24. **Upload build đi qua API** (multipart stream vào RustFS) thay cho presigned URL. RustFS không public, không cần CORS.
- D25. **Backup (mặc định, chờ chủ dự án OK):** mỗi đêm `pg_dump` + mirror bucket build ra `/opt/gp/backups` giữ 7 ngày; có script kéo bản backup về máy và script khôi phục.
- D26. **Một entrypoint Caddy** trên VPS dùng Origin Certificate. `play.demover.site` trỏ vào web (Next rewrite `/api/*` sang api), `*.demotevi.space` trỏ vào game-edge. Không publish cổng nào khác ra ngoài.
- D27. **Hoãn backup** (thay D25, ghi nợ kỹ thuật): VPS hiện là môi trường dev nên chưa làm backup. Phải làm lại trước khi có người dùng hoặc studio thật.
- D28. **VPS dùng chung với dự án khác** (`tami-*`, `saltline`): cổng 80/443/3000/8080/8090/8443 đã có chủ. Stack của ta (compose project `gp`, thư mục `/opt/gp`) **chỉ publish cổng 2443**. Cloudflare Origin Rule chuyển `play.demover.site` và `g-*.demotevi.space` về `:2443`; Caddy của ta từ chối mọi IP không thuộc dải Cloudflare. **Không đụng** container, network hay thư mục của dự án khác (`/opt/tami`, `/opt/saltline`). VPS chạy CentOS 7 (đã EOL), Docker 26.1, Compose 2.27, 5 CPU, 7.6GB RAM, còn trống 91GB.

## 2026-12-04: v1.1 Wave 1 (tích hợp)
- D29. **Chi tiết khi tích hợp Wave 1:**
  - `ensureEventsPartition` khóa `users` rồi `games` trước khi tạo partition `events`, cùng thứ tự với lệnh xóa user/game, để tránh deadlock 40P01.
  - Portal tự build SDK vào `public/sdk/v1.js` (`apps/web/scripts/sync-sdk.mjs`) và dừng ngay khi khởi động nếu cấu hình production sai (`apps/web/instrumentation-node.ts`).
  - Rewrite `/api` của Next được phép nhận body tới `MAX_BUILD_MB + 1` MB (mặc định Next cắt ở 10MB).
  - Cấu hình S3 dùng chung một hàm `storageConfig` cho api, worker và game-edge.

## 2026-12-04: v1.1 định tuyến production
- D30. **Caddy chuyển trực tiếp `/api/*` sang Fastify** trên host `play.demover.site`, thay phần Next rewrite của D26 ở production. Giữ nguyên đường dẫn và origin công khai. T6 kiểm tra upload multipart qua Caddy trong `pnpm prod:smoke`. Next giữ rewrite cho môi trường local.

## 2026-12-04: Năm màn Stitch mới
- D31. **Cấu hình theo game:** bổ sung chế độ màn hình và công tắc pre-roll, rewarded ở cấp game. Wizard và trang chi tiết Studio dùng cấu hình lưu thật qua API và DB. Việc tạo hoặc chạy migration được duyệt riêng khi triển khai.
- D32. **Tài liệu SDK:** công khai tại `/docs/sdk`, có đường dẫn từ Studio và ví dụ theo `GPSDK` v1 đang phát hành.
- D33. **Đăng ký:** áp dụng bố cục Stitch, giữ xác nhận 13+, Google và email/password theo D13, cùng các đường dẫn chính sách hiện có.
- D34. **Nghiệm thu năm màn:** dùng Playwright E2E và visual ở 1280px và 390px. Giữ ngưỡng visual hiện hành.
- 2026-12-05: Approved allowlist widening for `apps/api/test/catalog.test.ts` — REVIEW.md Findings 2 & 5, testing `CatalogGame` type safety and public `/v1/games` payload invariance without exposing playback settings.
- D35 (2026-12-05): Per-host Origin TLS certificates (refines D21/D26) — Caddy selects separate portal (`portal.pem`/`portal-key.pem` for `{$PORTAL_HOST}`) and wildcard game (`game.pem`/`game-key.pem` for `*.{$GAME_DOMAIN}`) Origin certificates from `GP_TLS_DIR` (`/opt/gp/certs/`) because Cloudflare Full (strict) returns 526 when one certificate does not cover both domains; `infra/bootstrap-vps.sh` validates expiry, key match, and SAN coverage against `PORTAL_HOST` and `GAME_DOMAIN` from the env file.
- D36 (2026-12-05): Postgres seccomp workaround on CentOS 7 VPS (refines D28) — Add `security_opt: ["seccomp:unconfined"]` to the `postgres` service only in `infra/docker-compose.prod.yml` (keeping `postgres:16-alpine`, the existing `pg_isready` healthcheck, and Docker's default seccomp profile on every other service) because Docker 26.1's default seccomp profile returns `EPERM` during `initdb` (`postmaster.pid` / `pg_wal`) on the VPS CentOS 7.9 kernel 3.10.0-1160; harmless on modern kernels and removable when the VPS moves off CentOS 7. `infra/deploy.sh` also prints bounded `docker compose logs --tail` for unhealthy services on failure before rollback/exit.
- D37 (2026-12-05): Production never seeds Stitch demo fixtures — Split production-safe idempotent bootstrap (`apps/api/src/catalog/bootstrap-categories.ts` for the 7 canonical taxonomy categories and `apps/game-edge/src/ensure-bucket.ts` for `S3_BUCKET` creation with zero objects) from demo fixture seeding; remove `seed.ts` calls from `infra/deploy.sh` and guard both seed scripts so `NODE_ENV=production` refuses to seed unless `GP_SEED_FIXTURES=true` is explicitly set (used only for local dev/E2E/`--perf`). Keep `deployed.spec.ts` and `prod:smoke`/`release:smoke` meaningful with zero demo fixtures, and purge already-seeded production demo rows (`kinetic-fixture`, 9 Stitch games) and `games/sample/demo/*` objects via a separate dry-run-first `apps/api/src/catalog/purge-fixtures.ts` script run only under an owner-gated manual runbook (never in deploy).
- D38 (2026-12-05): Fail-closed purge dependent-row policy and atomic locked transaction (refines D37, D29) — `purge-fixtures.ts` aborts before deleting anything if any row references the fixture games or `kinetic-fixture` studio in account, studio, money, or definition FK tables (`favorites`, `likes`, `ratings`, `scores`, `cloud_data`, `achievements_user`, `achievements_def`, `leaderboards_def`, `game_reports`, `builds`, `house_ads`, `studio_members`, `studio_agreements`, `game_backend_domains`, `studio_game_definitions`, `revenue_allocations` on both `game_id` and `studio_id`, plus any newly added FK to `games`/`studios` enforced by a migration-coverage test); only anonymous telemetry (`events`, `daily_game_stats`, `play_sessions`) is allowed, reported in dry-run, and deleted. All DB inspection, `SELECT ... FOR UPDATE` row locking (candidate `games` then `studios`, preserving D29 lock order `users -> games -> events`), abort checks, and guarded deletes (matching `(id, slug)` allowlist + `studio_id = 'kinetic-fixture'` and studio `(id, ref_code) = 'kinetic-fixture'`, verifying deleted row counts) run atomically inside one `db.transaction` after S3 target verification.
  - Clarification (2026-12-05): telemetry means `user_id IS NULL` only (`play_sessions` and `events` rows with `user_id IS NOT NULL` abort in both dry-run and execute, and their `DELETE`s filter `isNull(userId)`; `daily_game_stats` has no `user_id` column); D29 lock order (`users -> games -> events`) is enforced with `LOCK TABLE users, games IN ROW EXCLUSIVE MODE` at the start of the transaction before reading/deleting `events` or running `SELECT ... FOR UPDATE`.
- D39 (2026-12-05): SQL-enforced `events` partition lock order and serialization (refines D29) — Redefine `ensure_events_partition(date)` in a new additive migration (`0010_ensure_events_partition_lock_order.sql`, owner-gated before implementation; never edit applied `0005_events.sql`) to serialize partition lifecycle DDL via `pg_advisory_xact_lock(hashtextextended('gp.events_partition', 0))`, re-check `pg_catalog.pg_class` before taking table locks, and acquire the full canonical lock order `users -> games` (`SHARE ROW EXCLUSIVE`) then `events -> events_default` (`ACCESS EXCLUSIVE`) before querying or modifying `events_default`, eliminating both `events <-> events_default` 40P01 deadlocks and default-partition insert races. Add a matching `dropEventsPartition` helper in `@gp/db/events` for all partition drops, enforce `LOCK TABLE users IN ROW EXCLUSIVE MODE` before `DELETE FROM events` in worker `purge-accounts`, and coalesce in-flight `ensureEventsPartition` calls per UTC date in API ingest (`apps/api/src/events/routes.ts`).
