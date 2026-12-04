import type { CatalogGame } from '@gp/db/catalog';
import { getImageProps } from 'next/image';

export function coverImage({ coverUrl, coverVariants }: Pick<CatalogGame, 'coverUrl' | 'coverVariants'>, sizes: string) {
  if (coverVariants) {
    return {
      src: coverUrl,
      srcSet: Object.entries(coverVariants).map(([width, url]) => `${url} ${width}w`).join(', '),
      sizes,
    };
  }
  // Only optimize the repository's own artwork. Studio-provided URLs retain their existing origin.
  if (!/^\/catalog-art\/[a-f0-9]+\.jpg$/.test(coverUrl)) return { src: coverUrl };
  const { props } = getImageProps({ src: coverUrl, alt: '', fill: true, sizes, quality: 60 });
  return { src: props.src, srcSet: props.srcSet, sizes };
}
