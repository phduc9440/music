import Icon from './Icon';
import './info-hint.css';

/** Dấu hỏi chấm nhỏ: lời giải thích hiện khi rê chuột / focus (thay cho dòng chữ giải thích nhỏ bên dưới). */
export default function InfoHint({ text }: { text: string }) {
  return (
    <span className="ui-info" tabIndex={0} role="img" aria-label={text} title={text}>
      <Icon name="helpCircle" size={16} />
    </span>
  );
}
