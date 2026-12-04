const en = {
  heading: 'Admin QA', queue: 'Review queue', empty: 'No builds waiting for review.', build: 'build', builds: 'builds',
  studios: 'Studio applications', noStudios: 'No pending studio applications.',
  approveStudio: 'Approve', rejectStudio: 'Reject', studioReviewed: 'Studio application reviewed.',
  status: 'In review', staticChecks: 'Automated checks & SDK', runtimeChecks: 'Runtime checks',
  preview: 'Open preview', closePreview: 'Close preview', previewTitle: 'Build preview',
  notes: 'Review notes', placeholder: 'Enter feedback for the studio…',
  changes: 'Request changes', publish: 'Publish build',
  published: 'Build published.', requested: 'Changes requested.',
  completeChecks: 'Complete all automated and runtime checks to publish.',
  passed: 'Passed', failed: 'Failed', pending: 'Pending', sending: 'Saving…',
  requestFailed: 'The QA request could not be completed. Try again.',
  checksIncomplete: 'Required QA checks are incomplete.',
  alreadyReviewed: 'This item has already been reviewed.',
  invalidManifest: 'The staged build manifest is invalid.',
  labels: { size: 'Package size', archive: 'Build archive', index: 'Root index.html', sdk: 'Platform SDK', links: 'Declared external links', ads: 'No third-party ad SDK' },
};

const vi: typeof en = {
  heading: 'Kiểm duyệt QA', queue: 'Hàng đợi chờ duyệt', empty: 'Không có bản dựng chờ duyệt.', build: 'bản dựng', builds: 'bản dựng',
  studios: 'Đơn đăng ký studio', noStudios: 'Không có đơn đăng ký đang chờ duyệt.',
  approveStudio: 'Phê duyệt', rejectStudio: 'Từ chối', studioReviewed: 'Đã xử lý đơn đăng ký studio.',
  status: 'Đang kiểm tra', staticChecks: 'Kiểm tra tự động & SDK', runtimeChecks: 'Kiểm tra khi chạy',
  preview: 'Mở bản xem trước', closePreview: 'Đóng bản xem trước', previewTitle: 'Xem trước bản dựng',
  notes: 'Ghi chú kiểm duyệt', placeholder: 'Nhập phản hồi cho studio nếu cần chỉnh sửa…',
  changes: 'Yêu cầu chỉnh sửa', publish: 'Phê duyệt phát hành',
  published: 'Đã phát hành bản dựng.', requested: 'Đã yêu cầu chỉnh sửa.',
  completeChecks: 'Hoàn thành mọi mục kiểm tra tự động và khi chạy để phát hành.',
  passed: 'Đạt', failed: 'Không đạt', pending: 'Đang chờ', sending: 'Đang lưu…',
  requestFailed: 'Không thể hoàn tất yêu cầu kiểm duyệt. Hãy thử lại.',
  checksIncomplete: 'Các mục kiểm tra bắt buộc chưa hoàn thành.',
  alreadyReviewed: 'Mục này đã được kiểm duyệt.',
  invalidManifest: 'Tệp kê khai bản dựng không hợp lệ.',
  labels: { size: 'Kích thước gói', archive: 'Tệp nén bản dựng', index: 'Tệp index.html ở thư mục gốc', sdk: 'SDK nền tảng', links: 'Liên kết ngoài đã khai báo', ads: 'Không có SDK quảng cáo bên thứ ba' },
};

export const qaCopy = (locale: 'en' | 'vi') => locale === 'vi' ? vi : en;
export type QaCopy = typeof en;
