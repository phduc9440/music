import type { Album } from '../../../types';
import { Link } from '../../../routes/transition-nav';
import { formatRelative } from '../../../utils/score';
import { t } from '../../../i18n/core';
import Icon from '../../ui/Icon';
import AlbumCover from './AlbumCover';
import AlbumLikeButton from './AlbumLikeButton';

interface Props {
  album: Album;
  /** Gọi sau khi bấm thích / bỏ thích thành công (mục "Album đã thích" dùng để bỏ thẻ khỏi danh sách). */
  onLikeChange?: (liked: boolean, count: number) => void;
}

/** Thẻ album công khai (Khám phá > Album, Album đã thích): bìa ghép ảnh, nút thích nổi trên bìa. */
export default function PublicAlbumCard({ album, onLikeChange }: Props) {
  return (
    <article className="pa-card">
      <div className="pa-card__cover">
        <Link to={`/explore/albums/${album.id}`} className="pa-card__link" aria-label={album.name}>
          <AlbumCover name={album.name} coverUrls={album.coverUrls} size="card" />
        </Link>
        <AlbumLikeButton
          albumId={album.id}
          albumName={album.name}
          liked={!!album.likedByMe}
          count={album.likeCount ?? 0}
          onChange={onLikeChange}
        />
      </div>
      <div className="pa-card__body">
        <h3 className="pa-card__title">
          <Link to={`/explore/albums/${album.id}`}>{album.name}</Link>
        </h3>
        {album.ownerName && (
          <p className="pa-card__owner">
            <Icon name="user" size={14} />
            {album.ownerName}
          </p>
        )}
        {album.description && <p className="pa-card__desc">{album.description}</p>}
        <p className="pa-card__meta">
          <span>
            <Icon name="music" size={14} />
            {t('scores.albumPicker.itemCount', { count: album.scoreCount })}
          </span>
          {album.updatedAt && <span>{formatRelative(album.updatedAt)}</span>}
        </p>
      </div>
    </article>
  );
}
