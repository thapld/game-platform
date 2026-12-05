import { categories, type LocalizedText } from '@gp/db/catalog';

const text = (en: string, vi = en): LocalizedText => ({ en, vi });

export const defaultCategories: (typeof categories.$inferInsert)[] = [
  { id: 'action', name: text('Action', 'Hành động') },
  { id: 'racing', name: text('Racing', 'Đua xe') },
  { id: 'two-player', name: text('2 Player', '2 Người chơi') },
  { id: 'shooting', name: text('Shooting', 'Bắn súng') },
  { id: 'puzzle', name: text('Puzzle', 'Giải đố') },
  { id: 'sports', name: text('Sports', 'Thể thao') },
  { id: 'adventure', name: text('Adventure', 'Phiêu lưu') },
].map((category, position) => ({ ...category, position }));
