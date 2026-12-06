import apiClient from '../client';
import type { ApiResponse, Album, AlbumItem } from '../../types';

export interface AlbumPayload {
  name: string;
  description: string;
}

export const albumApi = {
  list: () => apiClient.get<ApiResponse<Album[]>>('/albums'),
  get: (id: string) => apiClient.get<ApiResponse<Album>>(`/albums/${id}`),
  create: (data: AlbumPayload) => apiClient.post<ApiResponse<Album>>('/albums', data),
  update: (id: string, data: AlbumPayload) => apiClient.put<ApiResponse<Album>>(`/albums/${id}`, data),
  remove: (id: string) => apiClient.delete<ApiResponse<void>>(`/albums/${id}`),
  // 3.10: bài trong album (mọi lệnh ghi đều trả danh sách mới theo thứ tự)
  items: (id: string) => apiClient.get<ApiResponse<AlbumItem[]>>(`/albums/${id}/scores`),
  addScore: (id: string, scoreId: string) =>
    apiClient.post<ApiResponse<AlbumItem[]>>(`/albums/${id}/scores`, { scoreId }),
  removeScore: (id: string, scoreId: string) =>
    apiClient.delete<ApiResponse<AlbumItem[]>>(`/albums/${id}/scores/${scoreId}`),
  /** Bỏ nhiều bài một lần (bỏ hết hoặc không bỏ gì). Lỗi 2605: danh sách rỗng hoặc có bài không nằm trong album. */
  removeScores: (id: string, scoreIds: string[]) =>
    apiClient.post<ApiResponse<AlbumItem[]>>(`/albums/${id}/scores/remove`, { scoreIds }),
  reorder: (id: string, scoreIds: string[]) =>
    apiClient.put<ApiResponse<AlbumItem[]>>(`/albums/${id}/scores/order`, { scoreIds }),
};
