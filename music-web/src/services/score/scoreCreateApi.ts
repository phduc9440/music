import apiClient from '../client';
import type { ApiResponse, BlankScoreRequest, BlankScoreResult, RecordedScoreRequest } from '../../types';

export const scoreCreateApi = {
  // Tạo bản nhạc trống từ mẫu nhạc cụ, mở thẳng trình chỉnh sửa. Lỗi 3302: tùy chọn không hợp lệ, 2017: thiếu tiêu đề
  blank: (data: BlankScoreRequest) => apiClient.post<ApiResponse<BlankScoreResult>>('/scores/blank', data),
  // Tạo bản nhạc từ phần ghi bằng đàn MIDI (trang /scores/record). Lỗi 2013: MusicXML hỏng, 3303: quá 200 ô
  recorded: (data: RecordedScoreRequest) => apiClient.post<ApiResponse<BlankScoreResult>>('/scores/recorded', data),
};
