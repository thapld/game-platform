# Nghiên cứu & đề xuất kiến trúc: Game Portal kiểu CrazyGames

> Ngày: 2026-12-04 · Phạm vi: Web portal + Backend + SDK cho studio
>
> **Về độ tin cậy:** Các dữ kiện có đánh số `[n]` được trích từ 24 nguồn, phần lớn là tài liệu chính thức của CrazyGames, Poki, GameDistribution, Google, Unity, OWASP và Chrome. Bước kiểm chứng chéo tự động (3 agent độc lập cho mỗi nhận định) **không chạy được** vì chạm giới hạn sử dụng. Vì vậy các dữ kiện này đúng như tài liệu viết tại thời điểm đọc nhưng **chưa được đối chiếu chéo**. Phần **"Đề xuất"** là phán đoán kiến trúc của chúng ta, không phải dữ kiện.

---

## 1. Tóm tắt quyết định (TL;DR)

| Hạng mục | Chốt | Lý do ngắn |
|---|---|---|
| Kiến trúc tổng | Monorepo TypeScript: Portal (SSR) + API + Ingest + SDK, chia sẻ `protocol` types | Một ngôn ngữ cho SDK, portal và backend, nên kiểu message SDK↔portal không bị lệch |
| Frontend portal | **Next.js (App Router), SSR/ISR**, TypeScript | SEO cho hàng nghìn trang game. Đã có portal 500+ game dùng stack này [12] |
| Edge/CDN/DNS/WAF | **Cloudflare** (CDN, DNS, WAF, Workers, Images) | Cả CrazyGames [11] lẫn Poki [10] đều dùng Cloudflare |
| Lưu build game | **Cloudflare R2** + custom domain CDN | Không mất phí egress với file build nặng. Mẫu "mỗi game một thư mục có `index.html`" đã được dùng thực tế [13] |
| Origin chạy game | **Domain riêng** (vd. `*.playcdn.net`), mỗi game một subdomain | Bắt buộc nếu iframe dùng `allow-scripts` + `allow-same-origin` [17] |
| Backend API | **Node.js + TypeScript (NestJS hoặc Fastify)**, Docker Compose trên **VPS** | Chia sẻ code với SDK, deploy rẻ (xem mục 7) |
| Chế độ tích hợp | **Chỉ upload build client**; backend studio tự host, khai báo domain | Xem mục 8, 8.4 |
| DB chính | **PostgreSQL** | CrazyGames dùng Aurora (relational) cho dữ liệu lâu dài [9] |
| Cache/realtime state | **Redis** (presence, invite, rate-limit, leaderboard) | CrazyGames dùng Redis/MemoryDB cho dữ liệu ngắn hạn [9] |
| Analytics | **ClickHouse** + hàng đợi (Kafka/Redpanda hoặc Cloudflare Queues) | Hàng triệu event/ngày [9]; cần dashboard cho dev giống Poki [8] |
| Auth người chơi | IdP riêng (OAuth Google/Apple/Facebook) + **JWT RS256, JWKS, TTL 1h, gắn với gameId** | Sao chép đúng mô hình token của CrazyGames [3] |
| Quảng cáo P1 | **Google H5 Games Ads (Ad Placement API `adBreak`)** | Có sẵn interstitial và rewarded, khớp với `midgame`/`rewarded` [14][15][16] |
| Quảng cáo P2+ | **Google IMA SDK + VAST** (Ad Manager), banner hiển thị + header bidding | Kiểm soát mediation. GameDistribution cũng dùng IMA + VAST [19] |
| Giao thức SDK | Game SDK mỏng ↔ **Host Bridge** trên portal, qua `postMessage` + `MessageChannel` | Quảng cáo, đăng nhập và UI nằm ở portal; game không tự hiển thị quảng cáo |
| Thanh toán (P3) | **Xsolla** | Đối tác in-game purchase của CrazyGames [5] |
| Realtime xã hội (P3) | WebSocket gateway (vd. Centrifugo) + Redis | CrazyGames dùng AppSync (GraphQL subscription) [9]; ta tránh lock-in |

---

## 2. CrazyGames làm gì: những điểm cần học

### 2.1 Quy mô & hạ tầng công khai
- Chạy trên AWS từ 2014. Có hơn 3.000 game, hơn 35 triệu người chơi, hơn 2 triệu người dùng mỗi ngày, và hệ thống analytics hàng triệu event/ngày [9].
- Theo case study của Cloudflare: khoảng 50 triệu người dùng/tháng, nằm trong top 500 website, đội khoảng 50 người [11]. Dùng Cloudflare CDN/DNS cho portal và build game; dùng **Workers** để phục vụ các biến thể site (A/B) thay cho backend riêng; dùng **WAF** (chặn khoảng 25 triệu threat/tháng) và **Cloudflare Images** cho thumbnail. **R2 mới đang được cân nhắc**, chưa dùng [11].
- Hệ thống bạn bè (presence, "bạn đang chơi gì", mời realtime) xây trên **AWS AppSync**. Dữ liệu lâu dài (notification) nằm ở **Aurora**, dữ liệu ngắn hạn (invite, trạng thái) nằm ở **Redis**. Dùng AppSync rút thời gian phát triển từ 8 tháng xuống 8 tuần. Lúc công bố mới có 30 game tích hợp, tức tính năng xã hội được bật **theo từng game qua SDK** [9].
- Tham chiếu Poki: khoảng 100 triệu MAU, HTML gốc phục vụ từ **một data center ở Amsterdam**, Workers cá nhân hóa ở edge, cache ratio khoảng 99%. Multiplayer chạy P2P bằng WebRTC, có signaling riêng và TURN của Cloudflare. Hạ tầng quản lý bằng Terraform + GitHub Actions [10].

**Bài học:** quy mô tầm CrazyGames không cần kiến trúc phức tạp. Một origin, CDN mạnh và logic ở edge là đủ. Đội 50 người vận hành được.

### 2.2 Quy trình phát hành (cần sao chép cho Developer Portal)
- **Preview**: dev upload build qua Developer Portal lên môi trường preview (`crazygames.com/preview`), giống hệt production [1]. Có **QA tool** hướng dẫn quá trình nộp và review [5].
- **Basic Launch**: phát hành cho một nhóm người chơi giới hạn trong 7–21 ngày. Kết thúc khi game đã chạy đủ 7 ngày và có ít nhất 500 lượt chơi, hoặc tự kết thúc sau 21 ngày. **Giai đoạn này không có quảng cáo** (lỗi `adsDisabled`) [5][2].
- **Full Launch**: phát hành toàn cầu, yêu cầu "Full Implementation" và Full QA, đồng thời bật monetization [5]. Tiêu chí lên Full Launch gồm thời gian chơi trung bình, retention, tỷ lệ chuyển đổi sang chơi và CTR [5].
- **Sitelock**: game chỉ chạy trên CrazyGames và các site liên kết [1].
- Poki tương tự: ký hợp đồng → QA (có thể lặp nhiều vòng) → Soft Release (bắt buộc, 2–3 tuần, chỉ xuất hiện ở trang category) → Global Release (được đẩy lên homepage, có badge "new" khoảng 2 tuần) [7]. Benchmark là ≥1 quảng cáo/DAU [7].

### 2.3 Mô hình kinh doanh tham chiếu
- **Poki**: dev nhận 100% doanh thu từ traffic họ tự mang đến; traffic từ Poki chia 50/50. Poki yêu cầu **độc quyền trên web** (vẫn được lên Steam, store, console) [8]. Poki còn tặng backend miễn phí: Netlib (multiplayer) và AUDS (lưu dữ liệu) [8].
- Nghiên cứu **không tìm được** con số revenue share chính thức của CrazyGames. Cần hỏi trực tiếp hoặc tìm thêm.

---

## 3. Đặc tả SDK (đối chiếu CrazyGames SDK v3)

### 3.1 Cách nạp & khởi tạo
- CrazyGames nạp một script host sẵn (`sdk.crazygames.com/crazygames-sdk-v3.js`) đặt trong `<head>`, khởi tạo bằng `await SDK.init()`. API dựa trên promise [1].
- **Môi trường** (`SDK.environment`) [1]:
  - `local`: localhost/127.0.0.1, quảng cáo được thay bằng overlay chữ, có thể ép bằng `?useLocalSdk=true`.
  - `crazygames`: chạy trên domain của CrazyGames.
  - `disabled`: domain khác, mọi lệnh gọi đều ném lỗi.
- Ở chế độ local, SDK trả **dữ liệu giả cố định**. Query param dùng để giả lập các tình huống, ví dụ `?user_account_available=false`, `?show_auth_prompt_response=user_cancelled`, `?link_account_response=no`, `?token_response=expired_token` [3].
- `systemInfo` trả về countryCode, locale, device.type, os/browser (định dạng ua-parser-js) và applicationType (`web`/`pwa`/`google_play_store`/`apple_store`) [3].

### 3.2 Các module (đối chiếu đầy đủ)

| Module | API CrazyGames (tham chiếu) | Bản của chúng ta (đề xuất) | Pha |
|---|---|---|---|
| **ad** | `requestAd('midgame'\|'rewarded', {adStarted, adFinished, adError})`. Mã lỗi: `adsDisabled`, `unfilled`, `adblock`, `adCooldown`, `other`. Cooldown midgame khoảng 3 phút, rewarded và preroll cũng tính vào [2]. `hasAdblock()`; game **phải chạy được khi có adblock**, chỉ được khóa nội dung phụ [2]. Dùng banner dự phòng và house ads khi quảng cáo không lấp đầy [2] | Giữ y nguyên ngữ nghĩa. Tần suất do **platform** quyết định, giống Poki [6] và GD [19] | P1 |
| **banner** | Banner, banner responsive vừa container [4] | Banner render **bên ngoài iframe** ở portal; banner trong game thì vẽ overlay theo tọa độ | P2 |
| **game** | `loadingStart/Stop` (Unity không hỗ trợ, Godot không bắt buộc), `gameplayStart/Stop` (không gửi khi mất focus vì platform tự phát hiện), `happytime()` [4] | Giữ nguyên. Thêm `gameLoadingProgress(%)` nếu cần | P1 |
| **game (settings)** | `settings.muteAudio`, `disableChat` + settings listener. Giá trị mute của platform **ghi đè** cài đặt của game [4] | Giữ nguyên | P1 |
| **game (social/multiplayer)** | `updateRoom`, `leftRoom`, listener vào phòng, `inviteLink(params)`, `getInviteParam`, `isInstantMultiplayer` [4] | Giữ nguyên | P3 |
| **user** | `getUser` (null nếu chưa đăng nhập), `showAuthPrompt`, `getUserToken`, `showAccountLinkPrompt`, auth listener, `listFriends` (50/trang, tối đa 1 lần gọi/250ms), `isUserAccountAvailable`. Không dùng `__dangerousUserId` để xác thực [3] | Giữ nguyên | P2 |
| **user token** | JWT **RS256**, TTL 1h, tự refresh. Payload: `userId, gameId, username, profilePictureUrl, iat, exp`. Public key công bố qua JWKS `/.well-known/jwks.json` (kid `ingame-auth`). Server game **phải kiểm tra gameId** [3] | Giữ nguyên, đổi issuer/kid | P2 |
| **data** | Key-value đồng bộ giữa thiết bị: `setItem/getItem/removeItem/clear` [5] | Giữ API kiểu `localStorage`. Lưu theo (userId, gameId), có giới hạn kích thước. Khách vãng lai dùng storage local | P2 |
| **leaderboard** | Có SDK và API [5]. Hàm gửi điểm nhận **cả điểm đã mã hóa lẫn điểm thô** để chống gian lận [6] | Redis sorted set + Postgres; điểm ký HMAC kèm kiểm tra phía server | P2 |
| **achievements** *(thêm mới, theo thiết kế)* | Không có trong tài liệu CrazyGames đã đọc | `unlock(id)`, `progress(id, value)`, `list()`. Danh sách thành tích và XP khai báo trong dev portal; XP cộng dồn vào cấp người chơi | P2 |
| **in-game purchase** | Tích hợp Xsolla và theo dõi đơn hàng [6]; token Xsolla chỉ lấy được trên Preview [1] | Xsolla | P3 |

### 3.3 Plugin cho engine
- CrazyGames có integration **chính thức** cho HTML5, Unity, GameMaker, Construct3, Godot, Cocos; **bên thứ ba** viết plugin cho GDevelop, Defold, Wonderland. Engine khác dùng bản HTML5 [5].
- **Thứ tự làm đề xuất:** HTML5 (lõi) → Unity (`.jslib` + C# wrapper; CrazySDK tự pause game khi có quảng cáo [2]) → Construct 3 addon → Godot (`JavaScriptBridge`) → Defold extension → Cocos/GameMaker. Mọi plugin chỉ là lớp vỏ mỏng gọi SDK HTML5.

### 3.4 Công cụ QA local
- Tham chiếu **Poki Inspector**: chạy một thư mục có `index.html` như thể đang live, có log sự kiện. Kèm **CLI upload** dùng được trong CI [8].
- Tham chiếu GameDistribution: có debug console `gdsdk.openConsole()` [19].
- **Đề xuất:** chế độ `local` của SDK có overlay debug (log sự kiện, giả lập quảng cáo, giả lập user/token qua query param như CrazyGames [3]), cộng thêm CLI `npx <brand>-cli dev ./build` (inspector) và `upload` (CI).

---

## 4. Kiến trúc tổng thể (đề xuất)

```
                        ┌──────────────── Cloudflare (DNS, CDN, WAF, Workers, Images) ────────────────┐
                        │                                                                              │
  Người chơi ──► portal.example.com (Next.js SSR/ISR)          *.playcdn.net  (R2: build game)          │
                 ├─ Trang game: <iframe sandbox src="https://{gameId}.playcdn.net/v{n}/index.html">    │
                 ├─ Host Bridge (JS): ads (H5 Ads/IMA), auth UI, banner, settings, analytics          │
                 │        ▲  postMessage / MessageChannel (protocol v1)                               │
                 │        ▼                                                                           │
                 │   Game + Game SDK (sdk.example.com/sdk-v1.js)                                       │
                        └──────────────────────────────────────────────────────────────────────────────┘
                                 │ REST/JSON                         │ beacon events
                                 ▼                                   ▼
                     API (NestJS, container)               Ingest (Worker) → Queue → ClickHouse
                     ├─ catalog / search                   (dashboard cho dev: playtime, conversion,
                     ├─ auth + JWKS + token phát cho game    lỗi, doanh thu — giống Poki [8])
                     ├─ data (cloud save), leaderboard
                     ├─ developer portal: upload, review, launch
                     └─ payouts / revenue share
                          │            │
                     PostgreSQL      Redis         Worker xử lý build (validate, set header, scan)
```

### 4.1 Web portal
- **Next.js App Router + ISR**: trang game, trang category và tag được dựng tĩnh, revalidate khi catalog đổi. Mỗi game có template title/meta riêng; gọi Google Indexing API khi thêm game mới (một portal thực tế đã làm vậy [12]). Thêm JSON-LD `VideoGame`, sitemap phân trang và hreflang nếu đa ngôn ngữ.
- **Tìm kiếm:** MVP dùng Postgres full-text + trigram. Khi catalog trên khoảng 2.000 game hoặc cần gõ sai vẫn ra kết quả thì chuyển sang Meilisearch/Typesense.
- **A/B và cá nhân hóa ở edge** bằng Cloudflare Workers, như CrazyGames [11] và Poki [10].

#### 4.1.1 Thiết kế UI: bắt buộc theo Stitch "Kinetic Play"
- Nguồn thiết kế: `design/stitch/` (đồng bộ bằng `scripts/stitch-sync.sh`). Gồm 3 màn hình: Trang chủ, Trang game, Hồ sơ & thành tích; mỗi màn có bản desktop 1280 và mobile 390.
- **Stack UI:** Tailwind CSS. Copy `tailwind.config` từ HTML của Stitch thành preset dùng chung (`packages/ui-tokens`). Font Chivo, Outfit, Spline Sans Mono tải bằng `next/font`. Icon dùng Material Symbols Outlined; khi build production nên subset hoặc chuyển sang SVG để giảm dung lượng tải.
- **Layout:** desktop có rail thể loại cố định 240px bên trái. Dưới 768px, rail chuyển thành drawer và có thanh điều hướng dưới cùng (Trang chủ, Thịnh hành, Hồ sơ).
- Token dark mode đã có nhưng **chưa có màn hình dark**.
- **Tính năng mà thiết kế ngầm yêu cầu (vượt ngoài phạm vi SDK của CrazyGames):**
  - Cấp và XP người chơi; **huy hiệu/thành tích theo từng game** (ví dụ "Hoàn thành 10 vòng đua liên tiếp trong Neon Drift 2099"). → Cần thêm **module `achievements` trong SDK** (`unlock(id)`, `progress(id, n)`) và khai báo danh sách thành tích trong dev portal.
  - Game đã lưu (yêu thích), lượt thích, đánh giá sao, "Chơi gần đây" kèm thời lượng và nút "Chơi tiếp" (suy ra từ event `gameplayStart`/`gameplayStop`), số người "đang chơi" realtime (presence), nút "Chơi ngẫu nhiên".
  - Mỗi trang game có mục "Phím điều khiển" → thêm trường `controls` vào metadata game trong dev portal.
- **Thiết kế còn thiếu:** trang category/tìm kiếm, đăng nhập/đăng ký, overlay quảng cáo, cổng cho studio, trang admin QA. Toàn bộ copy hiện là **tiếng Việt**, trong khi thị trường đã chốt là **global** → cần i18n (`next-intl`) ngay từ đầu.
- Tên game trong thiết kế chỉ là dữ liệu mẫu, một số trùng game có thật (vd. "Moto X3M", "Smash Karts"). Thay bằng game thật của portal khi có.

### 4.2 Hosting game (phần dễ hỏng nhất)
- Mỗi game một thư mục có phiên bản, `index.html` làm entry [13]. Asset gắn hash hoặc version, cache dài hạn. `index.html` cache ngắn. **Không cache response lỗi**. Kiểm thử qua đúng URL CDN công khai [13].
- **Unity WebGL:** phải gửi `Content-Encoding` khớp với định dạng nén lúc build (`.gz` → `gzip`, `.br` → `br`) và `Content-Type: application/wasm` cho `.wasm` [20]. Brotli chỉ được giải nén native qua HTTPS [20]. Tránh "decompression fallback" vì load chậm và mất streaming [20]. Nếu server tự nén thì build phải đặt Compression = Disabled [20]. **→ Worker xử lý build phải gán metadata `Content-Encoding`/`Content-Type` cho từng object trên R2 dựa theo đuôi file.**
- Các lỗi hay gặp khi host lại build: tên file phân biệt hoa thường, domain asset bị hardcode, thiếu MIME, lỗi nạp WASM, header nén sai, CORS, đường dẫn tuyệt đối từ root hỏng khi game nằm trong thư mục con, service worker giữ file cũ [13]. **→ Validator tự động ở bước upload kèm synthetic monitoring định kỳ** [13].

### 4.3 Iframe sandbox & bảo mật
- Sandbox rỗng chặn script, form, plugin, ép origin về `null` và chặn điều hướng trang cha [17]. Bật lại từng quyền: `allow-scripts`, `allow-same-origin`, `allow-forms`, `allow-popups`, `allow-pointer-lock`, ... [17].
- **Cấm** dùng `allow-scripts` + `allow-same-origin` nếu nội dung game cùng origin với portal, vì khi đó game có thể tự gỡ sandbox [17]. **→ Game chạy trên domain khác hẳn (khác registrable domain), mỗi game một subdomain** để game không đọc được storage của nhau và không chạm được cookie của portal. Đây là đề xuất của chúng ta.
- Gợi ý thuộc tính: `sandbox="allow-scripts allow-same-origin allow-pointer-lock allow-forms allow-popups allow-popups-to-escape-sandbox"` + `allow="fullscreen; autoplay; gamepad; clipboard-write"`. Trên origin game đặt `Content-Security-Policy: frame-ancestors https://portal.example.com https://preview.example.com`. Đây là **sitelock phía server**, bổ sung cho check domain trong SDK (cơ chế `disabled` [1]).
- CSP và sandbox là hai lớp phòng thủ bổ sung cho nhau [17].

### 4.4 Giao thức SDK ↔ Host Bridge (postMessage)
Các quy tắc bắt buộc theo OWASP và Chrome:
- Bên gửi chỉ định **đúng origin đích**, không dùng `'*'`. Đặc biệt quan trọng khi gửi user token từ portal xuống game [22].
- Bên nhận **kiểm tra `event.origin` trước khi làm bất cứ việc gì**. Thiếu bước này là lỗ hổng mức cao [22].
- **Không** so origin bằng `startsWith`, `includes`, `endsWith`, `indexOf` hay `split('.')`, vì `https://app.example.com.attacker.example` sẽ lọt qua [21][22]. So khớp chính xác hoặc dùng allowlist.
- Frame bị sandbox gửi origin là chuỗi `"null"`. Hai origin opaque khác nhau đều thành `"null"`, nên **phải từ chối `"null"`**. Thay vào đó kiểm tra `event.source === iframe.contentWindow` hoặc dùng **`MessageChannel` riêng** [17][21].
- Coi payload là không tin cậy kể cả khi đến từ origin hợp lệ. Không đưa vào `eval` hay `innerHTML` [22].

**Thiết kế đề xuất:**
1. Host Bridge tạo `MessageChannel`, gửi `port2` vào iframe **một lần duy nhất** bằng `postMessage({type:'sdk:handshake', v:1}, 'https://{gameId}.playcdn.net', [port2])`. Từ đó mọi lệnh đi qua port riêng, không nghe `window.message` chung nữa.
2. Mọi message có dạng `{ v: 1, id: <uuid>, type: 'ad.request' | 'game.gameplayStart' | ..., payload }`. Lệnh cần trả lời thì dùng `id` để ghép request với response, có timeout. Sự kiện phát từ portal xuống (ví dụ `settings.changed`, `auth.changed`, `ad.started/finished`) có `type` riêng.
3. Schema định nghĩa bằng **zod** trong `packages/protocol`, dùng chung cho SDK, bridge và backend. Payload sai schema thì bỏ.
4. **Quảng cáo luôn render ở portal** (overlay đè lên iframe). Game chỉ nhận `adStarted`/`adFinished`. Phần thưởng rewarded do bridge xác nhận; game có backend thì xác thực qua server.

### 4.5 Ad stack
- **H5 Games Ads (AdSense)** dùng Ad Placement API gồm đúng hai hàm `adBreak()` và `adConfig()`. Google quyết định lúc nào thực sự hiện quảng cáo [16]. Có các loại `preroll` (1 lần mỗi lần tải trang), `start`/`next` (interstitial) và `reward` [16]. `adBreakDone` **luôn được gọi**, kể cả khi không có quảng cáo. Gọi `adBreak` khi đang có quảng cáo khác sẽ lỗi, nên bridge phải xếp hàng hoặc từ chối [16]. Chạy được trên web và WebView [14][15].
- **Chính sách:** không chèn full-screen khi đang chơi liên tục, ngay sau khi người chơi đóng quảng cáo khác, hay sau mỗi thao tác. **Được phép** chèn khi chuyển từ catalog vào game, phù hợp cho preroll lúc vào game [14][15]. Phần thưởng rewarded không được có giá trị quy ra tiền [16].
- **Ánh xạ:** `midgame` → `adBreak({type:'next'})`, `rewarded` → `adBreak({type:'reward', beforeReward, adViewed, adDismissed})`. Cooldown nhất quán với mã `adCooldown` [2].
- **Pha 2: Google IMA SDK** (client-side, mọi ad server chuẩn VAST, gồm AdDisplayContainer, AdsLoader, AdsRequest, AdsManager) [18]. Trên mobile **không autoplay được**, phải khởi tạo từ một thao tác của người dùng [18]. Sự kiện `CONTENT_PAUSE/RESUME_REQUESTED` ánh xạ sang `adStarted/adFinished` [18]. GameDistribution cũng làm như vậy và còn phát các sự kiện consent GDPR [19].
- **Lỗ hổng nghiên cứu:** chưa đọc được nguồn về Prebid/header bidding cho banner, cũng như CMP/consent (GDPR/TCF, COPPA cho chế độ trẻ em). Cần nghiên cứu bổ sung trước pha 2.

### 4.6 Backend services (module hóa trong một API, tách sau)
- `catalog`: game, category, tag, asset, phiên bản build.
- `developer`: studio, thành viên, upload (presigned URL lên R2), review ticket, trạng thái launch (`draft → preview → in_review → basic_launch → full_launch → delisted`), tiêu chí chuyển trạng thái theo playtime, retention, conversion, CTR [5].
- `identity`: tài khoản người chơi, OAuth, session portal (cookie httpOnly trên domain portal), **cấp token cho game** (RS256, `aud = gameId`, TTL 1h) và JWKS [3].
- `gamedata`: cloud save dạng KV (Postgres JSONB, giới hạn kích thước theo game).
- `leaderboard`: Redis ZSET + snapshot vào Postgres.
- `analytics/ingest`: event SDK (`loading*`, `gameplay*`, `ad.*`, error) → Worker → Queue → ClickHouse. Dashboard cho dev gồm người chơi, thời gian chơi, chuyển đổi load→play, lỗi 24h và doanh thu, giống Poki [6][8].
- `revenue`: doanh thu quảng cáo theo game. Chia theo nguồn traffic giống Poki [8] nếu muốn hút studio, cần attribution qua link giới thiệu.

---

## 5. Cấu trúc repo đề xuất

```
apps/
  portal/          Next.js: site công khai + /developer (dev portal) + /admin (QA)
  api/             NestJS: REST API
  ingest/          Cloudflare Worker: nhận event
  build-worker/    xử lý zip: validate, set metadata R2, sinh manifest
packages/
  protocol/        zod schema + types của message SDK↔bridge
  sdk/             Game SDK (bundle nhỏ, không dependency)
  host-bridge/     chạy trong portal: ads, auth UI, banner, settings
  cli/             inspector local + upload (dùng được trong CI)
plugins/
  unity/  construct3/  godot/  defold/
infra/             Terraform (Cloudflare + cloud provider)
```
Công cụ: pnpm + Turborepo, Vitest/Playwright (E2E chạy game mẫu trong iframe thật), GitHub Actions.

---

## 6. Lộ trình MVP

> **Đã được thay thế:** phạm vi v1 thực tế nằm trong `docs/specs/2026-12-04-portal-mvp/SPEC.md` (D8 kéo một phần pha 2 lên v1). Các pha dưới đây chỉ còn để tham khảo.

**Pha 1: Chơi được và có quảng cáo**
- Portal: catalog, category, search, trang game, SEO (ISR, sitemap, JSON-LD).
- Hosting: upload zip → validator → R2 với header chuẩn (gồm Unity) → URL preview.
- SDK lõi: `init`, `environment`, game events, `settings.muteAudio`, `ad` (H5 Games Ads), `hasAdblock`. Chế độ local có overlay debug.
- Developer portal cơ bản và trang admin QA thủ công. Plugin HTML5 + Unity.

**Pha 2: Tài khoản và giữ chân người chơi**
- Tài khoản người chơi, `user` module và token JWT/JWKS, `data` (cloud save), leaderboard, banner.
- Launch theo giai đoạn (Basic → Full) tự động bằng metric. Dashboard analytics cho dev. CLI inspector và upload.
- IMA/VAST + Ad Manager, consent (CMP). Plugin Construct 3 và Godot.

**Pha 3: Xã hội và kiếm tiền nâng cao**
- Bạn bè, presence, invite link, room, instant multiplayer (WebSocket gateway + Redis).
- In-game purchase (Xsolla). Header bidding. Plugin Defold, Cocos, GameMaker. Multiplayer netlib (tham khảo Poki: WebRTC + TURN [10]).

---

## 7. Quyết định đã chốt (2026-12-04)
1. **Hạ tầng:** deploy lên **VPS** trước. Chạy API, Postgres, Redis và build-worker bằng Docker Compose. **Cloudflare (gói free/pro) vẫn đứng trước VPS** để lo DNS, CDN, WAF và che IP origin. Build game vẫn lưu trên R2 để không đốt băng thông VPS. Analytics MVP ghi event vào Postgres (bảng partition theo ngày); chỉ thêm ClickHouse single-node khi volume đủ lớn. Viết Docker Compose sao cho sau này chuyển sang cloud hoặc k8s mà không phải sửa code.
2. **Ngôn ngữ:** TypeScript cho toàn bộ hệ thống.
3. **Thị trường:** toàn cầu. Bắt buộc có CMP/consent (GDPR/TCF) từ pha có quảng cáo cá nhân hóa; nội dung đa ngôn ngữ (hreflang).
4. **Chính sách với studio:** **như Poki**: chia 50/50 doanh thu quảng cáo từ traffic của portal, studio nhận 100% với traffic họ tự mang đến [8]. Cần làm rõ: (a) phạm vi độc quyền (game có trên site riêng của studio thì sao), (b) cơ chế đo traffic do studio mang đến (link giới thiệu có mã studio).
5. Còn mở: điều kiện đăng ký **H5 Games Ads** cho domain của ta (chưa xác minh).

## 8. Chế độ tích hợp

> **Đã chốt (2026-12-04): chỉ hỗ trợ chế độ A, studio upload build client.** Game có backend thì làm theo mục 8.4. Chế độ B (External URL) và mục 8.5 **không làm**; chỉ giữ lại để tham khảo. Luồng login (8.2) và thanh toán (8.3) vẫn áp dụng cho game có backend.

| | **A. Hosted (upload build)** | **B. External URL (nhúng site của studio)** |
|---|---|---|
| Game chạy ở đâu | `{gameId}.playcdn.net` (R2 của ta) | Một URL riêng của studio dành cho portal, vd. `https://play.studio.com/?platform=<brand>` |
| Phù hợp với | Game offline, single-player, phần lớn game HTML5/Unity | Game có backend riêng: multiplayer, live-ops, IAP, tài khoản sẵn có |
| Cập nhật | Upload bản mới → QA → publish | Studio tự deploy (ta khó kiểm soát) |
| Kiểm soát chất lượng/quảng cáo | Toàn quyền | Phải dựa vào hợp đồng và monitoring |
| Tốc độ và độ ổn định | CDN của ta | Phụ thuộc server của studio |

**SDK và giao thức dùng chung cho cả hai chế độ.** Handshake qua `MessageChannel` (mục 4.4) chạy được với bất kỳ origin nào; khác biệt nằm ở bước đăng ký và kiểm tra origin.

### 8.1 Điều kiện bắt buộc cho chế độ B
- Studio khai báo **danh sách origin chính xác** trong dev portal. Host Bridge chỉ gửi handshake và token tới đúng origin đó; mọi origin khác thì từ chối.
- Phía studio đặt `Content-Security-Policy: frame-ancestors https://<portal>`, không dùng `X-Frame-Options: DENY`.
- **SDK xác định môi trường dựa vào handshake từ trang cha**, không dựa vào domain của game (khác CrazyGames, vì game không nằm trên domain của ta). SDK chỉ coi là chế độ `portal` khi nhận handshake từ origin portal hợp lệ. Có thể kiểm tra thêm `location.ancestorOrigins` trên Chromium/Safari. Không nhận được handshake trong khoảng 1–2s thì chuyển sang `disabled`.
- **Ở chế độ portal, game phải tắt** quảng cáo và ad SDK của studio, nút login/mua hàng riêng, link ra ngoài và cross-promo, theo đúng quy định QA.
- Phiên login cũ của studio **sẽ không chạy trong iframe**: cookie của bên thứ ba bị chặn hoặc bị partition, và `localStorage` cũng bị partition theo trang cha. Vì vậy login phải đi qua token của ta, dữ liệu phải lưu ở cloud.
- Monitoring: headless crawler chạy định kỳ để kiểm tra (1) game có load được không, (2) có gọi các event SDK bắt buộc không, (3) có request tới ad network lạ hay có link thoát ra ngoài không, (4) bundle có bị thay hash không. Nếu bundle đổi hash thì đưa game vào hàng đợi re-QA nhẹ.
- Vi phạm thì gỡ game (delist) tự động hoặc thủ công. Ghi điều khoản này vào hợp đồng.

### 8.2 Luồng login (chế độ B, cũng áp dụng cho A nếu game có backend)
1. Game gọi `sdk.user.getUser()`. Nếu chưa đăng nhập thì gọi `showAuthPrompt()`; popup đăng nhập hiển thị **ở portal**, không nằm trong iframe.
2. Game gọi `getUserToken()` để lấy JWT RS256 (`sub = userId`, `aud = gameId`, TTL 1h).
3. Game gửi token về **backend của studio**. Backend xác thực bằng JWKS của ta, kiểm tra `aud`, `exp` và `iss`, rồi map `portalUserId` sang user của studio (tạo mới nếu chưa có).
4. Người chơi đã có tài khoản ở site studio thì gọi `showAccountLinkPrompt()`. Nếu họ đồng ý, studio mở **popup cửa sổ riêng (first-party)** để đăng nhập tài khoản cũ rồi liên kết hai tài khoản. Cách này tương đương CrazyGames account linking [3].

### 8.3 Luồng thanh toán
1. Game gọi `sdk.purchase.start({ sku })`. Checkout (Xsolla hoặc Stripe) hiển thị ở portal.
2. Khi thanh toán xong, **backend của ta gửi webhook có ký (HMAC) tới backend studio** kèm `orderId, userId, gameId, sku, amount` và idempotency key. Studio cộng vật phẩm cho người chơi rồi trả ACK. Nếu không nhận được ACK thì ta retry với backoff.
3. Game nhận event `purchase.completed` chỉ để cập nhật giao diện. **Không được cộng vật phẩm dựa trên event phía client.**
4. Có API `GET /orders` để studio đối soát, và API `consume` cho vật phẩm tiêu hao.
5. Danh mục SKU khai báo trong dev portal. Giá theo vùng và thuế do nhà cung cấp thanh toán xử lý (merchant of record).

### 8.4 Game có backend trong chế độ A (cách Poki và CrazyGames làm)
Chỉ **client** (file tĩnh) được upload. **Backend vẫn do studio vận hành**, và client gọi sang bằng HTTPS hoặc WebSocket. Poki còn cung cấp backend miễn phí (Netlib, AUDS) cho studio không có server riêng [8]; CrazyGames giới thiệu Photon làm đối tác backend [5].
- Studio **khai báo danh sách domain backend** (API, WebSocket, CDN asset) trong dev portal. Worker hoặc Transform Rule của Cloudflare sinh header CSP `connect-src`/`img-src`/`media-src` cho `{gameId}.playcdn.net` từ danh sách này. Domain không được khai báo (ví dụ ad network lạ) thì bị chặn ngay ở trình duyệt.
- Backend studio cho phép CORS với origin `https://{gameId}.playcdn.net` và kiểm tra header `Origin` khi nhận kết nối WebSocket.
- Xác thực bằng **Bearer token** (JWT của portal, mục 8.2), **không dùng cookie** vì game chạy trong ngữ cảnh bên thứ ba.
- Client mới cần upload lại và qua QA, còn backend studio tự deploy lúc nào cũng được. Do đó: API phải tương thích ngược, client gửi `clientVersion` lên server, server hỗ trợ ít nhất bản N-1 và báo "cần cập nhật" khi client quá cũ. Live-ops (event, shop, cân bằng game) dùng **cấu hình hoặc dữ liệu từ server**, không cần upload lại.
- Chính sách: **không tải code từ xa** (JS/WASM ngoài build). Chỉ được tải dữ liệu và asset từ domain đã khai báo.
- Hệ quả: **game có backend vẫn dùng chế độ A được**. Chế độ B (External URL) chỉ còn là ngoại lệ cho đối tác lớn hoặc giai đoạn chuyển tiếp.

### 8.5 Phương án nâng cao (pha sau): reverse proxy
Studio vẫn tự host, nhưng game được phục vụ qua `{gameId}.playcdn.net`, do ta reverse proxy tới origin của studio. Ta kiểm soát header (CSP chặn ad network lạ, `frame-ancestors`), cache được asset tĩnh và tránh bị bộ lọc trường học chặn domain lạ [13]. Đổi lại, các URL tuyệt đối, API và WebSocket của studio phải được ánh xạ qua proxy. Theo hiểu biết của mình, Discord Activities dùng mô hình này; điều này chưa được kiểm chứng trong đợt nghiên cứu.

---

## Nguồn
1. CrazyGames SDK v3, Intro: https://docs.crazygames.com/sdk/html5-v3/intro
2. CrazyGames SDK v3, Video ads: https://docs.crazygames.com/sdk/html5-v3/video-ads
3. CrazyGames SDK, User (nội dung lấy từ docs.crazygames.com/sdk/user/): https://docs.crazygames.com/sdk/html5-v3/user
4. CrazyGames SDK v3, Game: https://docs.crazygames.com/sdk/html5-v3/game
5. CrazyGames Developer Docs: https://docs.crazygames.com/
6. Defold, CrazyGames extension API: https://defold.com/extension-crazygames/crazygames_api ; Poki SDK docs: https://sdk.poki.com/sdk-documentation
7. Poki release process: https://sdk.poki.com/releaseprocess
8. Poki FAQ: https://sdk.poki.com/faq
9. AWS blog, CrazyGames friends system với AppSync: https://aws.amazon.com/blogs/gametech/crazygames-upgrades-platform-with-real-time-friends-system-using-aws-appsync
10. Cloudflare case study, Poki: https://www.cloudflare.com/case-studies/poki-games-fast-loading-worldwide
11. Cloudflare case study, CrazyGames: https://www.cloudflare.com/case-studies/crazygames/
12. dev.to, portal 500+ game (Next.js/MongoDB/S3): https://dev.to/axo_gamrs_ef61e56154a7686/how-i-built-and-scaled-a-free-browser-gaming-platform-to-500-games-with-nextjs-mongodb-aws-s3-136g
13. dev.to, tự host 250 game trên CDN: https://dev.to/shawgames_320899600986f8d/i-built-an-unblocked-games-site-with-250-games-on-my-own-cdn-heres-what-broke-2bc3
14. AdSense, H5 Games Ads: https://support.google.com/adsense/answer/9959170
15. Google Publisher Policies, H5 games: https://support.google.com/publisherpolicies/answer/11975916
16. Google Ad Placement API: https://developers.google.com/ad-placement/apis
17. web.dev, Sandboxed iframes: https://web.dev/articles/sandboxed-iframes
18. Google IMA HTML5 SDK (client-side): https://developers.google.com/interactive-media-ads/docs/sdks/html5/client-side
19. GameDistribution, SDK Implementation: https://github.com/GameDistribution/GD-HTML5/wiki/SDK-Implementation
20. Unity, Deploying Web builds: https://docs.unity.com/en-us/engine/6000.0/manual/platform-specific/webgl/building-distribution/deploying
21. Chrome, Validate origins: https://developer.chrome.com/docs/modern-web-guidance/guides/security/validate-origins
22. OWASP WSTG, Testing Web Messaging: https://owasp.org/www-project-web-security-testing-guide/latest/4-Web_Application_Security_Testing/11-Client-side_Testing/11-Testing_Web_Messaging
