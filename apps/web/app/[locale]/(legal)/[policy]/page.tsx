import { STUDIO_AGREEMENT_VERSION } from '@gp/db/studio-agreement';
import { notFound } from 'next/navigation';
import { Link } from '../../../../i18n/navigation';

const policies = {
  terms: {
    en: { title: 'Terms of use', paragraphs: [
      'You must be at least 13 years old to create an account. Keep your credentials secure and use the portal only through accounts you are authorized to access.',
      'Respect other players and the rights of game creators. Do not distribute harmful code, interfere with the service, or submit content you do not have permission to use.',
      'Studio publishing is subject to the publishing agreement. Games may be removed if they violate these terms or fail review.',
    ] },
    vi: { title: 'Điều khoản sử dụng', paragraphs: [
      'Bạn phải từ đủ 13 tuổi trở lên để tạo tài khoản. Hãy bảo mật thông tin đăng nhập và chỉ sử dụng tài khoản mà bạn có quyền truy cập.',
      'Hãy tôn trọng người chơi khác và quyền của tác giả trò chơi. Không phát tán mã độc, can thiệp vào dịch vụ hoặc gửi nội dung mà bạn không có quyền sử dụng.',
      'Việc phát hành qua Studio tuân theo thỏa thuận phát hành. Trò chơi có thể bị gỡ nếu vi phạm điều khoản hoặc không đạt yêu cầu kiểm duyệt.',
    ] },
  },
  privacy: {
    en: { title: 'Privacy', paragraphs: [
      'We use your account details to sign you in, verify your email, and operate your profile. We keep gameplay activity, saves, scores and achievements to provide those features. We also collect launch timing and game errors to monitor game performance and diagnose problems.',
      'Games run on separate origins. When a game requests your signed identity, its server can verify your player ID and username with a game-scoped token.',
      'From your account page you can export your account data as JSON and request deletion. Deletion disables access immediately. A scheduled job permanently removes the account and associated player data once 30 days have elapsed. Aggregate statistics can remain.',
    ] },
    vi: { title: 'Quyền riêng tư', paragraphs: [
      'Chúng tôi sử dụng thông tin tài khoản để đăng nhập, xác minh email và vận hành hồ sơ của bạn. Chúng tôi lưu hoạt động chơi, dữ liệu lưu trò chơi, điểm số và thành tích để cung cấp các tính năng này. Thời gian khởi chạy và lỗi trò chơi giúp theo dõi hiệu suất và chẩn đoán sự cố.',
      'Trò chơi chạy trên các origin riêng. Khi trò chơi yêu cầu danh tính đã ký, máy chủ của trò chơi có thể xác minh ID và tên người chơi bằng token dành riêng cho trò chơi đó.',
      'Tại trang tài khoản, bạn có thể xuất dữ liệu dưới dạng JSON và yêu cầu xóa tài khoản. Yêu cầu xóa vô hiệu hóa truy cập ngay. Tác vụ định kỳ sẽ xóa vĩnh viễn tài khoản và dữ liệu người chơi liên quan sau khi đủ 30 ngày. Thống kê tổng hợp có thể được giữ lại.',
    ] },
  },
  cookies: {
    en: { title: 'Cookies', paragraphs: [
      'The portal uses session cookies for sign-in and security. They are scoped to the portal host. Google sign-in also uses temporary cookies to complete the redirect securely.',
      'The gp-theme cookie remembers your light or dark theme for up to one year. You can clear cookies in your browser. Clearing session cookies signs you out.',
    ] },
    vi: { title: 'Cookie', paragraphs: [
      'Cổng trò chơi dùng cookie phiên để đăng nhập và bảo mật. Các cookie này chỉ được gửi đến host của cổng. Đăng nhập bằng Google cũng dùng cookie tạm thời để hoàn tất chuyển hướng an toàn.',
      'Cookie gp-theme ghi nhớ giao diện sáng hoặc tối trong tối đa một năm. Bạn có thể xóa cookie trong trình duyệt. Xóa cookie phiên sẽ đăng xuất tài khoản.',
    ] },
  },
  'studio-agreement': {
    en: { title: 'Publishing agreement', paragraphs: [
      'You confirm that you have the rights to publish the builds and assets you submit. You authorize the portal to host, review, display and distribute those builds and assets for players to access through the portal.',
      'The portal is the exclusive web publisher for the builds covered by this agreement while they are published through the portal. The studio receives 50% of ad revenue from portal traffic and 100% of ad revenue from traffic attributed to its studio referral links.',
      'The portal reviews submitted builds before publication and may remove a build that is unsafe or violates the terms of use.',
    ] },
    vi: { title: 'Thỏa thuận phát hành', paragraphs: [
      'Bạn xác nhận mình có quyền phát hành bản dựng và tài nguyên được gửi. Bạn cho phép cổng lưu trữ, kiểm duyệt, hiển thị và phân phối các bản dựng và tài nguyên đó để người chơi truy cập qua cổng.',
      'Cổng là nhà phát hành độc quyền trên web đối với các bản dựng thuộc thỏa thuận này trong thời gian chúng được phát hành qua cổng. Studio nhận 50% doanh thu quảng cáo từ lưu lượng của cổng và 100% doanh thu quảng cáo từ lưu lượng được ghi nhận qua liên kết giới thiệu của studio.',
      'Cổng kiểm duyệt bản dựng trước khi phát hành và có thể gỡ bản dựng thiếu an toàn hoặc vi phạm điều khoản sử dụng.',
    ] },
  },
} as const;

export default async function PolicyPage({ params }: { params: Promise<{ locale: string; policy: string }> }) {
  const { locale, policy } = await params;
  if (!Object.hasOwn(policies, policy)) notFound();
  const vi = locale === 'vi';
  const { title, paragraphs } = policies[policy as keyof typeof policies][vi ? 'vi' : 'en'];
  return (
    <article className="mx-auto grid w-full max-w-3xl gap-5 px-5 py-10">
      <h1 className="font-headline text-headline-lg">{title}</h1>
      {policy === 'studio-agreement' && <p>{vi ? 'Phiên bản' : 'Version'} {STUDIO_AGREEMENT_VERSION}</p>}
      {paragraphs.map((paragraph) => <p key={paragraph}>{paragraph}</p>)}
      <nav className="flex flex-wrap gap-4 underline" aria-label={vi ? 'Thông tin pháp lý' : 'Legal information'}>
        <Link href="/terms">{policies.terms[vi ? 'vi' : 'en'].title}</Link>
        <Link href="/privacy">{policies.privacy[vi ? 'vi' : 'en'].title}</Link>
        <Link href="/cookies">{policies.cookies[vi ? 'vi' : 'en'].title}</Link>
        {policy === 'privacy' && <Link href="/account">{vi ? 'Tài khoản' : 'Account'}</Link>}
      </nav>
    </article>
  );
}
