/**
 * Cỡ các khung ở màn luyện tập do người dùng kéo, theo % chiều cao màn hình; null là dùng mặc định của CSS. Bản nhạc nhớ
 * riêng cho lúc có và không có nốt rơi, vì hai bố cục cần tỉ lệ khác nhau.
 */
export interface StudioPanelSizes {
  score: number | null;
  scoreWithNotes: number | null;
  piano: number | null;
}

const KEY = 'scorewise.studio.panels';

export function loadPanelSizes(): StudioPanelSizes {
  const read = (value: unknown) => (typeof value === 'number' && value > 0 && value < 100 ? value : null);
  try {
    const saved = JSON.parse(window.localStorage.getItem(KEY) ?? '{}') as Partial<StudioPanelSizes>;
    return { score: read(saved.score), scoreWithNotes: read(saved.scoreWithNotes), piano: read(saved.piano) };
  } catch {
    return { score: null, scoreWithNotes: null, piano: null };
  }
}

export function savePanelSizes(sizes: StudioPanelSizes): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(sizes));
  } catch {
    // trình duyệt chặn lưu: lần sau dùng mặc định
  }
}
