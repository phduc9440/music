import apiClient from '../client';
import type { ApiResponse, Album, AlbumItem, AlbumVisibility, PageResult } from '../../types';

export interface AlbumPayload {
  name: string;
  description: string;
  visibility?: AlbumVisibility;
}

export type PublicAlbumSort = 'NEWEST' | 'MOST_LIKED' | 'NAME';

export interface AlbumLikeResult {
  liked: boolean;
  likeCount: number;
}

export interface PublicAlbumQuery {
  page?: number;
  size?: number;
  keyword?: string;
  sort?: PublicAlbumSort;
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
  // Khám phá > Album: album công khai, không cần đăng nhập; chỉ trả các bài đã công khai bên trong
  publicList: (params: PublicAlbumQuery) => apiClient.get<ApiResponse<PageResult<Album>>>('/public/albums', { params }),
  publicGet: (id: string) => apiClient.get<ApiResponse<Album>>(`/public/albums/${id}`),
  // Thích album công khai (bấm lại không tính thêm); "Album đã thích" chỉ gồm album vẫn còn công khai
  like: (id: string) => apiClient.put<ApiResponse<AlbumLikeResult>>(`/albums/${id}/like`),
  unlike: (id: string) => apiClient.delete<ApiResponse<AlbumLikeResult>>(`/albums/${id}/like`),
  liked: () => apiClient.get<ApiResponse<Album[]>>('/albums/liked'),
  publicItems: (id: string) => apiClient.get<ApiResponse<AlbumItem[]>>(`/public/albums/${id}/scores`),
};
