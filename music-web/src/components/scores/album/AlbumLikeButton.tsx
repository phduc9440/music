import { useState } from 'react';
import { toast } from 'react-toastify';
import { albumApi } from '../../../services';
import { useNavigate } from '../../../routes/useTransitionNavigate';
import { getErrorMessage } from '../../../utils/score';
import { isGuest } from '../../../utils/session';
import { t } from '../../../i18n/core';
import Icon from '../../ui/Icon';

interface Props {
  albumId: string;
  albumName: string;
  liked: boolean;
  count: number;
  /** overlay: nút tròn nổi trên bìa thẻ; pill: nút có chữ ở trang chi tiết. */
  variant?: 'overlay' | 'pill';
  onChange?: (liked: boolean, count: number) => void;
}

/**
 * Nút thích album: đổi ngay trên giao diện rồi mới gọi API, lỗi thì trả lại như cũ. Chưa đăng nhập thì đưa tới trang
 * đăng nhập. Album đã thích hiện ở mục "Album đã thích" trong Album của tôi.
 */
export default function AlbumLikeButton({ albumId, albumName, liked, count, variant = 'overlay', onChange }: Props) {
  const navigate = useNavigate();
  const [state, setState] = useState({ liked, count });
  const [busy, setBusy] = useState(false);
  // Thẻ được tải lại với số liệu mới (đổi trang, sắp xếp...) thì lấy theo props
  const [synced, setSynced] = useState({ liked, count });
  if (synced.liked !== liked || synced.count !== count) {
    setSynced({ liked, count });
    setState({ liked, count });
  }

  const toggle = async () => {
    if (isGuest()) {
      toast.info(t('albums.like.loginRequired'));
      navigate('/auth/login');
      return;
    }
    if (busy) return;
    const before = state;
    const optimistic = { liked: !before.liked, count: Math.max(0, before.count + (before.liked ? -1 : 1)) };
    setState(optimistic);
    setBusy(true);
    try {
      const res = before.liked ? await albumApi.unlike(albumId) : await albumApi.like(albumId);
      const next = { liked: res.data.result.liked, count: res.data.result.likeCount };
      setState(next);
      onChange?.(next.liked, next.count);
    } catch (err) {
      setState(before);
      toast.error(getErrorMessage(err, t('albums.like.failed')));
    } finally {
      setBusy(false);
    }
  };

  const label = state.liked
    ? t('albums.like.unlikeLabel', { name: albumName })
    : t('albums.like.likeLabel', { name: albumName });
  return (
    <button
      type="button"
      className={`pa-like pa-like--${variant}${state.liked ? ' is-liked' : ''}`}
      aria-pressed={state.liked}
      aria-label={label}
      title={label}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        void toggle();
      }}
    >
      <Icon name="heart" size={variant === 'pill' ? 18 : 16} fill={state.liked ? 'currentColor' : 'none'} />
      <span className="pa-like__count">
        {variant === 'pill' ? t('albums.like.count', { count: state.count }) : state.count}
      </span>
    </button>
  );
}
