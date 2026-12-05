# SPEC · Năm màn Stitch mới

## 1. Mục tiêu

Tích hợp Đăng ký, Quên mật khẩu, Wizard tải game, Chi tiết game trong Studio và Tài liệu SDK theo dự án Stitch `8484477096318547387`. Cả năm màn hỗ trợ tiếng Anh và tiếng Việt, có bản desktop và mobile. Wizard và trang chi tiết dùng cấu hình màn hình và quảng cáo theo game mà Studio có thể lưu, kiểm tra và sử dụng khi chơi.

Quyết định đã chốt ở [DECISIONS.md](../../../DECISIONS.md) D31–D34. Các route, giá trị mặc định và cách lưu dưới đây là phương án triển khai để duyệt cùng SPEC.

## 2. Codebase map

| Điểm nối | Mã hiện tại |
|---|---|
| Register và forgot-password | Hai route dùng `AuthScreen`, xử lý email, Google và 13+ tại `apps/web/app/[locale]/(auth)/auth-screen.tsx:77`, `:122` và `:219`. |
| Cổng Studio | `apps/web/app/[locale]/studio/dashboard.tsx:179` gửi ZIP và `:305` hiển thị lịch sử build. `model.ts:34` và `:48` xử lý REST và tiến độ upload trong trình duyệt. |
| Dữ liệu game và build | `packages/db/src/schema/catalog.ts:17` chứa game và `packages/db/src/schema/studio.ts:34` chứa build, trạng thái và kết quả kiểm tra. |
| Quyền Studio và ghi metadata | `apps/api/src/studio/routes.ts:44` kiểm tra origin/session, `:68` kiểm tra sở hữu và phê duyệt, `:90` lưu metadata. |
| Upload và worker | `apps/api/src/studio/routes.ts:199` stream ZIP, `:235` đưa vào hàng đợi. `apps/worker/src/build/process.ts:55` kiểm tra rồi ghi trạng thái, `inspect.ts:79` kiểm tra index và SDK. |
| Chơi thử và gửi duyệt | `apps/web/app/[locale]/studio/build-preview.tsx:21` mở preview qua game origin, `apps/api/src/studio/routes.ts:255`–`:294` bảo vệ trạng thái preview/submit. |
| Player và quảng cáo | `apps/api/src/player/routes.ts:414` bắt đầu phiên. `apps/web/app/[locale]/(portal)/game/[slug]/player.tsx:152`, `:180`, `:221` và `:247` quản lý phiên, ad controller và khung game. `packages/host-bridge/src/ads.ts:22` điều phối nhà cung cấp. |
| SDK đang phát hành | `packages/sdk/src/browser.ts:48` gắn `window.GPSDK`, `index.ts:147` và `:175` định nghĩa init/quảng cáo, `leaderboard.ts:35` định nghĩa ghi điểm. |
| Export và visual | `scripts/stitch-sync.sh:14` ánh xạ màn Stitch. `e2e/tests/visual.spec.ts:11` và `:33` ánh xạ 16 ảnh hiện có. Fixture Studio nằm ở `e2e/support/wave-setup.ts:20` và `:56`. |

**Ba file rủi ro cao nhất**

1. `apps/api/src/studio/routes.ts:199` vì thay đổi wizard đi qua hợp đồng multipart, ghi DB và hàng đợi hiện có.
2. `apps/web/app/[locale]/(portal)/game/[slug]/player.tsx:142` vì chế độ màn hình và quảng cáo ảnh hưởng thời điểm khởi tạo iframe, callbacks và đo lường.
3. `apps/web/app/[locale]/(auth)/auth-screen.tsx:219` vì khung auth dùng chung cả đăng nhập và các chế độ ngoài scope.

## 3. Giao diện và hành vi

| Màn | Route | Desktop | Mobile |
|---|---|---|---|
| Đăng ký | `/register` | `node_8291233617338251558` | `node_11689607417756744593` |
| Quên mật khẩu | `/forgot-password` | `node_16843892775948255463` | `node_6378960864445147149` |
| Wizard tải game | `/studio/games/[gameId]/builds/new` | `node_8970256790779550737` | `node_1481072218549132868` |
| Chi tiết game Studio | `/studio/games/[gameId]` | `node_15364137007538439957` | `node_4396866684118181283` |
| Tài liệu SDK | `/docs/sdk` | `node_1017645845464435286` | `node_10798635208217877134` |

Mỗi route có bản có tiền tố `/vi` theo cơ chế locale hiện hành. Dùng token, typography, responsive và màu tối hiện có. Các màn có tiêu đề rõ, thứ tự tab tự nhiên, điều khiển có nhãn và phản hồi cho lỗi, trạng thái đang xử lý và hoàn tất.

### 3.1. Đăng ký và quên mật khẩu

- Giữ cùng luồng auth, URL callback, gửi POST, hiển thị xác minh email, xác nhận 13+ và luồng Google. Hiển thị chính sách bằng liên kết đang có. Mẫu điều khoản Stitch được điều chỉnh theo D33.
- Quên mật khẩu quay lại đăng nhập. Dùng phản hồi trung tính cho địa chỉ đã tồn tại và chưa tồn tại. Luồng mở link, đổi mật khẩu và quay về đăng nhập giữ hợp đồng hiện tại.
- Bố cục riêng cho hai chế độ này. Visual cũ của đăng nhập vẫn chạy. Chức năng tài khoản và đặt lại mật khẩu tiếp tục dùng khung hiện tại.

### 3.2. Wizard tải game

- Vào wizard từ nút Bản dựng mới của từng game hoặc từ trang chi tiết. Nút upload tổng ở dashboard cho chọn game thuộc Studio đã được duyệt. URL có `gameId` đã qua kiểm tra phía API.
- **Thông tin game** hiển thị game đã chọn và nhận số phiên bản. **Gói HTML5** nhận một ZIP bằng input có bàn phím và vùng kéo thả, hiển thị giới hạn thật qua `maxBuildBytes`, ảnh bìa hiện tại và liên kết đổi ảnh ở màn chi tiết. **Kiểm tra và gửi** cho xem lại game, phiên bản, tệp và chế độ màn hình. Cho quay bước trước khi chưa gửi và giữ dữ liệu trong lần mở wizard đó. Sau khi reload, người dùng chọn lại tệp.
- Chế độ màn hình là cấu hình chung của game. Wizard cho sửa nó bằng thao tác lưu riêng, có thông báo áp dụng cho phiên chơi mới của game đang phát hành. Việc đổi thông tin trong wizard chỉ có hiệu lực sau khi lưu. Gửi ZIP đi qua yêu cầu độc lập, nên lỗi tải ZIP vẫn để nguyên cấu hình đã lưu và lỗi lưu cấu hình chỉ cần thử lại thao tác lưu. Duy trì ảnh bìa qua endpoint hiện tại.
- Kiểm tra tên/phiên bản, loại và kích thước ZIP trước khi gửi. Giữ trường multipart `version` đứng trước `file`, gửi qua cùng origin và hiển thị tiến độ truyền thực tế. Khóa thao tác gửi lặp khi request đang chạy. Sau khi nhận bản dựng, chuyển sang lịch sử của game và hiển thị trạng thái thật từ API/worker. Việc đạt kiểm tra SDK, tạo preview và gửi QA tiếp tục theo pipeline đang chạy.
- Gặp 409 hoặc phản hồi không rõ upload đã ghi hay chưa, đối chiếu lịch sử theo game và phiên bản trước khi đề nghị gửi lại. Nếu bản dựng đã lưu, đưa người dùng về build đó, tránh gửi lại ZIP. Khi hàng đợi lỗi, dùng thao tác Thử lại kiểm tra riêng với Gửi QA. Hiện kết quả kiểm tra và lỗi phù hợp cho từng trạng thái.

### 3.3. Chi tiết game trong Studio

- Dùng dữ liệu của một game đã qua kiểm tra quyền. Hiển thị tiêu đề, ảnh bìa, trạng thái xuất bản, số liệu sẵn có và lịch sử build thuộc game đó. Gắn nút cập nhật build với wizard, giữ thao tác sửa metadata, đổi ảnh bìa, chơi thử, xem ghi chú và gửi duyệt.
- Có điều khiển lưu riêng cho chế độ màn hình, pre-roll và rewarded. Mục leaderboard dẫn tới phần định nghĩa bảng xếp hạng đang sửa được. Các thống kê doanh thu, thời lượng hoặc tên người duyệt trong mockup chỉ hiện nếu dữ liệu đã có trong hợp đồng của màn. Phiên bản này dùng lịch sử và số liệu có sẵn theo game.
- Hiển thị trạng thái tải, rỗng, lỗi thu hồi quyền hoặc game không tồn tại. Trang chỉ hiển thị dữ liệu sau khi API xác nhận quyền và không phân biệt game ngoài Studio với game không tồn tại.

### 3.4. Tài liệu SDK

- `/docs/sdk` là trang công khai. Điều hướng trong trang tới cài đặt nhanh, vòng đời, Ads và Leaderboard. Studio thay liên kết neo bằng liên kết đến trang tài liệu, đồng thời giữ mã giới thiệu.
- Dùng tên `GPSDK` v1 và URL tuyệt đối của portal có hậu tố `/sdk/v1.js`. URL mẫu production theo D19. Ví dụ giải thích cách dùng URL đã cấu hình cho môi trường triển khai, vì worker kiểm tra đúng `src` trong `index.html` tại `apps/worker/src/build/inspect.ts:39`.
- Dùng `window.GPSDK.init()`, `game.loadingStart()`, `game.loadingStop()`, `game.gameplayStart()` và `game.gameplayStop()`. Ads dùng `ad.requestAd('midgame' | 'rewarded', callbacks)` và xử lý `adsDisabled` qua `adError`. Pre-roll do portal điều phối. Leaderboard dùng `leaderboard.submitScore(boardId, score)` với bảng đã khai báo cho game. Mẫu JavaScript dễ sao chép, dùng đoạn code tĩnh và chỉ cấp phần tương tác cần thiết.

## 4. Hợp đồng dữ liệu, quyền và runtime

### 4.1. Dữ liệu và migration

Thêm một migration Drizzle tăng dần cho bảng `games`. Dùng các cột `NOT NULL` với mặc định từ DB và ràng buộc enum cho chế độ màn hình. Dữ liệu cũ nhận các mặc định bảo toàn hành vi. Mong đợi binary cũ vẫn đọc/ghi được sau khi thêm cột. Thứ tự triển khai là migration rồi binary mới. Rollback binary giữ các cột đã thêm.

| Cột DB | Trường API | Giá trị |
|---|---|---|
| `display_mode` | `displayMode` | `landscape` mặc định, `portrait`, `adaptive` |
| `preroll_enabled` | `prerollEnabled` | boolean, mặc định `true` |
| `rewarded_enabled` | `rewardedEnabled` | boolean, mặc định `true` |

Cấu hình ở cấp game, độc lập với phiên bản build. Không nhúng các trường này vào ZIP, phiên bản manifest hoặc bản ghi build. Duyệt riêng việc tạo/chạy migration theo [AGENTS.md](../../../AGENTS.md). SPEC này là đề xuất, chưa tạo migration.

### 4.2. API

- `GET /api/studio/games/:gameId` giữ `game` hiện có và trả thêm `settings`, `builds` chỉ của game đó và `maxBuildBytes`. Dùng guard `memberGame`, cache riêng tư và lịch sử theo ngày tạo giảm dần. Dashboard vẫn dùng contract hiện tại.
- `PATCH /api/studio/games/:gameId/settings` cập nhật một hoặc nhiều trong ba trường, trả `{ settings }`. Zod strict yêu cầu ít nhất một trường, hỗ trợ `false` thực, từ chối sai kiểu hoặc trường lạ. Update chỉ chạm các trường gửi lên, giữ tương thích với `PUT /api/studio/games/:gameId` và cập nhật các trường độc lập từ nhiều tab. Dùng verified session, Studio được duyệt, thành viên đúng game và check exact portal origin mỗi lần ghi. Trả 400 dữ liệu sai, 401 khách, 403 origin sai hoặc Studio chưa duyệt và 404 không sở hữu hoặc thiếu game.
- `POST /api/studio/builds/:buildId/retry-checks` dùng lại `memberBuild` và queue theo build ID. Chỉ re-enqueue bản dựng đang `uploaded`, trả trạng thái hiện tại khi build đã tiến tiếp và 503 khi enqueue lỗi. Handler này chỉ làm việc với queue và đọc trạng thái. `/submit` tiếp tục tương thích với caller cũ, còn các nút Retry trong UI chuyển sang endpoint riêng. Nút Gửi duyệt tiếp tục yêu cầu đã chơi thử.
- `POST /api/player/sessions/start` bổ sung `settings` trong phản hồi khi game đã publish, giữ nguyên request, status và trường hiện có. Lấy từ lượt đọc published game để dùng cấu hình mới nhất lúc bắt đầu phiên, kể cả khi HTML trang game được phục vụ từ ISR. Các game draft và archived tiếp tục bị từ chối. Catalog list và chi tiết công khai giữ payload hiện có.

### 4.3. Áp dụng khi chơi

- Phiên mới nhận một bản cấu hình từ session-start. Phiên đang mở tiếp tục dùng cấu hình đã nhận. `landscape` giữ bố cục hiện tại. `portrait` dùng khung 9:16 co theo màn hình. `adaptive` dùng khung dọc trên viewport mobile đang dọc và khung ngang ở các viewport còn lại, cập nhật khi xoay thiết bị. Fullscreen giữ tỉ lệ khung và căn giữa. Tái sử dụng chế độ khung cho Studio preview. Giữ game origin và iframe sandbox hiện tại.
- `prerollEnabled=false` chuyển thẳng qua bước pre-roll trong player. `rewardedEnabled=false` trả mã SDK hiện có `adsDisabled` trước khi gọi nhà cung cấp hoặc fallback. Studio preview áp dụng cùng quy tắc rewarded trong mock provider. Lần bị tắt không hiển thị ad, nhận thưởng, ghi impression hoặc tiêu cooldown. Cấu hình global và quyền của ad provider vẫn chi phối các lượt được bật. Midgame và banner dùng hành vi hiện tại.
- Game vẫn chơi được khi request tạo phiên lỗi. Lần đó giữ khung mặc định, bỏ pre-roll và trả `adsDisabled` cho rewarded để tránh hiển thị hai vị trí khi chưa đọc được cấu hình. Phản hồi thành công từ API phiên bản cũ thiếu `settings` dùng mặc định để tương thích trong lúc cập nhật binary.

## 5. Phạm vi thay đổi

| Slice | Tạo / sửa |
|---|---|
| S1 · Export và auth | Sửa `scripts/stitch-sync.sh`, `design/stitch/README.md`, `apps/web/app/[locale]/(auth)/auth-screen.tsx`, `e2e/tests/auth.spec.ts`. Khi chạy script, tạo 10 thư mục `register-{desktop,mobile}`, `forgot-password-{desktop,mobile}`, `studio-upload-{desktop,mobile}`, `studio-game-{desktop,mobile}`, `sdk-docs-{desktop,mobile}` và các ảnh đã tách có tham chiếu trong `design/stitch/images/`. Ghim 10 ID ở mục 3, kiểm tra diff export và giữ 16 baseline hiện hành cho so sánh regression. |
| S2 · Dữ liệu, API và player | Sửa `packages/db/src/schema/catalog.ts`, tạo migration mới và metadata Drizzle đi kèm trong `packages/db/migrations/` sau khi có duyệt. Sửa `apps/api/src/{studio/input,studio/routes,player/routes}.ts`, `apps/api/test/{catalog,studio,player}.test.ts`, `apps/web/app/[locale]/(portal)/game/[slug]/player.tsx`, `packages/host-bridge/src/ads.ts` và tạo test ad policy trong `packages/host-bridge/test/`. Tạo `apps/web/app/[locale]/game-frame.ts` để dùng chung quy tắc tỉ lệ khung giữa player và preview. |
| S3 · Studio | Tạo `apps/web/app/[locale]/studio/games/[gameId]/{page,detail}.tsx` và `apps/web/app/[locale]/studio/games/[gameId]/builds/new/{page,wizard}.tsx`. Sửa `apps/web/app/[locale]/studio/{dashboard,build-preview}.tsx` và `model.ts`. Bổ sung E2E vào `e2e/tests/wave-a.spec.ts`, `wave-b.spec.ts` và helper fixture trong `e2e/support/wave.ts` nếu cần. |
| S4 · SDK docs và visual | Tạo `apps/web/app/[locale]/docs/sdk/{page,copy-code}.tsx`. Sửa `apps/web/app/[locale]/(portal)/shell.tsx`, liên kết SDK tại `apps/web/app/[locale]/studio/dashboard.tsx`, tài liệu `README.md`, `e2e/tests/visual.spec.ts`, `e2e/support/{wave,wave-setup}.ts` và `e2e/tests/catalog.spec.ts`. |

Phạm vi giữ nguyên auth contract, SDK/bridge protocol, nguồn phát quảng cáo, giới hạn và cơ chế lưu ZIP, QA roles, catalog public payload, Cloudflare và VPS. Banner và thiết kế lại tab leaderboard công khai thuộc đợt khác. Phạm vi dữ liệu mới chỉ gồm ba cột cấu hình game. Giữ các migration đã áp dụng, secret, cert, env và lockfile theo AGENTS.md. Cập nhật artefact Stitch qua script sync.

## 6. Rủi ro và giảm thiểu

1. **Nhầm game hoặc sai quyền khi ghi thiết lập**. API bắt buộc guard membership và exact origin, cập nhật theo game ID phía server. Thêm test game của Studio khác và Studio chưa duyệt.
2. **Đổi quảng cáo làm kẹt khởi tạo game hoặc thưởng sai**. Chặn trước provider/fallback, dùng mã lỗi hiện có, kiểm tra tắt riêng từng vị trí và giữ đường chạy mặc định cho game cũ.
3. **Upload hoặc retry tạo bản dựng trùng hoặc chuyển QA sớm**. Giữ multipart và unique bảo vệ theo game/phiên bản, đối chiếu sau lỗi mạng, tách retry kiểm tra khỏi thao tác gửi duyệt.
4. **Migration ảnh hưởng dữ liệu đang chạy**. Dùng các cột additive có mặc định, kiểm tra trên DB mới và DB có dữ liệu trước migration. Xác minh hỗ trợ rollback binary và dữ liệu cũ.
5. **Mẫu Stitch chứa copy hoặc điều khiển ngoài contract**. Giữ D33, nội dung SDK v1 và dữ liệu thật. So 26 baseline với cùng ngưỡng hiện hành và trình bày phần sai lệch có chủ ý trong báo cáo. Nếu sai lệch có chủ ý vượt ngưỡng, chốt mẫu Stitch đã cập nhật theo nghiệp vụ hoặc chỉnh app, rồi sync lại.

## 7. Kiểm thử và nghiệm thu

- Chạy `pnpm check`, `pnpm e2e`, `pnpm visual` và `pnpm prod:smoke` vì thay đổi điểm vào upload qua Caddy. Ghi output thực khi nghiệm thu. Sau khi migration được phép, chạy `pnpm --filter @gp/db generate --name=game_playback_settings` và `pnpm db:migrate` trên DB local đã chọn. Kiểm tra ít nhất DB mới và một DB local có hàng game trước migration.
- **Auth:** đăng ký email và xác minh, giữ test credential không vào URL khi JS tắt, kiểm tra 13+ và link chính sách. E2E chuyển từ quên mật khẩu sang gửi link, xử lý token mailpit và đăng nhập bằng mật khẩu mới. So phản hồi UI cho email đã biết/chưa biết. Giữ coverage Google hiện có, không gọi dịch vụ Google thật trong suite.
- **Studio API và dữ liệu:** kiểm tra game cũ và mới nhận mặc định, lưu/đọc từng chế độ và boolean, metadata cũ không ghi đè settings, quyền sai và dữ liệu sai. Kiểm tra route retry kiểm tra chỉ tác động queue, kể cả khi build đã sang `ready_for_review`.
- **Studio UI:** direct link vào detail/wizard đúng quyền, build của game khác bị chặn, điều hướng bước giữ dữ liệu, lỗi loại/kích thước, upload thật và kết quả worker, chơi thử rồi gửi duyệt. Kiểm tra 409 và upload đã lưu nhưng chưa enqueue bằng fixture hoặc mô phỏng phản hồi có mục tiêu, cùng kết quả lưu chế độ màn hình độc lập với ZIP.
- **Player:** có test cho ba chế độ khung trên viewport tương ứng, cập nhật áp dụng ở phiên mới, pre-roll tắt vẫn vào game, rewarded tắt trả đúng callback và không có reward, overlay hay impression. Kiểm tra provider/fallback không chạy và midgame/banner giữ regression coverage. Test chế độ dự phòng khi session-start lỗi.
- **Docs:** khách mở trực tiếp cả hai locale, điều hướng tới mục, nội dung đúng chữ ký SDK v1 và link Studio. Nếu có nút sao chép, kiểm tra trạng thái thành công/thất bại bằng Playwright.
- **Visual:** 26 mục so sánh thật ở 1280 × 900 và 390 × 844, gồm 16 tham chiếu gốc và 10 tham chiếu mới. Dùng locale VI cho mẫu Stitch, fixture Studio có ID động nhưng nội dung hiển thị ổn định. Chụp wizard ở bước tương ứng với mẫu, kiểm tra các bước còn lại và lỗi qua E2E. Giữ 12% mặc định, chụp theo viewport như bộ test hiện tại và yêu cầu đủ mapping cùng ảnh app. Chỉ Playwright theo D34.

Dùng CLI Stitch, pnpm, Docker Compose, Drizzle và Playwright. Các slice dùng chung database E2E, cổng, Redis prefix và bucket hiện tại theo thứ tự. Chạy `pnpm e2e` và `pnpm visual` tuần tự để fixture không đè nhau.

## 8. Thứ tự triển khai

Chọn `neon-slice` tuần tự vì S2 đổi hợp đồng S3 dùng, S3 và S4 cùng chạm dashboard, và thử nghiệm UI dùng chung fixture. Sau S1–S3, giữ suite 16 tham chiếu hiện hành xanh. S4 bật đủ 26 mục trong cùng lần tích hợp.

| Slice | Sở hữu | Ranh giới | Hoàn tất khi |
|---|---|---|---|
| S1 | Sync reference và auth | Hành vi xác thực, chính sách và đăng nhập hiện tại | 10 tham chiếu có ID ổn định, auth E2E xanh, baseline cũ giữ nguyên |
| S2 | Migration, settings API, retry queue, player và ad controller | ZIP multipart, worker, REST cũ và protocol | Có duyệt migration, test quyền/mặc định/runtime pass, game cũ vẫn chạy |
| S3 | Trang chi tiết, wizard, preview và liên kết Studio | API và schema đã chốt ở S2 | Studio đi hết luồng upload–kiểm tra–preview–gửi duyệt bằng E2E, lỗi có đường phục hồi |
| S4 | Docs v1 và kết nối visual | 16 baseline cũ và ngưỡng 12% | 26/26 so sánh có route app thật, `pnpm check`, E2E, visual và prod smoke xanh |

### Lệnh chạy theo slice

```text
Use neon-slice to execute Slice S1 from docs/specs/2026-12-04-stitch-new-screens/SPEC.md. Verify with pnpm check.
Use neon-slice to execute Slice S2 from docs/specs/2026-12-04-stitch-new-screens/SPEC.md. Verify with pnpm check.
Use neon-slice to execute Slice S3 from docs/specs/2026-12-04-stitch-new-screens/SPEC.md. Verify with pnpm check and pnpm e2e.
Use neon-slice to execute Slice S4 from docs/specs/2026-12-04-stitch-new-screens/SPEC.md. Verify with pnpm check, pnpm e2e, pnpm visual and pnpm prod:smoke.
Use neon-review to audit docs/specs/2026-12-04-stitch-new-screens/SPEC.md and DECISIONS.md against the combined diff. Verify with pnpm check.
Use neon-fix to resolve Severity 1–2 findings against docs/specs/2026-12-04-stitch-new-screens/SPEC.md and pnpm check.
Use neon-ship to open a draft PR after review.
Use neon-merge to land the approved PR into main and sync local.
```

Hai lần lặp lại cùng một lỗi thì khoanh repro và dùng `/boost` kèm file, dòng và `pnpm check`. Sau ba vòng review/fix còn Severity 1–2, quay lại điểm thiết kế liên quan trong SPEC và D31–D34. Bắt đầu S1 sau khi chủ dự án duyệt SPEC. Việc tạo hoặc chạy migration S2 cần được xác nhận riêng theo AGENTS.md.
