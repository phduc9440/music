import JSZip from 'jszip';
import { getExtension, MAX_TITLE, titleFromFileName } from './score';

const firstText = (doc: Document, tag: string): string => doc.getElementsByTagName(tag)[0]?.textContent?.trim() ?? '';

const readMxl = async (file: File): Promise<string> => {
  const zip = await JSZip.loadAsync(await file.arrayBuffer());
  const container = await zip.file('META-INF/container.xml')?.async('string');
  if (!container) return '';
  const doc = new DOMParser().parseFromString(container, 'application/xml');
  const path = doc.getElementsByTagName('rootfile')[0]?.getAttribute('full-path');
  return (path && (await zip.file(path)?.async('string'))) || '';
};

/**
 * Tên bài mà BE sẽ đặt khi nhập file không gửi tên (ScoreImportServiceImpl.resolveTitle): work-title/movement-title
 * trong MusicXML nếu vừa MAX_TITLE, không thì tên file. File đọc lỗi thì lấy tên file, lỗi thật để BE báo.
 */
export const importTitle = async (file: File): Promise<string> => {
  const extension = getExtension(file.name);
  try {
    const xml =
      extension === 'mxl' ? await readMxl(file) : ['musicxml', 'xml'].includes(extension) && (await file.text());
    if (xml) {
      const doc = new DOMParser().parseFromString(xml, 'application/xml');
      const title = firstText(doc, 'work-title') || firstText(doc, 'movement-title');
      if (title && title.length <= MAX_TITLE) return title;
    }
  } catch {
    // file hỏng: dùng tên file
  }
  return titleFromFileName(file.name);
};
