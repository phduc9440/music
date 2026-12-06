import type { ComponentType, ReactElement } from 'react';

/**
 * Thuộc tính `lazy` của route: phần mã của trang chỉ được tải khi mở trang lần đầu, nên trang đăng nhập không phải tải
 * cả admin, studio, trình chỉnh sửa. Router chờ tải xong rồi mới chuyển trang (không cần Suspense); tải lỗi (mất mạng,
 * bản build mới thay tên file) thì rơi vào errorElement (RouteError) có nút tải lại.
 */
export function lazyPage(load: () => Promise<{ default: ComponentType }>) {
  return async () => ({ Component: (await load()).default });
}

/** Như {@link lazyPage} nhưng tự dựng element: trang cần props, dùng export có tên, hoặc bọc trong ProtectedRoute. */
export function lazyElement<M>(load: () => Promise<M>, render: (module: M) => ReactElement) {
  return async () => ({ element: render(await load()) });
}
