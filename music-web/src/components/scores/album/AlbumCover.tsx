import { useState } from 'react';
import { API_BASE_URL } from '../../../services';
import Icon from '../../ui/Icon';
import AuthImage from '../common/AuthImage';
import { coverHue } from '../../../pages/scores/albums/albumUtils';

type Size = 'md' | 'lg' | 'card' | 'hero';

interface Props {
  name: string;
  coverUrls?: string[] | null;
  size?: Size;
}

/**
 * Bìa album: ghép ảnh bìa của tối đa 4 bài đầu (1 ảnh phủ kín, 2-4 ảnh chia lưới 2x2). Không có ảnh nào thì dùng ô
 * gradient màu theo tên như trước. Ảnh lỗi (bài chưa có ảnh trang 1) tự bị bỏ khỏi lưới.
 */
export default function AlbumCover({ name, coverUrls, size = 'md' }: Props) {
  const [broken, setBroken] = useState<string[]>([]);
  const urls = (coverUrls ?? []).filter((u) => !broken.includes(u)).slice(0, 4);
  const style = { ['--pl-hue' as string]: coverHue(name) };
  const iconSize = size === 'hero' ? 56 : size === 'card' ? 40 : size === 'lg' ? 36 : 28;

  if (urls.length === 0) {
    return (
      <span className={`pl-cover pl-cover--${size}`} style={style} aria-hidden="true">
        <Icon name="music" size={iconSize} />
      </span>
    );
  }
  return (
    <span className={`pl-cover pl-cover--${size} pl-mosaic pl-mosaic--${urls.length}`} style={style} aria-hidden="true">
      {urls.map((u) => (
        <CoverImage key={u} src={u} onBroken={() => setBroken((b) => [...b, u])} />
      ))}
    </span>
  );
}

/** Ảnh trang 1 công khai (/api/public/...) và ảnh Cloudinary tải thẳng; ảnh cần đăng nhập đi qua AuthImage. */
function CoverImage({ src, onBroken }: { src: string; onBroken: () => void }) {
  if (src.startsWith('/api/public/')) {
    return (
      <img
        className="pl-mosaic__img"
        src={API_BASE_URL + src.slice('/api'.length)}
        alt=""
        loading="lazy"
        onError={onBroken}
      />
    );
  }
  if (/^https?:\/\//.test(src)) {
    return <img className="pl-mosaic__img" src={src} alt="" loading="lazy" onError={onBroken} />;
  }
  return <AuthImage src={src} alt="" className="pl-mosaic__img" />;
}
