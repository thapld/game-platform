# Thiết kế portal (Stitch)

Nguồn: Stitch project `8484477096318547387` ("Gaming Portal Platform"), design system **Kinetic Play**.

Đồng bộ lại: `./scripts/stitch-sync.sh`. Lệnh này cần `stitch` CLI (`npm i -g @google/stitch`) đã đăng nhập (`stitch login` hoặc biến môi trường `STITCH_API_KEY`). **Không commit API key.**

| Thư mục | Màn hình |
|---|---|
| `home-desktop/`, `home-mobile/` | Trang chủ |
| `browse-desktop/`, `browse-mobile/` | Thể loại & tìm kiếm |
| `game-desktop/`, `game-mobile/` | Trang game (Neon Drift 2099) |
| `ad-overlay-desktop/`, `ad-overlay-mobile/` | Quảng cáo trong game |
| `profile-desktop/`, `profile-mobile/` | Hồ sơ & thành tích |
| `login-desktop/`, `login-mobile/` | Đăng nhập |
| `register-desktop/`, `register-mobile/` | Đăng ký |
| `forgot-password-desktop/`, `forgot-password-mobile/` | Quên mật khẩu |
| `studio-desktop/`, `studio-mobile/` | Cổng Studio |
| `studio-upload-desktop/`, `studio-upload-mobile/` | Wizard tải lên game |
| `studio-game-desktop/`, `studio-game-mobile/` | Chi tiết game Studio |
| `admin-qa-desktop/`, `admin-qa-mobile/` | Admin QA |
| `sdk-docs-desktop/`, `sdk-docs-mobile/` | Tài liệu SDK |

- `DESIGN.md`: mô tả design system (màu, typography, spacing, motion, voice).
- `tokens.json`: token dạng máy đọc được.
- `components/`: HTML mẫu cho Button, Card, Chip, Searchbar, Typography.
- `*/node_*.stripped.html`: HTML màn hình đã tách ảnh ra `images/`. Mở trực tiếp trên trình duyệt để xem; cần mạng vì Tailwind CDN và Google Fonts được tải online.
- File gốc `node_*.html` (2–10MB) bị gitignore.
