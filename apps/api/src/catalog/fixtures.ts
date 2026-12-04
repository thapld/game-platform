import { categories, games, type LocalizedText } from '@gp/db/catalog';

const text = (en: string, vi = en): LocalizedText => ({ en, vi });
export const fixtureCategories: (typeof categories.$inferInsert)[] = [
  { id: 'action', name: text('Action', 'Hành động') },
  { id: 'racing', name: text('Racing', 'Đua xe') },
  { id: 'two-player', name: text('2 Player', '2 Người chơi') },
  { id: 'shooting', name: text('Shooting', 'Bắn súng') },
  { id: 'puzzle', name: text('Puzzle', 'Giải đố') },
  { id: 'sports', name: text('Sports', 'Thể thao') },
  { id: 'adventure', name: text('Adventure', 'Phiêu lưu') },
].map((category, position) => ({ ...category, position }));

interface Fixture {
  slug: string; title: string; short?: string; category: string; image: string;
  description: LocalizedText; players: number; rating: number;
  featured?: number; badge?: 'new' | 'hot' | '2p'; racing?: boolean;
}
const entries: Fixture[] = [
  { slug: 'neon-drift-2099', title: 'Neon Drift 2099', category: 'racing', image: '11c2bd126a3c',
    description: text('Race along futuristic coastal roads at the speed of light, straight from your browser.', 'Lướt qua các cung đường ven biển tương lai với tốc độ ánh sáng, không cần tải về.'),
    players: 18_400, rating: 4.8, featured: 0, badge: 'hot', racing: true },
  { slug: 'smash-karts-arena', title: 'Smash Karts Arena', short: 'Smash Karts', category: 'action', image: 'e62d7bbb2714',
    description: text('Dodge rivals on a colorful kart circuit.', 'Né đối thủ trên đường đua kart đầy màu sắc.'),
    players: 14_200, rating: 4.9, featured: 1, badge: 'hot', racing: true },
  { slug: 'moto-x3m-canyon', title: 'Moto X3M Canyon', short: 'Moto X3M', category: 'racing', image: '866e282b9b46',
    description: text('Ride over ramps and rocky canyon roads.', 'Vượt dốc và các cung đường đá trong hẻm núi.'),
    players: 11_800, rating: 4.7, badge: 'new', racing: true },
  { slug: 'sky-striker-ace', title: 'Sky Striker Ace', short: 'Sky Striker', category: 'shooting', image: 'd04d2a8ab61e',
    description: text('Pilot a fighter above the clouds.', 'Điều khiển máy bay chiến đấu trên tầng mây.'),
    players: 9_600, rating: 4.6, featured: 2, racing: true },
  { slug: 'dungeon-dash-quest', title: 'Dungeon Dash Quest', short: 'Dungeon Dash', category: 'adventure', image: 'f7dcee9955ed',
    description: text('Explore forgotten dungeons and discover their secrets.', 'Khám phá hầm ngục bị lãng quên và những bí mật bên trong.'),
    players: 8_300, rating: 4.6, badge: 'new' },
  { slug: 'soccer-legends-2p', title: 'Soccer Legends 2P', short: 'Soccer 2P', category: 'sports', image: '469394c59773',
    description: text('Play a fast two-player football match.', 'Chơi một trận bóng đá nhanh dành cho hai người.'),
    players: 15_100, rating: 4.7, badge: '2p' },
  { slug: 'prism-block-blast', title: 'Prism Block Blast', short: 'Prism Block', category: 'puzzle', image: 'bb5b21036298',
    description: text('Arrange bright blocks into complete lines.', 'Xếp các khối màu thành hàng hoàn chỉnh.'),
    players: 19_500, rating: 4.8, badge: 'hot' },
  { slug: 'rooftop-defenders', title: 'Rooftop Defenders', category: 'shooting', image: '',
    description: text('Protect a city skyline from waves of enemies.', 'Bảo vệ thành phố trước từng đợt tấn công.'),
    players: 7_900, rating: 4.5 },
  { slug: 'sunny-valley-farm', title: 'Sunny Valley Farm', short: 'Sunny Farm', category: 'adventure', image: '48e4af0a92ed',
    description: text('Plant and harvest crops in a sunny valley.', 'Trồng và thu hoạch nông sản trong thung lũng đầy nắng.'),
    players: 7_400, rating: 4.6, badge: 'new' },
];

export const fixtureGames: (typeof games.$inferInsert)[] = entries.map((entry, catalogRank) => ({
  id: catalogRank === 0 ? 'sample' : entry.slug,
  slug: entry.slug,
  title: text(entry.title),
  shortTitle: entry.short ? text(entry.short) : null,
  description: entry.description,
  categoryId: entry.category,
  coverUrl: entry.image ? `/catalog-art/${entry.image}.jpg` : '',
  status: 'published',
  liveBuildId: catalogRank === 0 ? 'demo' : null,
  studioId: 'kinetic-fixture',
  studioName: 'Studio Kinetic',
  featuredRank: entry.featured,
  catalogRank,
  playerCount: entry.players,
  rating: entry.rating,
  badge: entry.badge,
  tags: [...(entry.racing ? [text('Racing', 'Đua xe'), text('Speed', 'Tốc độ')] : []), ...(entry.badge === '2p' ? [text('2 Player', '2 Người chơi')] : [])],
  controls: catalogRank === 0 ? [
    { keys: 'Tab', label: text('Focus the target', 'Chọn mục tiêu') },
    { keys: 'Enter', label: text('Hit the target', 'Bấm mục tiêu') },
    { keys: '↑', label: text('Tap the target', 'Chạm mục tiêu'), mobile: true },
    { keys: '★', label: text('Watch an ad for a bonus', 'Xem quảng cáo để nhận thưởng'), mobile: true },
  ] : [],
}));
