import { isRouteErrorResponse, useRouteError } from 'react-router-dom';
import { Icon } from '../components/ui';
import { t } from '../i18n/core';
import NotFound from '../pages/NotFound';
import '../pages/not-found.css';

/**
 * Trang thay thế khi một trang ném lỗi lúc hiển thị hoặc không tải được phần mã của trang (errorElement của router).
 * Không có nó, một lỗi render làm mất cả giao diện. Đặt ở gốc (toàn màn hình) và bên trong khung người dùng / admin
 * (`embedded`) để thanh điều hướng vẫn còn. Nút dùng thẻ <a> để tải lại hẳn trang, bỏ trạng thái hỏng.
 */
export default function RouteError({ embedded = false, admin = false }: { embedded?: boolean; admin?: boolean }) {
  const error = useRouteError();
  if (isRouteErrorResponse(error) && error.status === 404) {
    return <NotFound embedded={embedded} />;
  }
  const home = admin ? '/admin' : '/';
  const detail = error instanceof Error ? error.message : isRouteErrorResponse(error) ? error.statusText : '';

  return (
    <main className={`nf${embedded ? ' nf--embedded' : ''}`} role="alert">
      <div className="nf__card">
        <div className="nf__staff" aria-hidden="true">
          <span className="nf__rest">
            <Icon name="music" size={28} />
          </span>
        </div>
        <h1 className="nf__title">{t('common.pageError.title')}</h1>
        <p className="nf__desc">{t('common.pageError.description')}</p>
        {detail && (
          <details>
            <summary>{t('common.pageError.details')}</summary>
            <code className="nf__path">{detail}</code>
          </details>
        )}
        <div className="nf__actions">
          <button type="button" className="nf__btn nf__btn--primary" onClick={() => window.location.reload()}>
            {t('common.pageError.reload')}
          </button>
          <a href={home} className="nf__btn">
            <Icon name="home" size={16} />
            {admin ? t('common.pageError.adminHome') : t('common.pageError.home')}
          </a>
        </div>
      </div>
    </main>
  );
}
