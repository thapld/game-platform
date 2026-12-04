# SPEC: Game Portal MVP v1 (portal, SDK, studio, QA, tài khoản và thành tích)

> Trạng thái: **CHỜ DUYỆT**. Chưa viết code cho tới khi chủ dự án OK.
> Tài liệu liên quan: `DECISIONS.md` (D1–D12), `docs/research/2026-12-04-game-portal-architecture.md`, `design/stitch/` (16 màn).

## 1. Goal
Dựng một portal game HTML5 chạy được từ đầu đến cuối và triển khai được lên VPS, cụ thể:
- Studio upload build client; QA duyệt rồi phát hành.
- Người chơi tìm game và chơi trong iframe sandbox, có quảng cáo qua SDK.
- Người chơi đăng nhập (Google, email), nhận thành tích và XP, lưu game, lưu tiến độ lên cloud, lên bảng xếp hạng.
- Toàn bộ UI theo thiết kế Stitch "Kinetic Play".

## 2. Codebase Map (hiện tại) & các file rủi ro nhất
Repo hiện chỉ có tài liệu và thiết kế, **chưa có dòng code nào**.
```
docs/research/2026-12-04-game-portal-architecture.md   kiến trúc + nguồn (mục 4.4 giao thức, 8.4 backend studio)
design/stitch/DESIGN.md, tokens.json, components/       design system Kinetic Play
design/stitch/<screen>-{desktop,mobile}/*.stripped.html 16 màn: home, browse, game, login, profile, ad-overlay, studio, admin-qa
design/stitch/images/                                    ảnh mẫu trích từ Stitch
scripts/stitch-sync.sh                                   kéo thiết kế mới nhất từ Stitch (tự phát hiện màn mới)
DECISIONS.md                                             quyết định đã chốt
.gitignore                                               bỏ qua bản export Stitch gốc 2–10MB
```
Top 3 file rủi ro nhất (file sẽ tạo mới):
1. `packages/host-bridge/src/channel.ts:1`: handshake `MessageChannel` và kiểm tra origin. Viết sai ở đây là rò user token hoặc bị giả mạo lệnh.
2. `apps/worker/src/build/extract.ts:1`: giải nén zip do studio upload. Rủi ro zip-slip, zip bomb, MIME sai, header nén Unity sai.
3. `packages/hosting/src/headers.ts:1`: tính header phục vụ game (`Content-Encoding`, `application/wasm`, CSP `connect-src`/`frame-ancestors`). Dùng chung cho game-edge (Node) ở cả dev và prod; sau này nếu chuyển sang Cloudflare Worker thì vẫn dùng lại được.

## 3. Kiến trúc v1 (tóm tắt)
```
apps/web         Next.js App Router: portal công khai + /studio + /admin, next-intl (en mặc định, vi), Tailwind preset từ Stitch
apps/api         Fastify + zod + Drizzle; Better Auth; JWKS; REST /v1/*
apps/worker      BullMQ (Redis): xử lý build, tính số liệu ngày, chia doanh thu
apps/game-edge   Node service phục vụ file game từ object storage S3-compatible (RustFS trên VPS), áp header từ packages/hosting; Cloudflare CDN cache phía trước (D16)
packages/protocol  zod schema cho message SDK↔bridge + type dùng chung
packages/sdk       Game SDK (window.GPSDK), bundle ESM + IIFE, không có dependency runtime
packages/host-bridge  chạy trong portal: handshake, ads, banner, auth prompt, settings, gửi event
packages/hosting   resolve key, tính header, CSP từ manifest game
packages/db        Drizzle schema tách file theo domain + migrations
packages/ui-tokens Tailwind preset từ tailwind.config của Stitch
packages/sample-game  game HTML5 mẫu tích hợp đủ SDK (dùng cho E2E và làm tài liệu)
plugins/unity      .jslib + C# wrapper + WebGL template
infra/             docker-compose.dev.yml, docker-compose.prod.yml, Caddyfile
```
Domain (cấu hình qua env, D19–D20): production dùng `PORTAL_ORIGIN=https://play.demover.site`, API ở `/api` cùng host, `SDK_URL=https://play.demover.site/sdk/v1.js`, `GAME_ORIGIN_PATTERN=https://g-{gameId}.demotevi.space`. Khi dev: portal `http://localhost:3000` (Next proxy `/api` sang Fastify `:4000`), game `http://g-{gameId}.games.localhost:8787`. Trên VPS: Caddy dùng Origin Certificate trong `infra/certs/`, route `play.demover.site` (`/api/*` → api, còn lại → web) và `*.demotevi.space` → game-edge.

### 3.1 Hợp đồng SDK v1 (`window.GPSDK`)
| Module | API |
|---|---|
| core | `init(): Promise<void>`, `environment: 'local'\|'portal'\|'disabled'`, `systemInfo` (`countryCode, locale, device, applicationType`) |
| game | `loadingStart/Stop`, `gameplayStart/Stop`, `happytime`, `settings {muteAudio}`, `addSettingsChangeListener` |
| ad | `requestAd('midgame'\|'rewarded', {adStarted, adFinished, adError})`, `hasAdblock()`, mã lỗi `adsDisabled\|unfilled\|adblock\|adCooldown\|other` |
| banner | `requestBanner({id, width, height, x, y})`, `clearBanner(id)`, `clearAllBanners()`; chỉ nhận kích thước chuẩn 300x250, 728x90, 320x50, 300x600 |
| user | `isUserAccountAvailable`, `getUser()`, `showAuthPrompt()`, `getUserToken()`, `addAuthListener` |
| achievements | `unlock(id)`, `progress(id, value)`, `list()` |
| data | `getItem/setItem/removeItem/clear`, đồng bộ khi đã đăng nhập; khách thì lưu localStorage |
| leaderboard | `submitScore(boardId, score)`, `getTop(boardId, {limit})`, `getAround(boardId)` |

- **Môi trường:** SDK xác định chế độ `portal` **chỉ khi** nhận được handshake từ origin portal hợp lệ. Chế độ `local` áp dụng cho localhost/127.0.0.1 hoặc khi có `?useLocalSdk=true`; ở chế độ này SDK trả dữ liệu giả, giả lập tình huống qua query param và có overlay debug. Còn lại là `disabled`, mọi lệnh gọi đều ném lỗi.
- **Giao thức:** dùng `{v:1, id, type, payload}` qua `MessageChannel` port; port được gửi đúng một lần, kèm targetOrigin chính xác. Mọi request có timeout 10s; payload sai schema zod thì bỏ.
- **Quảng cáo:** dùng interface `AdProvider` với các implementation `mock` (dev/E2E), `h5` (Google Ad Placement API: `adBreak`/`adConfig`) và `house` (dự phòng khi không lấp được). Cooldown midgame mặc định 180s, cấu hình được, rewarded cũng tính vào cooldown.

### 3.2 Iframe & hosting
- Iframe: `sandbox="allow-scripts allow-same-origin allow-pointer-lock allow-forms allow-popups allow-popups-to-escape-sandbox"`, `allow="fullscreen; autoplay; gamepad"`. Game chạy trên origin `{gameId}.<cdn>`, khác hẳn registrable domain của portal.
- Đường dẫn object: `games/{gameId}/{buildId}/...`. Mỗi build có `__manifest.json` chứa danh sách file, domain backend đã khai báo và tham số CSP.
- Header bắt buộc:
  - `.wasm` → `application/wasm`.
  - `.gz`/`.br` → `Content-Encoding` tương ứng, `Content-Type` theo file gốc.
  - CSP: `frame-ancestors <PORTAL_ORIGIN>`; `connect-src 'self' <domain backend đã khai báo>` (SDK gọi API qua bridge, xem mục 9.1); `script-src 'self' <SDK_URL> 'unsafe-eval' 'wasm-unsafe-eval'` (Unity cần).
  - `index.html` cache ngắn; asset `max-age=31536000, immutable`, vì `buildId` thay đổi theo mỗi bản upload.

### 3.3 Dữ liệu (packages/db, mỗi domain một file)
- `auth.ts`: bảng của Better Auth. `users` có thêm `username, level, xp, role (player\|studio\|qa\|admin)`.
- `catalog.ts`: `games` (slug, title/description dạng jsonb `{en, vi}`, category, tags, controls, coverUrl, status, liveBuildId, studioId), `categories`.
- `studio.ts`: `studios` (có `refCode`), `studio_members`, `builds` (version, size, status `uploaded\|checking\|in_review\|changes_requested\|approved\|rejected`, kết quả check, ghi chú review), `game_backend_domains`.
- `player.ts`: `favorites`, `likes`, `ratings`, `play_sessions` (bắt đầu/kết thúc, thời lượng), `achievements_def`, `achievements_user`, `cloud_data` (userId, gameId, key, value jsonb, tối đa 1MB mỗi game).
- `leaderboard.ts`: `leaderboards_def` (min/max/sort), `scores`. Redis ZSET dùng làm cache top.
- `events.ts`: `events` (partition theo ngày), `daily_game_stats`, `revenue_imports`, `revenue_allocations`.

### 3.4 Các quy tắc nghiệp vụ v1
- **XP/cấp:** XP chỉ đến từ thành tích (studio khai báo, giá trị 10–500 XP). XP cần để lên cấp tiếp theo `= 200 × level + 200` (ví dụ cấp 14 cần 3.000 XP, khớp thiết kế "2,480 / 3,000 XP").
- **"Đang chơi":** SDK gửi heartbeat 30s một lần khi đang trong `gameplayStart`. Số người đang chơi lấy từ Redis key có TTL 90s, đếm theo game.
- **Chia doanh thu (D4):** admin upload CSV doanh thu theo ngày. Worker phân bổ theo số impression quảng cáo của từng game và từng nguồn traffic (`portal` hoặc `studio`, nhận diện bằng `?ref=<studio refCode>` lưu trong session) rồi chia 50/50 hoặc 100%. Dashboard studio hiển thị "doanh thu ước tính" tách theo 2 nguồn.
- **Check tự động khi upload (mục kiểm tra trên màn Admin QA):** kích thước tối đa `MAX_BUILD_MB` (mặc định 30); có `index.html` ở gốc; nạp SDK; không có link tuyệt đối ra domain chưa khai báo (quét tĩnh `href`/`window.open`/`location`); không có ad SDK của bên thứ ba (danh sách domain bị cấm). Các check lúc chạy (đã gọi `init`, `loadingStop`, `gameplayStart`) được ghi lại khi QA chơi thử bản preview.

## 4. Files Touched
**Tạo mới:** toàn bộ `apps/*`, `packages/*`, `plugins/unity/*`, `infra/*`, `e2e/*`, `package.json`, `pnpm-workspace.yaml`, `turbo.json`, `tsconfig.base.json`, `eslint.config.js`, `.github/workflows/ci.yml`, `.env.example`, `README.md`.
**Sửa:** `.gitignore` (thêm build output), `docs/research/...architecture.md` (chỉ cập nhật liên kết tới spec).
**Không sửa:** `design/stitch/**` (chỉ cập nhật qua `scripts/stitch-sync.sh`), `DECISIONS.md` (chỉ ghi thêm).

## 5. Risks (cao → thấp)
1. **Bảo mật bridge và iframe.** Giảm thiểu: test đơn vị cho từng nhánh từ chối (origin `"null"`, origin là tiền tố, source sai, schema sai, gửi port lần hai), test E2E với một trang độc giả lập game khác.
2. **Upload zip độc hại.** Giảm thiểu: chặn path traversal, giới hạn số file (≤ 5.000) và tổng dung lượng sau giải nén (≤ 5× `MAX_BUILD_MB`), chạy trong worker riêng, có test fixture độc hại.
3. **Phạm vi lớn (D8)** nên dễ trễ. Giảm thiểu: chia slice dọc, mỗi slice tự deploy được; leaderboard, banner, Unity để cuối và có thể cắt mà không vỡ phần còn lại.
4. **Thiếu thiết kế** cho leaderboard, vị trí banner, đăng ký/quên mật khẩu, trang tài liệu SDK, upload wizard, chi tiết game trong Studio. Giảm thiểu: dựng tạm từ component của design system và đánh dấu `TODO(design)`; gửi danh sách màn còn thiếu để bổ sung trên Stitch trước khi làm S6/S7.
5. **Tài khoản H5 Games Ads chưa được duyệt** và không chạy trên localhost. Giảm thiểu: dev/E2E chỉ dùng provider `mock`; provider `h5` chỉ bật bằng cờ cấu hình, test thủ công trên staging.
6. **Unity không chạy được trong CI.** Giảm thiểu: test đơn vị cho JS glue của `.jslib` (giả lập `Module`/`SendMessage`); phần C# được kiểm thủ công bằng một build WebGL mẫu (chủ dự án xác nhận).
7. **So ảnh với Stitch bị lệch** (font, dữ liệu, ảnh). Giảm thiểu: dùng fixture seed trùng nội dung mẫu của Stitch, ngưỡng sai khác điểm ảnh cấu hình được (mặc định ≤ 12%), xuất báo cáo đặt cạnh nhau để người duyệt xem.
8. **Banner phủ lên game** có thể vi phạm chính sách AdSense. Giảm thiểu: v1 chỉ hiển thị banner khi game ở trạng thái `gameplayStop`, ở các kích thước chuẩn; kiểm tra lại chính sách trước khi bật `h5`.

## 6. Test Plan
- `<TEST_CMD>` = `pnpm check` (`turbo run lint typecheck test`, gồm Vitest unit và integration; API test chạy với Postgres/Redis của `docker compose -f infra/docker-compose.dev.yml`).
- `<E2E_CMD>` = `pnpm e2e` (Playwright, khởi động web + api + game-edge + worker; dùng `packages/sample-game`).
- `<VISUAL_CMD>` = `pnpm visual`: render 16 file `design/stitch/*/*.stripped.html` thành ảnh tham chiếu, chụp các trang tương ứng của app ở 1280px và 390px với dữ liệu seed, so bằng pixelmatch và xuất báo cáo `e2e/visual-report/index.html`.
- Test bắt buộc thêm mới:
  - protocol: đủ round-trip cho mọi loại message; reject các payload sai.
  - host-bridge: các nhánh từ chối ở Risk 1; cooldown quảng cáo; ghép request/response và timeout.
  - sdk: phát hiện môi trường; giả lập ở chế độ local; mọi module ném lỗi khi `disabled`.
  - hosting: bảng header cho `.wasm`, `.wasm.br`, `.data.gz`, `.js.gz`, `index.html`; CSP sinh từ manifest.
  - worker: zip hợp lệ, zip-slip, zip bomb, thiếu `index.html`, link ngoài, ad SDK lạ.
  - api: auth (Google dùng mock, email); JWT do API ký xác thực được bằng JWKS, sai `aud` thì từ chối; giới hạn cloud data; điểm leaderboard ngoài min/max thì từ chối; thành tích không cộng XP hai lần; công thức lên cấp; chia doanh thu 50/50 và 100%.
  - E2E: (a) khách vào trang chủ → tìm game → chơi → preroll mock → event SDK được ghi; (b) đăng ký email → mở khóa thành tích trong sample-game → hồ sơ hiện XP; (c) studio upload zip → QA chơi preview → duyệt → game xuất hiện trên portal; (d) cloud save còn sau khi reload; (e) gửi điểm leaderboard; (f) đổi EN/VI và dark mode.
- Live browser: **có** (D12), dùng Playwright headless trong CI; báo cáo so ảnh do người duyệt xem.

## 7. What We Will NOT Do (v1)
- Chế độ nhúng URL ngoài, reverse proxy game (D5).
- Bạn bè, presence xã hội, phòng chơi, invite link, instant multiplayer, chat.
- In-game purchase (Xsolla), chi trả tiền cho studio (chỉ hiển thị doanh thu ước tính).
- Launch theo giai đoạn (Basic → Full) theo metric; v1 duyệt xong là phát hành.
- IMA/VAST, Ad Manager, header bidding/Prebid, bán quảng cáo trực tiếp (D7).
- Plugin Construct, Godot, Defold, Cocos, GameMaker; CLI upload và inspector dạng CLI.
- ClickHouse, Kubernetes, multi-region.
- Tự động kéo doanh thu qua AdSense API (v1 import CSV).
- XP từ thời gian chơi, chống gian lận leaderboard bằng mã hóa điểm.

## 8. Execution Mode & Slices
Chế độ đề xuất: **tuần tự bằng `neon-slice`** cho S0–S3 (nền móng dùng chung, schema chung). Sau S3 có **2 wave song song** (`neon-teamwork`) vì các slice chạm thư mục rời nhau; schema DB tách file theo domain nên không xung đột.

| Slice | Nội dung | Owns | MUST NOT TOUCH | DONE WHEN |
|---|---|---|---|---|
| **S0 Foundation** | pnpm + Turborepo, tsconfig/eslint, docker-compose dev (postgres, redis, rustfs, mailpit), CI, `packages/ui-tokens` (preset từ Stitch), khung `apps/web` (layout rail 240px + bottom nav mobile, next-intl en/vi, dark mode), khung `apps/api` (health, Drizzle, migrate), Playwright + `pnpm visual` | gốc repo, `infra/`, `packages/ui-tokens`, `packages/db` (khung), `apps/web` (khung), `apps/api` (khung), `e2e/` (khung) | `design/stitch/**` | `pnpm check` xanh; `pnpm e2e` chạy test smoke trang chủ trống; `pnpm visual` sinh được báo cáo |
| **S1 Hosting & SDK core** | `packages/protocol`, `packages/sdk` (core, game, ad, settings, local mode), `packages/host-bridge` (channel, AdProvider mock/h5/house, cooldown), `packages/hosting`, `apps/game-edge` (Node, dùng cho cả dev và prod), `packages/sample-game` | các thư mục trên | `apps/web/app/**` ngoài trang `/dev/player` | Unit test Risk 1 và bảng header xanh; trang `/dev/player` chạy sample-game qua game-edge; E2E thấy preroll mock và event |
| **S2 Catalog & portal công khai** | API catalog/search (FTS + unaccent + pg_trgm), seed theo dữ liệu Stitch, các trang Trang chủ, Khám phá/Tìm kiếm, Trang game (player + bridge, overlay quảng cáo theo D7, phím điều khiển, game tương tự, chơi ngẫu nhiên), SEO (ISR, sitemap, JSON-LD, hreflang) | `apps/api/src/catalog`, `packages/db/src/schema/catalog.ts`, `apps/web/app/[locale]/(portal)/**` | packages SDK/bridge (chỉ dùng) | E2E (a) xanh; `pnpm visual` cho home, browse, game, ad-overlay đạt ngưỡng |
| **S3 Auth & user module** | Better Auth (Google, email + xác minh + quên mật khẩu; dev/E2E gửi mail qua mailpit, staging/prod qua SMTP trong `.env`), ẩn nút Discord của thiết kế, các trang Đăng nhập/Đăng ký/Quên mật khẩu, JWKS + ký token game, SDK `user` + `showAuthPrompt` qua bridge, vai trò | `apps/api/src/auth`, `packages/db/src/schema/auth.ts`, `apps/web/app/[locale]/(auth)/**`, `packages/sdk/src/user*`, `packages/host-bridge/src/auth*` | catalog | Test API phần auth/JWT xanh; E2E đăng ký → đăng nhập; visual cho login |
| **Wave A (song song)** | **S4 Studio**: tạo studio + duyệt studio, metadata game (en/vi, controls, domain backend, khai báo thành tích và leaderboard), upload presigned → BullMQ xử lý build → manifest; dashboard Studio. **S5 Admin QA**: hàng đợi, kết quả check, nút mở preview, log check lúc chạy, ghi chú, duyệt (publish `liveBuildId`) hoặc yêu cầu sửa | S4: `apps/api/src/studio`, `apps/worker/src/build`, `packages/db/src/schema/studio.ts`, `apps/web/app/[locale]/studio/**`. S5: `apps/api/src/qa`, `apps/web/app/[locale]/admin/**` | S4 và S5 không sửa thư mục của nhau; S5 chỉ đọc schema studio | E2E (c) xanh; test zip độc hại xanh; visual cho studio, admin-qa |
| **Wave B (song song)** | **S6 Player**: thành tích SDK + XP/cấp, hồ sơ, đã lưu, thích/đánh giá, chơi gần đây (từ `play_sessions`), "đang chơi" (Redis). **S7 Data & Leaderboard & Banner**: module `data`, `leaderboard` (API + SDK + tab trên trang game, `TODO(design)`), `banner` (bridge dựng banner theo D7/Risk 8). **S8 Analytics & Revenue**: endpoint nhận event, partition, tổng hợp ngày, số liệu dashboard studio, import CSV doanh thu, link ref, phân bổ 50/50 hoặc 100%. **S9 Unity plugin** | S6: `apps/api/src/player`, `schema/player.ts`, `apps/web/app/[locale]/(portal)/profile/**`, `packages/sdk/src/achievements*`. S7: `apps/api/src/{data,leaderboard}`, `schema/leaderboard.ts`, `packages/sdk/src/{data,leaderboard,banner}*`, `packages/host-bridge/src/banner*`. S8: `apps/api/src/events`, `apps/worker/src/{stats,revenue}`, `schema/events.ts`. S9: `plugins/unity/**` | Không sửa thư mục của slice khác; cần sửa trang game thì nhờ S7 làm tab leaderboard, S6 làm nút thích/lưu ở các component riêng | E2E (b), (d), (e) xanh; test API tương ứng xanh; visual cho profile; test JS glue của Unity xanh và chủ dự án xác nhận build WebGL mẫu chạy được |
| **S10 Hardening & Deploy** | `docker-compose.prod.yml` + Caddy, RustFS + game-edge sau Cloudflare (cache rule cho domain CDN game, wildcard DNS), script backup Postgres, CMP (Google Privacy & messaging), rate limit, header bảo mật cho portal, runbook | `infra/**`, `README.md` | logic nghiệp vụ | Deploy thử lên VPS staging; toàn bộ `pnpm e2e` xanh khi chạy với staging URL |

### Command Runbook
- Từng slice tuần tự: `Use neon-slice to execute Slice S0 from docs/specs/2026-12-04-portal-mvp/SPEC.md.` (lặp lại cho S1, S2, S3, S10)
  - Bản `/goal`: `/goal Execute Slice S1 from docs/specs/2026-12-04-portal-mvp/SPEC.md with neon-slice: pnpm check passes and a new test covers the change.`
- Wave song song: `Use neon-teamwork to execute Wave A (S4, S5) from docs/specs/2026-12-04-portal-mvp/SPEC.md.` rồi tới `Wave B (S6, S7, S8, S9)`.
- Review (thread mới): `Use neon-review to audit the combined diff against docs/specs/2026-12-04-portal-mvp/SPEC.md and DECISIONS.md (verify with pnpm check && pnpm e2e).`
- Fix: `Use neon-fix to resolve the Severity 1-2 findings in REVIEW.md against docs/specs/2026-12-04-portal-mvp/SPEC.md (test-first, verify with pnpm check).`
- Kẹt sau 2 lần fix giống nhau: `/boost Fix <bug> at <file:line>; repro: <repro>; verify with pnpm check`. Sau 3 vòng review/fix thì dừng và quay lại `neon-plan`.
- Ship: `Use neon-ship to filter temporary files, update docs, and open a Draft PR.` Sau đó merge: `Use neon-merge to merge into main, sync local, and clean up the worktree.`

## 9. Bổ sung sau rà soát (2026-12-04): mặc định đề xuất, chờ duyệt cùng spec
Các điểm còn thiếu khi đối chiếu spec với yêu cầu gốc, tài liệu kiến trúc và thiết kế. Mỗi điểm ghi kèm slice phụ trách.
1. **Đường gọi API của SDK (S1, S3):** **mọi** lệnh SDK (data, leaderboard, achievements, events) đều đi qua host-bridge, và bridge gọi API bằng session của portal. Game không bao giờ giữ cookie hay session; nó chỉ nhận JWT khi gọi `getUserToken()` để gửi về backend riêng của studio. Vì vậy CSP `connect-src` của game **không cần `API_ORIGIN`** (sửa lại mục 3.2).
2. **SDK user (S3):** thêm `showAccountLinkPrompt()` và `removeAuthListener()` cho studio đã có sẵn hệ thống tài khoản riêng (docs/research mục 8.2). Thêm `settings.disableChat` để tương thích với CrazyGames.
3. **Studio tự xem trước (S4):** upload xong → check tự động → **studio được chơi thử bản preview** (cùng player và bridge, gắn nhãn "Preview", quảng cáo dùng `mock`), xem kết quả check → bấm "Gửi duyệt". Đây là tương đương Preview của CrazyGames và cũng là công cụ QA local còn thiếu trong yêu cầu gốc.
4. **Vòng đời game (S4, S5):** game đã phát hành vẫn chạy `liveBuildId` cũ trong lúc bản mới chờ duyệt. Admin có thể **rollback** về build trước và **gỡ (delist)** hoặc bật lại game.
5. **Biên tập trang chủ (S2, S5):** trang chủ có hero "Đang hot", "Tiêu điểm hôm nay", badge HOT/MỚI và mục "Thịnh hành". v1 làm như sau:
   - Admin chọn hero và tiêu điểm trong `/admin/featured`.
   - **Thịnh hành** xếp theo số lượt chơi 7 ngày, có trọng số giảm dần.
   - **MỚI** gắn cho game phát hành chưa quá 14 ngày (giống Poki).
   - **HOT** gắn cho top 10% lượt chơi 24 giờ.
6. **Ảnh bìa và thumbnail (S4):** studio upload ảnh bìa (≥ 1280×720) và thumbnail. Worker dùng `sharp` sinh ảnh WebP/AVIF ở nhiều kích thước rồi lưu vào object storage. Portal dùng loader `next/image` trỏ tới CDN.
7. **Lỗi game và tỉ lệ tải (S1, S8):** SDK bắt `window.onerror`/`unhandledrejection` rồi gửi event `error` (có giới hạn tần suất). "Tỉ lệ tải thành công" và "thời gian khởi chạy" trên dashboard Studio tính từ `loadingStart/Stop` cùng event lỗi.
8. **Người chơi báo lỗi game (S6):** thêm nút "Báo lỗi" trên trang game, báo cáo đổ vào hàng đợi của Admin QA.
9. **Pháp lý cho thị trường toàn cầu (S3, S10):**
   - Các trang Điều khoản, Quyền riêng tư, Cookie.
   - Nút **xóa tài khoản** và **xuất dữ liệu** theo GDPR.
   - Studio phải đồng ý **thỏa thuận phát hành**, kèm điều khoản độc quyền trên web như D4, khi tạo studio.
   - Người dưới 13 tuổi không được tạo tài khoản; chưa làm chế độ trẻ em.
10. **House ads (S5):** admin tạo quảng cáo nội bộ (ảnh, tiêu đề, link tới một game trên portal) để hiển thị khi Google không có quảng cáo (D7).
11. **Quan sát hệ thống (S10):** log JSON (pino), theo dõi lỗi (Sentry SDK trỏ tới GlitchTip tự host hoặc Sentry cloud), uptime check, **synthetic check mỗi giờ** mở ngẫu nhiên game đang live (docs/research mục 4.2).
12. **Hiệu năng (S2, S10):** budget cho trang chủ và trang game trên mobile: LCP ≤ 2,5s, JS khởi tạo ≤ 200KB gzip, SDK ≤ 15KB gzip. Đo bằng Lighthouse CI trong `pnpm e2e`.
13. **Cookie và CORS (S0, S3):** API nằm cùng host với portal ở `/api` (D19), nên không cần CORS. Cookie session `HttpOnly; Secure; SameSite=Lax`, **chỉ gắn với host** (không đặt `Domain=.demover.site`, để không lộ sang các dịch vụ khác trên cùng domain). Khi dev dùng proxy `/api` của Next.
14. **CI/CD (S10):** GitHub Actions build image, đẩy lên GHCR, rồi deploy qua SSH bằng `docker compose pull && up -d` có bước migrate.

## 10. Việc chủ dự án cần chuẩn bị (không chặn S0–S2)
- Bổ sung trên Stitch (trước khi làm S4/S6/S7): màn Đăng ký và Quên mật khẩu, upload wizard và trang chi tiết game của Studio, trang Tài liệu SDK, vị trí banner, tab leaderboard. Sửa nhãn "55%" ở dashboard Studio theo D4.
- ~~OAuth Google, SMTP~~ (đã có, lưu trong `.env`). Còn lại: thêm redirect URI cho Google OAuth, tài khoản Cloudflare gói Free (chỉ DNS + CDN) + 2 domain (portal và CDN game), VPS, đăng ký AdSense H5 Games khi portal đã live.
