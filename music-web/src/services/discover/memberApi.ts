import apiClient from '../client';
import type { ApiResponse, PageResult, PublicMember, PublicProfile, ScoreSummary } from '../../types';

/** "Mọi người" ở ô tìm kiếm và trang hồ sơ công khai /u/:id (BE chỉ trả thông tin công khai, không có email). */
export const memberApi = {
  search: (params: { keyword: string; page?: number; size?: number }) =>
    apiClient.get<ApiResponse<PageResult<PublicMember>>>('/members/search', { params }),
  profile: (id: string) => apiClient.get<ApiResponse<PublicProfile>>(`/members/${id}/public`),
  scores: (id: string, params: { page?: number; size?: number }) =>
    apiClient.get<ApiResponse<PageResult<ScoreSummary>>>(`/members/${id}/scores`, { params }),
};
