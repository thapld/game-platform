# SPEC v1.1: Đồng bộ code với D13–D21, vá mục 9 của SPEC v1, deploy lên VPS

> Trạng thái: **Đã duyệt Wave 1 và Wave 2**. Nền là code của PR #1 (S0–S9, commit `b59b771`). Đọc kèm `DECISIONS.md` (D13–D28), `AGENTS.md`, SPEC v1 (`docs/specs/2026-12-04-portal-mvp/SPEC.md`).

## 1. Goal
Portal chạy thật tại `https://play.demover.site`, game chạy tại `https://g-<id>.demotevi.space` trên VPS `103.121.89.182` bằng Docker Compose sau Cloudflare. Code phải khớp các quyết định D13–D21, có đủ 14 điểm của mục 9 SPEC v1, và mỗi lần merge vào `main` được deploy tự động: GitHub Actions → GHCR → SSH.

## 2. Codebase Map & các file rủi ro nhất
```
apps/web            Next.js; trình duyệt gọi /api/* qua rewrite → API_ORIGIN (next.config.ts:16), SSR gọi API_ORIGIN trực tiếp
apps/api            Fastify, Better Auth (src/auth/auth.ts:36-89 còn Discord), chạy bằng tsx, bind 127.0.0.1 (src/server.ts:12)
apps/worker         BullMQ: build/stats/revenue (src/build/process.ts:69 chuyển checking→in_review), không có health
apps/game-edge      chỉ có dev server (src/dev.ts), ép http, listen 127.0.0.1
packages/hosting    regex origin game (src/paths.ts:5,14), CSP (src/headers.ts:43 còn cho phép apiOrigin)
packages/sdk        build.mjs nhúng PORTAL_ORIGIN lúc build; user.ts:55 chỉ có addAuthListener
packages/db         Drizzle schema + migrations; games.status có 'archived' chưa được dùng
infra/              chỉ có docker-compose.dev.yml (MinIO), certs/ (gitignored)
.github/workflows   ci.yml: verify + e2e + visual; chưa có build image/deploy
```
Top 3 file rủi ro:
1. `packages/hosting/src/paths.ts:5`: regex `^https?://\{gameId\}\.` cùng `hostname.split('.')[0]` (`:14`) chặn đứng pattern `g-{gameId}.demotevi.space`. Hiện không game nào load được ở production.
2. `apps/game-edge/src/dev.ts:17`: server edge duy nhất, dựng request URL thành `http://${host}`, listen 127.0.0.1, dùng cổng 80 cho pattern https (`config.ts:13`).
3. `apps/api/src/studio/uploads.ts:31`: presigned URL ký theo `S3_ENDPOINT` nội bộ (`http://rustfs:9000`) nên trình duyệt không tới được; bucket chưa có CORS.

## 3. Thiết kế production
```
Cloudflare (proxy, Full strict theo từng host, cache g-*)
   │ Origin Rule → cổng 2443 (80/443 của VPS đã thuộc dự án khác, D28)
   ▼
caddy:2443 (Origin Certificate, chỉ nhận IP Cloudflare) ── play.demover.site /api/* ──► api:4000 (giữ nguyên đường dẫn, D30)
      ├─ play.demover.site (các đường dẫn còn lại) ──► web:3000 (Next standalone; phục vụ /sdk/v1.js)
      └─ *.demotevi.space ──► game-edge:8787 (tin X-Forwarded-Proto/Host chỉ khi đến từ caddy)
web, api, worker, game-edge ─► postgres:16, redis:7, rustfs:1.0.7 (mạng nội bộ, không publish cổng)
```
- **Image (D22):** `ghcr.io/thapld/game-platform-web` (Next `output: 'standalone'`, SDK build với `PORTAL_ORIGIN` là build-arg rồi copy vào `public/sdk/v1.js`) và `ghcr.io/thapld/game-platform-server` (dùng cho api, worker, game-edge, migrate; chạy tsx, `command` khác nhau). Tag `sha-<commit>` và `latest`. Image **không chứa secret**: `.dockerignore` loại `.env*` và `infra/certs`.
- **VPS:** `/opt/gp/` (compose project `gp`) gồm `docker-compose.prod.yml`, `Caddyfile`, `.env.production` (600), `certs/` (600). Chỉ publish `2443`; không đụng `/opt/tami`, `/opt/saltline` cùng các container và network của chúng. Deploy: `docker compose pull`, rồi `run --rm migrate`, rồi `up -d --remove-orphans`, rồi health check. Nếu fail thì tự rollback về tag cũ (biến `GP_TAG`).
- **Upload build (D24):** bỏ presigned URL. Studio gửi zip vào `POST /api/v1/studio/games/:id/builds` (multipart, giới hạn `MAX_BUILD_MB`); API stream thẳng vào RustFS qua S3 API. RustFS không public, không cần CORS. Cloudflare Free giới hạn body 100MB, lớn hơn mức 30MB mặc định.
- **Origin game:** `GAME_ORIGIN_PATTERN` chấp nhận dạng `<prefix>{gameId}<suffix>` (có tiền tố `g-`). Mọi giá trị mặc định `.games.localhost:8787` (6 chỗ) gom về một hàm cấu hình duy nhất trong `packages/hosting`.
- **Theo dõi (D23):**
  - pino JSON log cho api, worker và game-edge; Docker log driver `local` có xoay vòng.
  - Healthcheck và `restart: unless-stopped` cho mọi service; worker có `/health` qua heartbeat trong Redis.
  - Job **synthetic** mỗi giờ: lấy ngẫu nhiên 3 game đang live, fetch `index.html`, manifest và SDK. Fail 2 lần liên tiếp thì gửi mail cho `ALERT_EMAIL` qua SMTP.
- **Backup: hoãn (D27).** VPS là môi trường dev; ghi nợ, phải làm trước khi có người dùng thật.

## 4. Hạng mục công việc (đánh mã T để tham chiếu)
- **P0, chặn deploy:** T1 (origin/edge/SDK URL), T2 (storage/upload/RustFS), T6 (đóng gói production), T7 (CI/CD + deploy).
- **P1:** T3 (auth và pháp lý), T5 (SDK).
- **P2:** T4 (Studio/QA/curation).

| Mã | Nội dung | Map tới |
|---|---|---|
| T1 | Chuẩn hóa `GAME_ORIGIN_PATTERN` kiểu prefix/suffix + parse gameId; config một nguồn; game-edge chế độ production (bind 0.0.0.0, tin header proxy theo allowlist, cổng cấu hình được, `start` script); bỏ `apiOrigin` khỏi CSP game; web phục vụ `/sdk/v1.js`; `CATALOG_AD_PROVIDER` bắt buộc khai báo khi production | A4, B1, D18–D20 |
| T2 | RustFS thay MinIO trong compose dev + CI (healthcheck bằng HTTP `/health`); gom cấu hình S3 vào `packages/hosting/storage`; upload đi qua API (stream, kiểm kích thước); xác minh `IfNoneMatch` trên RustFS, không hỗ trợ thì thay bằng `HeadObject` + khóa Redis | A2, D17, D24 |
| T3 | Bỏ Discord (api, web, test, env, README); trang Điều khoản/Quyền riêng tư/Cookie (en/vi); xóa tài khoản (xóa mềm 30 ngày rồi job xóa cứng) và xuất dữ liệu JSON; checkbox "≥ 13 tuổi" khi đăng ký; studio đồng ý thỏa thuận phát hành (lưu thời điểm và phiên bản) | A1, B9, D13 |
| T4 | Studio tự chơi thử preview rồi bấm "Gửi duyệt" (thêm trạng thái `ready_for_review`); admin rollback về build trước, delist/relist (dùng `archived`); `/admin/featured`; Thịnh hành theo lượt chơi 7 ngày, badge MỚI ≤ 14 ngày, HOT top 10% 24h (tính bằng job); upload ảnh bìa + `sharp` (WebP 320/640/1280); nút "Báo lỗi" vào hàng đợi QA; CRUD house ads cho admin, bridge lấy house ads từ API | B3, B4, B5, B6, B8, B10 |
| T5 | SDK: `showAccountLinkPrompt`, `removeAuthListener`, `settings.disableChat`; bắt `onerror`/`unhandledrejection` thành event `error` (tối đa 10 event/phút); event `launch` đo thời gian `loadingStart→loadingStop`; dashboard studio hiển thị thời gian khởi chạy trung bình | B2, B7 |
| T6 | Dockerfile web (standalone) + server; `.dockerignore`; `infra/docker-compose.prod.yml`, `infra/Caddyfile`; pino; healthcheck; worker health; synthetic job + mail cảnh báo; Lighthouse CI budget (trang chủ và trang game, mobile: LCP ≤ 2,5s, JS khởi tạo ≤ 200KB gzip, SDK ≤ 15KB gzip); `pnpm prod:smoke` (dựng compose prod ở local với cert tự ký và chạy Playwright smoke) | A7, B11, B12, D23, D25 |
| T7 | Workflow `release.yml`: khi push `main` mà CI xanh thì build 2 image lên GHCR, SSH vào VPS chạy `infra/deploy.sh <sha>`; GitHub Secrets (deploy key riêng không passphrase, `VPS_HOST/PORT/USER`); script bootstrap VPS một lần (cài Docker, user `deploy`, thư mục `/opt/gp`, chép cert và `.env.production`); smoke sau deploy bằng Playwright với `E2E_BASE_URL=https://play.demover.site` | B14, D22 |

## 5. Files Touched
- **Sửa:**
  - Hosting và game-edge: `packages/hosting/src/{paths,headers}.ts`, `apps/game-edge/src/**`.
  - Web: `apps/web/next.config.ts`, `apps/web/app/[locale]/(portal)/game/[slug]/page.tsx`, `apps/web/app/[locale]/dev/player/page.tsx`.
  - API: `apps/api/src/{server,app}.ts`, `apps/api/src/auth/**`, `apps/api/src/studio/**`, `apps/api/src/qa/**`.
  - Worker: `apps/worker/src/**`.
  - SDK: `packages/{sdk,protocol,host-bridge}/src/**`.
  - Tài liệu, env, CI: `e2e/**`, `infra/docker-compose.dev.yml`, `.github/workflows/ci.yml`, `.env.example`, `README.md`, `CHANGELOG.md`.
- **Tạo mới:**
  - Đóng gói: `apps/web/Dockerfile`, `Dockerfile.server`, `.dockerignore`.
  - Hạ tầng: `infra/docker-compose.prod.yml`, `infra/Caddyfile`, `infra/deploy.sh`, `infra/bootstrap-vps.sh`.
  - CI: `.github/workflows/release.yml`, `lighthouserc.json`.
  - Web: các trang `apps/web/app/[locale]/(legal)/**` và `apps/web/app/[locale]/admin/{featured,house-ads}/**`.
- **Migration mới** (chỉ T3, T4 tạo; tuần tự, không chạy song song): trạng thái `ready_for_review`; bảng `game_reports`, `house_ads`, `user_consents`, `studio_agreements`; cột `deleted_at`; ảnh bìa dạng nhiều kích thước.
- **Không sửa:** `design/stitch/**`, `infra/certs/**`, `.env*` (trừ `.env.example`), migration đã có.
- **Bổ sung khi làm Wave 1** (ngoài danh sách trên, đã review):
  - T1: `packages/hosting/src/origin.ts` (một nguồn cho origin pattern), `apps/web/instrumentation{,-node}.ts` (dừng portal khi cấu hình production sai), `apps/web/scripts/sync-sdk.mjs` + `packages/sdk/build.mjs` (`SDK_OUTDIR`, phục vụ `/sdk/v1.js`), `apps/web/app/[locale]/(portal)/game/[slug]/ad-config.ts`, `eslint.config.js` và `.gitignore` (bỏ qua SDK sinh ra).
  - T2: `packages/hosting/src/storage.ts` (cấu hình S3 dùng chung cho api, worker, game-edge).
  - T5: `apps/web/app/[locale]/(portal)/game/[slug]/{player,account-link-prompt}.tsx`, `apps/web/app/[locale]/studio/analytics-panel.tsx`, `packages/db/src/schema/events.ts` (thêm loại event `error`, `launch`; chỉ là hằng TS, không phải enum DB).
  - Phụ trợ: `apps/web/app/[locale]/(portal)/copy.ts` (chữ en/vi của hộp thoại liên kết tài khoản), `apps/web/package.json` (vitest, script `sync-sdk`), `apps/api/package.json` (`@aws-sdk/lib-storage`, `@fastify/multipart`), `packages/sample-game/README.md` và `plugins/unity/README.md` (URL `g-sample`, RustFS).
  - Đi kèm các mục trên: `apps/api/src/events/**` (T5: ingest `error`/`launch`, analytics), `packages/hosting/src/index.ts` (export), `apps/web/app/[locale]/studio/{dashboard.tsx,model.ts}` (T2: tiến độ upload), test của từng package (`apps/*/test/**`, `packages/*/test/**`), `pnpm-lock.yaml` (chỉ qua `pnpm install`).
  - Sửa lỗi khi tích hợp: `packages/db/src/schema/events.ts` `ensureEventsPartition` khóa `users`, `games` trước khi tạo partition (deadlock 40P01 với lệnh xóa user/game); `apps/web/next.config.ts` `proxyClientMaxBodySize` theo `MAX_BUILD_MB` (rewrite của Next cắt body ở 10MB).

- **Bổ sung khi làm T3:** `packages/db/src/studio-agreement.ts` dùng chung phiên bản thỏa thuận cho API và trang pháp lý. Studio ghi chấp thuận ngay khi tạo, cùng giao dịch với studio và thành viên. Worker lên lịch xóa tài khoản qua hàng đợi stats. Google đăng ký qua trang đăng ký sau khi xác nhận tuổi; tài khoản Google đã có tiếp tục dùng trang đăng nhập.

- **Bổ sung khi làm T4:** studio ghi nhận lần chơi thử riêng với bằng chứng QA. Rollback yêu cầu ID bản live hiện tại để retry không quay lùi hai lần. API xử lý WebP bằng Sharp và lưu vào RustFS, portal phục vụ kích thước responsive qua `/api/covers/*`. House ads lấy creative qua `/api/catalog/house-ad` khi nhà cung cấp trả `unfilled`.
- **Ngân sách SDK trước T6:** `packages/protocol` dùng Zod Mini, giữ nguyên schema nghiêm ngặt và message types. `packages/sdk/test/browser-budget.test.ts` giới hạn 15.000 byte gzip cho từng bản IIFE và ESM.

- **Bổ sung khi làm T6:** Caddy gửi `/api/*` và JWKS thẳng đến Fastify. Next standalone phục vụ portal và SDK, đồng thời giữ rewrite trong cấu hình dev và E2E. Compose chạy PostgreSQL, Redis, RustFS, migrate, API, web, worker và game-edge trên mạng riêng. Worker truy vấn manifest riêng qua RustFS. Smoke dùng certificate tạm, Mailpit và upload ZIP trên 10 MB qua endpoint HTTPS công khai.

## 6. Risks (cao → thấp)
1. **VPS dùng chung và hệ điều hành đã EOL** (D28). Cổng 80/443 thuộc Caddy của `saltline`; CentOS 7 kernel 3.10; firewalld đang bật. Giảm thiểu: chỉ publish 2443 và đi qua Origin Rule (đã tạo và kiểm tra là được phép trên gói Free); Caddy lọc IP Cloudflare; script bootstrap kiểm tra cổng 2443 có mở/được NAT bởi Docker; mọi lệnh thay đổi VPS phải xin phép (AGENTS.md); **không động vào stack khác**; ghi chú cân nhắc chuyển lên OS còn được hỗ trợ.
2. **Bộ lọc origin bị lỗi thì lọt game hoặc chặn game.** Giảm thiểu: test bảng với `g-abc.demotevi.space` hợp lệ; `g-abc.demotevi.space.evil.com`, `abc.demotevi.space`, `g-.demotevi.space`, khác scheme, có cổng lạ đều bị chặn.
3. **Header proxy bị giả mạo** (X-Forwarded-*). Giảm thiểu: game-edge chỉ tin header khi IP nguồn thuộc mạng Docker nội bộ; Caddy ghi đè các header này.
4. **Migration trên dữ liệu thật.** Giảm thiểu: migration chỉ thêm, không xóa; `deploy.sh` chạy `pg_dump` một lần ngay trước migrate (đây là bản an toàn cho lần deploy, không phải backup định kỳ); lần deploy đầu tiên chủ dự án xác nhận thủ công.
5. **RustFS khác MinIO** (conditional write, healthcheck). Giảm thiểu: integration test S3 chạy trên RustFS trong CI; có phương án dự phòng ở T2.
6. **Secret lọt vào image hoặc log.** Giảm thiểu: `.dockerignore`, CI chạy `docker history` + grep pattern secret, pino redact `authorization`, `cookie`, `password`.
7. **Ảnh visual Login lệch** vì bỏ nút Discord (thiết kế Stitch vẫn còn). Giảm thiểu: chủ dự án xóa Discord trên Stitch rồi chạy `stitch-sync`; trong lúc chờ, ghi rõ chênh lệch trong báo cáo visual, **không nới ngưỡng**.
8. **Repo public** làm lộ IP VPS và domain trong tài liệu. Chấp nhận được (không có secret); chủ dự án có thể chuyển repo sang private, khi đó GHCR cần token để pull.

## 7. Test Plan
- `<TEST_CMD>` = `pnpm check`. Chạy thêm `pnpm e2e` và `pnpm visual` khi sửa UI, SDK, bridge hoặc hosting.
- Mới:
  - `pnpm prod:smoke`: build 2 image, dựng compose prod local (cert tự ký, hosts `play.local.test`/`g-*.games.local.test`), chạy Playwright smoke gồm trang chủ, mở game, preroll mock, đăng ký bằng email (mailpit), upload build qua Caddy đến API theo D30.
  - Lighthouse CI chạy trong `pnpm e2e --project=perf`.
- Test bắt buộc thêm:
  - hosting: bảng pattern/origin ở Risk 2; CSP không chứa `apiOrigin`.
  - game-edge: tin proxy theo allowlist; header của `.wasm.br` và `index.html` khi chạy sau proxy.
  - api: upload stream (quá cỡ bị từ chối, sai MIME, bị hủy giữa chừng); Discord không còn trong danh sách provider; xóa tài khoản và xuất dữ liệu; tuổi < 13 bị chặn; thỏa thuận phát hành là bắt buộc.
  - worker: job tính trending và badge; synthetic check gửi mail khi fail 2 lần (giả lập SMTP).
  - sdk/bridge: 3 API mới; giới hạn tần suất event error; event launch.
  - E2E: studio preview → gửi duyệt → QA duyệt → rollback; người chơi báo lỗi game; admin featured và house ad hiện khi không có quảng cáo lấp.
- Sau deploy: `curl -fsS https://play.demover.site/api/health`; Playwright smoke với `E2E_BASE_URL=https://play.demover.site` (game load từ `g-*.demotevi.space`).
- Live browser: chỉ dùng Playwright headless (đã duyệt theo D12). Smoke production chạy sau mỗi lần deploy.

## 8. What We Will NOT Do
- Không dùng Cloudflare Workers/R2, không k8s, không multi-region, chưa có staging riêng (một môi trường production).
- Không làm H5 ads thật (D18), IAP, bạn bè, multiplayer, plugin engine khác.
- Không làm backup định kỳ (D27, ghi nợ). Không dùng Sentry/GlitchTip (D23), không sửa bản ghi hay rule Cloudflare không thuộc dự án.
- Không sửa thiết kế Stitch từ code; không nới ngưỡng visual.

## 9. Execution Mode & Slices
`neon-teamwork` chia làm 3 wave; mỗi worker một worktree, Postgres DB, Redis prefix, bucket và cổng riêng (AGENTS.md).

| Wave | Slice | Owns | MUST NOT TOUCH | DONE WHEN |
|---|---|---|---|---|
| 1 (song song) | **T1** | `packages/hosting/**`, `apps/game-edge/**`, `apps/web/next.config.ts`, web game page + dev player, `apps/web/public/sdk` (pipeline copy) | `apps/api/src/studio/**`, `infra/**`, `packages/sdk/src/**` | `pnpm check` xanh; test bảng origin; `pnpm e2e` xanh với pattern `http://g-{gameId}.games.localhost:8787` |
| 1 | **T2** | `infra/docker-compose.dev.yml`, `.github/workflows/ci.yml`, `apps/api/src/studio/uploads.ts` (+ web upload form), `apps/worker/src/runner.ts` (phần storage), `packages/hosting/src/storage.ts` (file mới) | `packages/hosting/src/{paths,headers}.ts` | CI chạy với RustFS; E2E (c) upload → duyệt xanh |
| 1 | **T5** | `packages/{sdk,protocol,host-bridge}/src/**`, `apps/api/src/events/**`, studio analytics panel | auth, studio upload | Test SDK/bridge mới xanh; E2E event error/launch xanh |
| 2 (tuần tự) | **T3** rồi **T4** | T3: `apps/api/src/auth/**`, `apps/web/app/[locale]/(auth)/**`, `(legal)/**`, migration của T3. T4: `apps/api/src/{studio,qa,catalog}/**`, `apps/worker/src/{stats,build}/**`, `apps/web/app/[locale]/{studio,admin}/**`, trang chủ, migration của T4 | Slice làm sau không sửa migration của slice làm trước | Test và E2E của từng slice xanh; `pnpm visual` không tệ hơn mức hiện tại (trừ Risk 7) |
| 3 (tuần tự) | **T6** rồi **T7** | T6: Dockerfiles, `infra/{docker-compose.prod.yml,Caddyfile}`, `scripts/**`, pino/health, `lighthouserc.json`. T7: `.github/workflows/release.yml`, `infra/{deploy,bootstrap-vps}.sh`, README deploy | Logic nghiệp vụ | T6: `pnpm prod:smoke` xanh. T7: **chủ dự án duyệt** bootstrap và lần deploy đầu; health production 200 và smoke production xanh |

### Command Runbook
- Wave 1: `Use neon-teamwork to execute Wave 1 (T1, T2, T5) from docs/specs/2026-12-04-v1.1-prod-alignment/SPEC.md.`
- Wave 2: `Use neon-slice to execute Slice T3 from docs/specs/2026-12-04-v1.1-prod-alignment/SPEC.md.` rồi tới `... Slice T4 ...`
- Wave 3: `Use neon-slice to execute Slice T6 ...` rồi tới `... Slice T7 ...`
  - Bản `/goal`: `/goal Execute Slice T6 from docs/specs/2026-12-04-v1.1-prod-alignment/SPEC.md with neon-slice: pnpm check and pnpm prod:smoke pass and a new test covers the change.`
- Review: `Use neon-review to audit the combined diff against docs/specs/2026-12-04-v1.1-prod-alignment/SPEC.md and DECISIONS.md (verify with pnpm check && pnpm e2e).`
- Fix: `Use neon-fix to resolve the Severity 1-2 findings in REVIEW.md against docs/specs/2026-12-04-v1.1-prod-alignment/SPEC.md (test-first, verify with pnpm check).`
- Kẹt 2 lần liên tiếp: `/boost Fix <bug> at <file:line>; repro: <repro>; verify with pnpm check`. Sau 3 vòng thì quay lại `neon-plan`.
- Ship: `Use neon-ship to filter temporary files, update docs, and open a Draft PR.` Sau đó merge: `Use neon-merge to merge into main, sync local, and clean up the worktree.`

## 10. Chủ dự án cần làm
1. ~~Mở khóa SSH key~~ (đã xong). ~~Backup~~ (hoãn theo D27).
2. Xóa nút Discord trên màn Login trong Stitch (Risk 7). Thêm redirect URI cho Google OAuth (đã hướng dẫn).
3. (Tùy chọn) đăng ký uptime check miễn phí bên ngoài, ví dụ UptimeRobot, cho `https://play.demover.site/api/health`.
4. Khi tới T7: duyệt các lệnh bootstrap VPS, duyệt việc thêm GitHub Secrets, và xác nhận lần deploy đầu tiên.
