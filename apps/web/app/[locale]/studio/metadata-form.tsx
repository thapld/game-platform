'use client';

import { useState, type FormEvent, type ReactNode } from 'react';
import { field, panel, primary, secondary, type Category, type Game, type Localized, type Metadata, type Translate } from './model';

const blank = (): Localized => ({ en: '', vi: '' });

function LocalizedFields({ label, current, update, long, maxLength = 120, required = true }: {
  label: string; current: Localized; update: (value: Localized) => void; long?: boolean; maxLength?: number; required?: boolean;
}) {
  return <div className="grid gap-3 sm:grid-cols-2">
    {(['en', 'vi'] as const).map((locale) => {
      const properties = {
        className: field, required, maxLength, value: current[locale],
        onChange: (event: { target: { value: string } }) => update({ ...current, [locale]: event.target.value }),
      };
      return <label key={locale} className="grid gap-1 text-label-md">
        {label} ({locale.toUpperCase()})
        {long ? <textarea rows={3} {...properties} /> : <input {...properties} />}
      </label>;
    })}
  </div>;
}

function Repeater<T>({ label, items, update, initial, render, t }: {
  label: string; items: T[]; update: (items: T[]) => void; initial: () => T; t: Translate;
  render: (value: T, change: (value: T) => void) => ReactNode;
}) {
  return <fieldset className="grid gap-3 rounded-md border border-light-outline/40 p-3 dark:border-dark-outline/60">
    <legend className="px-2 font-headline">{label}</legend>
    {items.map((item, index) => <div key={index} className="grid gap-2 rounded-md bg-light-surface-container-low p-3 dark:bg-dark-surface-container-low">
      {render(item, (next) => update(items.map((value, itemIndex) => itemIndex === index ? next : value)))}
      <button type="button" className={`${secondary} justify-self-start`} onClick={() => update(items.filter((_, i) => i !== index))}>
        {t('Remove', 'Xóa')}
      </button>
    </div>)}
    <button type="button" className={`${secondary} justify-self-start`} onClick={() => update([...items, initial()])}>{t('Add', 'Thêm')} {label.toLowerCase()}</button>
  </fieldset>;
}

export function MetadataForm({ game, categories, onSave, onCancel, busy, t, locale }: {
  game?: Game & Metadata; categories: Category[]; onSave: (metadata: Metadata, slug: string) => void; onCancel: () => void;
  busy: boolean; t: Translate; locale: 'en' | 'vi';
}) {
  const [slug, setSlug] = useState(game?.slug ?? '');
  const [value, setValue] = useState<Metadata>({
    title: game?.title ?? blank(), shortTitle: game?.shortTitle ?? null, description: game?.description ?? blank(),
    categoryId: game?.categoryId ?? categories[0]?.id ?? '', coverUrl: game?.coverUrl ?? '', tags: game?.tags ?? [],
    controls: game?.controls ?? [], backendOrigins: game?.backendOrigins ?? [], achievements: game?.achievements ?? [],
    leaderboards: game?.leaderboards ?? [],
  });
  function set<K extends keyof Metadata>(key: K, next: Metadata[K]) {
    setValue((previous) => ({ ...previous, [key]: next }));
  }
  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    onSave(value, slug);
  }
  return <form data-testid="game-metadata" onSubmit={save} className={`${panel} grid gap-4`}>
    <h3 className="font-headline text-title-md">{game ? t('Edit game', 'Sửa trò chơi') : t('Add game', 'Thêm trò chơi')}</h3>
    <fieldset disabled={busy} className="grid min-w-0 gap-4">
      {!game && <label className="grid gap-1 text-label-md">
        {t('Game slug', 'Đường dẫn trò chơi')}
        <input name="slug" className={field} value={slug} onChange={(event) => setSlug(event.target.value)} pattern="[a-z0-9](?:[a-z0-9\-]{0,61}[a-z0-9])?" required />
      </label>}
      <LocalizedFields label={t('Title', 'Tên')} current={value.title} update={(next) => set('title', next)} />
      <LocalizedFields label={t('Short title', 'Tên rút gọn')} current={value.shortTitle ?? blank()} update={(next) => set('shortTitle', next.en || next.vi ? next : null)} maxLength={80} required={value.shortTitle !== null} />
      <LocalizedFields label={t('Description', 'Mô tả')} current={value.description} update={(next) => set('description', next)} maxLength={5000} long />
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="grid gap-1 text-label-md">{t('Category', 'Thể loại')}
          <select name="categoryId" className={field} value={value.categoryId} onChange={(event) => set('categoryId', event.target.value)} required>
            {!categories.length && <option value="">{t('No categories available', 'Chưa có thể loại')}</option>}
            {categories.map(({ id, name }) => <option key={id} value={id}>{name[locale]}</option>)}
          </select>
        </label>
        <label className="grid gap-1 text-label-md">{t('Cover image URL', 'URL ảnh bìa')}
          <input name="coverUrl" className={field} value={value.coverUrl} maxLength={2000} onChange={(event) => set('coverUrl', event.target.value)} />
        </label>
      </div>
      <Repeater label={t('Tags', 'Nhãn')} items={value.tags} update={(next) => set('tags', next)} initial={blank} t={t}
        render={(item, update) => <LocalizedFields label={t('Tag', 'Nhãn')} current={item} update={update} maxLength={60} />} />
      <Repeater label={t('Controls', 'Điều khiển')} items={value.controls} update={(next) => set('controls', next)} initial={() => ({ keys: '', label: blank(), mobile: false })} t={t}
        render={(item, update) => <>
          <label className="grid gap-1 text-label-md">{t('Key or touch gesture', 'Phím hoặc cử chỉ chạm')}
            <input className={field} value={item.keys} maxLength={80} required onChange={(event) => update({ ...item, keys: event.target.value })} />
          </label>
          <LocalizedFields label={t('Action', 'Hành động')} current={item.label} update={(label) => update({ ...item, label })} />
          <label className="flex items-center gap-2 text-label-md">
            <input type="checkbox" checked={!!item.mobile} onChange={(event) => update({ ...item, mobile: event.target.checked })} />
            {t('Touch control', 'Điều khiển cảm ứng')}
          </label>
        </>} />
      <Repeater label={t('Backend origins', 'Origin máy chủ')} items={value.backendOrigins} update={(next) => set('backendOrigins', next)} initial={() => ''} t={t}
        render={(item, update) => <label className="grid gap-1 text-label-md">{t('Backend origin', 'Origin máy chủ')}
          <input className={field} type="url" placeholder="https://api.example.com" value={item} required onChange={(event) => update(event.target.value)} />
        </label>} />
      <Repeater label={t('Achievements', 'Thành tích')} items={value.achievements} update={(next) => set('achievements', next)} initial={() => ({ id: '', name: blank(), xp: 10 })} t={t}
        render={(item, update) => <>
          <label className="grid gap-1 text-label-md">{t('Achievement ID', 'Mã thành tích')}
            <input className={field} required maxLength={128} value={item.id} onChange={(event) => update({ ...item, id: event.target.value })} />
          </label>
          <LocalizedFields label={t('Achievement name', 'Tên thành tích')} current={item.name} update={(name) => update({ ...item, name })} />
          <label className="grid gap-1 text-label-md">XP
            <input className={field} type="number" min={10} max={500} required value={item.xp} onChange={(event) => update({ ...item, xp: Number(event.target.value) })} />
          </label>
        </>} />
      <Repeater label={t('Leaderboards', 'Bảng xếp hạng')} items={value.leaderboards} update={(next) => set('leaderboards', next)} initial={() => ({ id: '', name: blank(), min: 0, max: 100, sort: 'desc' as const })} t={t}
        render={(item, update) => <>
          <label className="grid gap-1 text-label-md">{t('Leaderboard ID', 'Mã bảng xếp hạng')}
            <input className={field} required maxLength={128} value={item.id} onChange={(event) => update({ ...item, id: event.target.value })} />
          </label>
          <LocalizedFields label={t('Leaderboard name', 'Tên bảng xếp hạng')} current={item.name} update={(name) => update({ ...item, name })} />
          <div className="grid gap-2 sm:grid-cols-3">
            <label className="grid gap-1 text-label-md">{t('Minimum score', 'Điểm tối thiểu')}
              <input className={field} type="number" value={item.min} onChange={(event) => update({ ...item, min: Number(event.target.value) })} />
            </label>
            <label className="grid gap-1 text-label-md">{t('Maximum score', 'Điểm tối đa')}
              <input className={field} type="number" value={item.max} onChange={(event) => update({ ...item, max: Number(event.target.value) })} />
            </label>
            <label className="grid gap-1 text-label-md">{t('Sort order', 'Thứ tự')}
              <select className={field} value={item.sort} onChange={(event) => update({ ...item, sort: event.target.value === 'asc' ? 'asc' : 'desc' })}>
                <option value="desc">{t('Highest first', 'Cao đến thấp')}</option>
                <option value="asc">{t('Lowest first', 'Thấp đến cao')}</option>
              </select>
            </label>
          </div>
        </>} />
      <div className="flex flex-wrap gap-2">
        <button className={primary} type="submit">{t('Save game', 'Lưu trò chơi')}</button>
        <button className={secondary} type="button" onClick={onCancel}>{t('Cancel', 'Hủy')}</button>
      </div>
    </fieldset>
  </form>;
}
