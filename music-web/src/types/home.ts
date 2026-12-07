import type { Composer } from './composer';
import type { PracticeStreak, ScoreSummary } from './score';

/** Khoảng thời gian của "Top" ở trang chủ: tuần (7 ngày), tháng (30 ngày), năm (365 ngày). */
export type LeaderboardPeriod = 'WEEK' | 'MONTH' | 'YEAR';

/** GET /api/public/home: trang chủ cho khách (không có email hay dữ liệu riêng tư). */
export interface PublicHome {
  /** Bản công khai nổi bật (nhiều lượt xem so với số ngày kể từ lúc tạo); thumbnailUrl là ảnh công khai, khách tải được. */
  featured: ScoreSummary[];
  /** Nhạc sĩ có nhiều bản công khai nhất (bảng composers, mục 5.4), kèm tối đa 3 bản tiêu biểu. */
  composers: Composer[];
  stats: HomeStats;
  generatedAt: string;
}

export interface HomeStats {
  scores: number;
  publicScores: number;
  digitizedPages: number;
  practiceHours: number;
  members: number;
}

export type HomePendingType = 'ACCESS_REQUEST' | 'OFFICIAL_REQUEST';

export interface HomePendingItem {
  type: HomePendingType;
  scoreId: string;
  scoreTitle: string;
  actorName?: string | null;
  /** Với ACCESS_REQUEST: cấp xin VIEW / COMMENT / EDIT. */
  permission?: 'VIEW' | 'COMMENT' | 'EDIT' | null;
  createdAt?: string | null;
}

/** GET /api/home/summary: trang làm việc của người đã đăng nhập. */
export interface HomeSummary {
  displayName: string;
  streak: PracticeStreak;
  todayPracticeSeconds: number;
  recentScores: ScoreSummary[];
  pending: HomePendingItem[];
  accessRequestCount: number;
  officialRequestCount: number;
  pendingPublicCount: number;
  suggestion?: { reason: 'CONTINUE' | 'OFFICIAL'; score: ScoreSummary } | null;
}
