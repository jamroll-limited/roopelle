import Image, { getImageProps, type ImageProps } from 'next/image';
import type { StoreBanner } from '@/lib/api';

/** Every banner link goes through the API so the click is counted, then lands on the product, category, brand or page. */
export const bannerHref = (b: Pick<StoreBanner, 'id' | 'linkType'>) => (b.linkType ? `/api/v1/banners/${b.id}/go` : undefined);

export function BannerArtwork({ mobileImageUrl, alt, ...image }: ImageProps & { mobileImageUrl?: string | null }) {
  if (!mobileImageUrl) return <Image {...image} alt={alt} />;
  const { props } = getImageProps({ ...image, alt, src: mobileImageUrl });
  return <picture>
    <source media="(max-width: 767px)" sizes={props.sizes} srcSet={props.srcSet ?? props.src} />
    <Image {...image} alt={alt} />
  </picture>;
}

export function BannerImage({ b, sizes, className, priority }: { b: StoreBanner; sizes: string; className: string; priority?: boolean }) {
  const im = <BannerArtwork src={b.imageUrl} mobileImageUrl={b.mobileImageUrl} alt={b.title ?? ''} fill sizes={sizes} priority={priority} className="object-cover" />;
  const cls = `relative block overflow-hidden ${className}`;
  const href = bannerHref(b);
  // A plain anchor: the target is a redirect from the API, not a page of this app.
  return href ? <a href={href} className={cls} aria-label={b.title ?? undefined}>{im}</a> : <span className={cls}>{im}</span>;
}
