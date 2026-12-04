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
