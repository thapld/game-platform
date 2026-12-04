export type Locale = 'en' | 'vi';
export const categories = [
  ['action', 'Action', 'Hành động'], ['racing', 'Racing', 'Đua xe'],
  ['two-player', '2 Player', '2 Người chơi'], ['shooting', 'Shooting', 'Bắn súng'],
  ['puzzle', 'Puzzle', 'Giải đố'], ['sports', 'Sports', 'Thể thao'], ['adventure', 'Adventure', 'Phiêu lưu'],
] as const;

export function catalogCopy(locale: string) {
  return locale === 'vi' ? {
    tagline: 'Chơi ngay trên web', home: 'Trang chủ', browse: 'Khám phá', trending: 'Thịnh hành', new: 'Mới ra mắt',
    categories: 'Thể loại', search: 'Tìm kiếm', searchHint: 'Tìm game đua xe, bắn súng, 2 người…',
    random: 'Chơi ngẫu nhiên', all: 'Tất cả game', allShort: 'Tất cả', featured: 'Trò chơi nổi bật',
    spotlight: 'Tiêu điểm hôm nay', quickPick: 'Chọn nhanh', hot: 'Đang hot', play: 'Chơi ngay', start: 'Bắt đầu chơi',
    trendingTitle: 'Đang thịnh hành', players: 'đang chơi', playing: 'chơi', results: 'Kết quả tìm kiếm',
    sort: 'Sắp xếp', recommended: 'Đề xuất', popular: 'Phổ biến nhất', newest: 'Mới nhất',
    noGames: 'Không tìm thấy trò chơi. Hãy thử một từ khóa khác.', filters: 'Lọc trò chơi', prev: 'Trang trước', next: 'Trang sau',
    back: 'Quay lại', instant: 'Chơi tức thì', about: 'Giới thiệu trò chơi', aboutShort: 'Giới thiệu', controls: 'Phím điều khiển',
    similar: 'Trò chơi tương tự', seeAll: 'Xem tất cả', by: 'Phát triển bởi', fullscreen: 'Toàn màn hình',
    unavailable: 'Bản chơi chưa có sẵn.', demo: 'Chơi bản mẫu Target Tap trong trình duyệt.',
    advertisement: 'Quảng cáo', preroll: 'Quảng cáo trước trận', adLoading: 'Đang tải tài nguyên game…',
    adOffer: 'Giới thiệu trên cổng game', adTitle: 'Sky Striker Ace', adDescription: 'Chiến đấu trên tầng mây — chơi ngay.',
    adSponsor: 'Tự giới thiệu bởi cổng game', continueGame: 'Tiếp tục vào game', muteAd: 'Tắt tiếng trò chơi', watchAd: 'Xem quảng cáo nhận thưởng',
    linkTitle: 'Liên kết tài khoản?', linkYes: 'Liên kết tài khoản', linkNo: 'Để sau',
    linkDescription: 'muốn liên kết tài khoản cổng game của bạn với tài khoản bạn đã có trên trang của studio phát triển.',
    description: 'Khám phá và chơi game HTML5 miễn phí ngay trên trình duyệt.',
  } : {
    tagline: 'Play in your browser', home: 'Home', browse: 'Browse', trending: 'Trending', new: 'New releases',
    categories: 'Categories', search: 'Search games', searchHint: 'Search racing, shooters, 2 player games…',
    random: 'Random game', all: 'All games', allShort: 'All', featured: 'Featured games',
    spotlight: 'Today’s spotlight', quickPick: 'Quick picks', hot: 'Trending', play: 'Play now', start: 'Start playing',
    trendingTitle: 'Trending now', players: 'playing', playing: 'playing', results: 'Search results',
    sort: 'Sort', recommended: 'Recommended', popular: 'Most popular', newest: 'Newest',
    noGames: 'No games found. Try another search.', filters: 'Filter games', prev: 'Previous page', next: 'Next page',
    back: 'Back', instant: 'Instant play', about: 'About the game', aboutShort: 'About', controls: 'Controls',
    similar: 'Similar games', seeAll: 'See all', by: 'Developed by', fullscreen: 'Fullscreen',
    unavailable: 'A playable build is unavailable.', demo: 'Play the Target Tap sample in your browser.',
    advertisement: 'Advertisement', preroll: 'Pre-roll ad', adLoading: 'Loading game resources…',
    adOffer: 'Featured on portal', adTitle: 'Sky Striker Ace', adDescription: 'Fly above the clouds — play now.',
    adSponsor: 'Portal house promotion', continueGame: 'Continue to game', muteAd: 'Mute game audio', watchAd: 'Watch ad for a reward',
    linkTitle: 'Link your account?', linkYes: 'Link account', linkNo: 'Not now',
    linkDescription: 'wants to link your portal account with the account you already have on the game studio’s website.',
    description: 'Discover free HTML5 games and play instantly in your browser.',
  };
}

export function formatPlayers(count: number) {
  return count >= 1_000 ? `${(count / 1_000).toFixed(1)}K` : String(count);
}
