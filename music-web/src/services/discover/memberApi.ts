import apiClient from '../client';
import { isGuest } from '../../utils/session';
import type { ApiResponse, PageResult, PublicMember, PublicProfile, ScoreSummary } from '../../types';

/** "Mọi người" ở ô tìm kiếm và trang hồ sơ công khai /u/:id (BE chỉ trả thông tin công khai, không có email). */
export const memberApi = {
  search: (params: { keyword: string; page?: number; size?: number }) =>
    apiClient.get<ApiResponse<PageResult<PublicMember>>>('/members/search', { params }),
  // Khách mở hồ sơ từ "Top người dùng" ở trang chủ nên hồ sơ có bản công khai không cần đăng nhập
  profile: (id: string) =>
    apiClient.get<ApiResponse<PublicProfile>>(isGuest() ? `/public/members/${id}` : `/members/${id}/public`),
  scores: (id: string, params: { page?: number; size?: number }) =>
    apiClient.get<ApiResponse<PageResult<ScoreSummary>>>(
      isGuest() ? `/public/members/${id}/scores` : `/members/${id}/scores`,
      { params },
    ),
};
