import { useState } from 'react';
import type { PublicMember } from '../../types';
import '../../pages/search/search.css';

/** Ảnh đại diện người dùng; không có ảnh (hoặc ảnh lỗi) thì chữ cái đầu của tên trong ô tròn. */
export default function MemberAvatar({ member, size = 'md' }: { member: PublicMember; size?: 'md' | 'lg' }) {
  const [broken, setBroken] = useState(false);
  if (member.avatarUrl && !broken) {
    return (
      <img
        className={`sx-avatar sx-avatar--${size}`}
        src={member.avatarUrl}
        alt=""
        loading="lazy"
        onError={() => setBroken(true)}
      />
    );
  }
  return (
    <span className={`sx-avatar sx-avatar--${size} sx-avatar--initial`} aria-hidden="true">
      {member.fullName.trim().charAt(0).toUpperCase()}
    </span>
  );
}
