import apiClient from '../client';
import type {
  Album,
  ApiResponse,
  HomeSummary,
  LeaderboardPeriod,
  PublicHome,
  PublicMember,
  ScoreSummary,
} from '../../types';

export const homeApi = {
  /** Trang chủ cho khách, không cần đăng nhập (BE nhớ 5 phút). */
  publicHome: () => apiClient.get<ApiResponse<PublicHome>>('/public/home'),
  /** "Top" ở trang chủ (khách và người dùng dùng chung, BE nhớ 5 phút), mỗi danh sách chọn tuần / tháng / năm. */
  topScores: (period: LeaderboardPeriod, limit = 6) =>
    apiClient.get<ApiResponse<ScoreSummary[]>>('/public/leaderboard/scores', { params: { period, limit } }),
  topUsers: (period: LeaderboardPeriod, limit = 6) =>
    apiClient.get<ApiResponse<PublicMember[]>>('/public/leaderboard/users', { params: { period, limit } }),
  topAlbums: (period: LeaderboardPeriod, limit = 6) =>
    apiClient.get<ApiResponse<Album[]>>('/public/leaderboard/albums', { params: { period, limit } }),
  /** Trang làm việc của người đã đăng nhập, gộp một lần gọi. */
  summary: () => apiClient.get<ApiResponse<HomeSummary>>('/home/summary'),
};
