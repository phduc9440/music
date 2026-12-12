/** Các mục điều hướng của khách chưa đăng nhập (trang công khai); dùng chung cho thanh trên của trang chủ và các trang khác. */
export const GUEST_NAV: { to: string; labelKey: string }[] = [
  { to: '/explore', labelKey: 'common.nav.items.publicScores' },
  { to: '/explore/albums', labelKey: 'common.nav.items.publicAlbums' },
  { to: '/composers', labelKey: 'common.nav.items.composers' },
  { to: '/forum', labelKey: 'common.nav.items.forum' },
  { to: '/pricing', labelKey: 'common.nav.items.pricing' },
];

/** Mục đang mở: mục khớp đường dẫn dài nhất (/explore/albums không làm /explore cùng sáng). */
export const activeGuestNav = (pathname: string): string | null => {
  const hits = GUEST_NAV.filter(({ to }) => pathname === to || pathname.startsWith(`${to}/`));
  return hits.sort((a, b) => b.to.length - a.to.length)[0]?.to ?? null;
};
