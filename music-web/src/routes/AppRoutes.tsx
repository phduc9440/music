import { Navigate, Route, createBrowserRouter, createRoutesFromElements } from 'react-router-dom';
import GuestRoute from './GuestRoute';
import ProtectedRoute from './ProtectedRoute';
import RootLayout from './RootLayout';
import UserArea from './UserArea';
import GuestLayout from '../components/layout/GuestLayout';
import NotFound from '../pages/NotFound';
import RouteError from './RouteError';
import { lazyElement, lazyPage } from './lazyPage';

/**
 * Router dạng dữ liệu (createBrowserRouter) thay cho <BrowserRouter>: cần cho hiệu ứng chuyển trang bằng View
 * Transitions (prop viewTransition của Link/navigate) và cho loader/action về sau. Mọi route nằm dưới RootLayout, nơi
 * đặt các thành phần dùng chung (hộp thoại, thông báo nổi).
 */
const router = createBrowserRouter(
  createRoutesFromElements(
    <Route element={<RootLayout />} errorElement={<RouteError />}>
      <Route
        path="/auth/login"
        lazy={lazyElement(
          () => import('../pages/Login'),
          ({ default: Login }) => (
            <GuestRoute>
              <Login />
            </GuestRoute>
          ),
        )}
      />
      {/* Trang người dùng nằm trong khung chung (thanh trên + nội dung). "/" là trang làm việc khi đã đăng nhập,
          trang giới thiệu khi chưa (xem UserArea) */}
      <Route element={<UserArea />}>
        {/* Trang con lỗi thì chỉ phần nội dung đổi sang trang lỗi, thanh điều hướng vẫn còn */}
        <Route errorElement={<RouteError embedded />}>
          <Route index lazy={lazyPage(() => import('../pages/home/WorkspaceHome'))} />
          <Route path="/profile" lazy={lazyPage(() => import('../pages/Profile'))} />
          <Route
            path="/settings/notifications"
            lazy={lazyPage(() => import('../pages/notifications/NotificationSettings'))}
          />
          <Route path="/scores" lazy={lazyPage(() => import('../pages/scores/library/ScoreLibrary'))} />
          <Route path="/scores/upload" lazy={lazyPage(() => import('../pages/scores/upload/ScoreUpload'))} />
          <Route path="/scores/import" lazy={lazyPage(() => import('../pages/scores/upload/ScoreImport'))} />
          <Route path="/scores/blank" lazy={lazyPage(() => import('../pages/scores/create/ScoreBlank'))} />
          <Route path="/scores/record" lazy={lazyPage(() => import('../pages/scores/create/ScoreRecord'))} />
          <Route path="/explore" lazy={lazyPage(() => import('../pages/scores/library/ExploreScores'))} />
          <Route path="/pricing" lazy={lazyPage(() => import('../pages/billing/Pricing'))} />
          <Route path="/billing" lazy={lazyPage(() => import('../pages/billing/MyPlan'))} />
          <Route path="/billing/result" lazy={lazyPage(() => import('../pages/billing/BillingResult'))} />
          <Route path="/composers" lazy={lazyPage(() => import('../pages/composers/Composers'))} />
          <Route path="/composers/:slug" lazy={lazyPage(() => import('../pages/composers/ComposerDetail'))} />
          <Route path="/scores/official" lazy={lazyPage(() => import('../pages/scores/library/OfficialScores'))} />
          <Route
            path="/scores/official-requests"
            lazy={lazyPage(() => import('../pages/scores/library/OfficialRequests'))}
          />
          <Route path="/scores/shared" lazy={lazyPage(() => import('../pages/scores/library/SharedScores'))} />
          <Route path="/scores/trash" lazy={lazyPage(() => import('../pages/scores/library/ScoreTrash'))} />
          <Route path="/scores/:id" lazy={lazyPage(() => import('../pages/scores/library/ScoreDetail'))} />
          <Route
            path="/scores/:id/suggestions/:suggestionId"
            lazy={lazyPage(() => import('../pages/scores/suggestions/SuggestionReview'))}
          />
          <Route
            path="/scores/:id/processing"
            lazy={lazyPage(() => import('../pages/scores/upload/ScoreProcessing'))}
          />
          <Route path="/scores/:id/review" lazy={lazyPage(() => import('../pages/scores/upload/ScoreReview'))} />
          <Route path="/playlists" lazy={lazyPage(() => import('../pages/scores/playlists/Playlists'))} />
          <Route path="/playlists/:id" lazy={lazyPage(() => import('../pages/scores/playlists/PlaylistDetail'))} />
          <Route path="/practice-history" lazy={lazyPage(() => import('../pages/scores/practice/PracticeHistory'))} />
          <Route path="/practice-stats" lazy={lazyPage(() => import('../pages/scores/practice/PracticeStats'))} />
          {/* Lịch sử Studio gộp vào lịch sử luyện tập (ST-11); giữ đường dẫn cũ cho liên kết đã lưu */}
          <Route path="/studio/history" element={<Navigate to="/practice-history" replace />} />
          <Route
            path="/studio/sessions/:sessionId/report"
            lazy={lazyPage(() => import('../pages/scores/practice/StudioSessionReport'))}
          />
          {/* Diễn đàn (mục 5.5) */}
          <Route path="/forum" lazy={lazyPage(() => import('../pages/forum/Forum'))} />
          <Route path="/forum/new" lazy={lazyPage(() => import('../pages/forum/ForumCompose'))} />
          <Route path="/forum/threads/:id" lazy={lazyPage(() => import('../pages/forum/ForumThread'))} />
          <Route path="/forum/threads/:id/edit" lazy={lazyPage(() => import('../pages/forum/ForumCompose'))} />
          {/* Team và Show (mục 4.1) */}
          <Route path="/my-tasks" lazy={lazyPage(() => import('../pages/teams/MyTasks'))} />
          <Route path="/teams" lazy={lazyPage(() => import('../pages/teams/Teams'))} />
          <Route path="/teams/invite/:token" lazy={lazyPage(() => import('../pages/teams/TeamInvite'))} />
          <Route path="/teams/:id" lazy={lazyPage(() => import('../pages/teams/TeamDetail'))} />
          <Route path="/teams/:teamId/shows/:showId" lazy={lazyPage(() => import('../pages/teams/ShowBoard'))} />
        </Route>
      </Route>

      {/* Trang bản nhạc công khai cho khách (mục 5.2); người đã đăng nhập được chuyển sang /scores/:id */}
      <Route element={<GuestLayout />}>
        <Route path="/s/:scoreId" lazy={lazyPage(() => import('../pages/scores/library/PublicScore'))} />
      </Route>
      <Route
        path="/s/:id/play"
        lazy={lazyElement(
          () => import('../pages/scores/player/ScorePlayer'),
          ({ PublicScorePlayer }) => (
            <PublicScorePlayer />
          ),
        )}
      />

      {/* Trình chỉnh sửa và trình phát dùng toàn màn hình, có thanh công cụ riêng */}
      <Route
        path="/scores/:id/edit"
        lazy={lazyElement(
          () => import('../pages/scores/editor/ScoreViewer'),
          ({ default: ScoreViewer }) => (
            <ProtectedRoute allowedRole="USER">
              <ScoreViewer />
            </ProtectedRoute>
          ),
        )}
      />
      <Route
        path="/scores/:id/play"
        lazy={lazyElement(
          () => import('../pages/scores/player/ScorePlayer'),
          ({ default: ScorePlayer }) => (
            <ProtectedRoute allowedRole="USER">
              <ScorePlayer />
            </ProtectedRoute>
          ),
        )}
      />
      <Route
        path="/studio/scores/:scoreId/play"
        lazy={lazyElement(
          () => import('../pages/scores/practice/StudioPlayer'),
          ({ default: StudioPlayer }) => (
            <ProtectedRoute allowedRole="USER">
              <StudioPlayer />
            </ProtectedRoute>
          ),
        )}
      />
      <Route
        path="/teams/:teamId/shows/:showId/perform"
        lazy={lazyElement(
          () => import('../pages/scores/perform/ShowPerform'),
          ({ default: ShowPerform }) => (
            <ProtectedRoute allowedRole="USER">
              <ShowPerform />
            </ProtectedRoute>
          ),
        )}
      />
      {import.meta.env.DEV && (
        <Route
          path="/dev/editor-spike/:id"
          lazy={lazyElement(
            () => import('../pages/scores/editor/EditorSpike'),
            ({ default: EditorSpike }) => (
              <ProtectedRoute allowedRole="USER">
                <EditorSpike />
              </ProtectedRoute>
            ),
          )}
        />
      )}
      <Route
        path="/admin"
        lazy={lazyElement(
          () => import('../components/admin/AdminLayout'),
          ({ default: AdminLayout }) => (
            <ProtectedRoute allowedRole="ADMIN">
              <AdminLayout />
            </ProtectedRoute>
          ),
        )}
      >
        <Route errorElement={<RouteError embedded admin />}>
          <Route index lazy={lazyPage(() => import('../pages/admin/AdminHome'))} />
          <Route
            path="profile"
            lazy={lazyElement(
              () => import('../pages/Profile'),
              ({ default: UserProfile }) => (
                <UserProfile admin />
              ),
            )}
          />
          <Route path="members" lazy={lazyPage(() => import('../pages/admin/AdminMembers'))} />
          <Route path="roles" lazy={lazyPage(() => import('../pages/admin/AdminRoles'))} />
          <Route path="members/:id" lazy={lazyPage(() => import('../pages/admin/AdminMemberDetail'))} />
          <Route path="practice" lazy={lazyPage(() => import('../pages/admin/AdminPractice'))} />
          <Route path="teams" lazy={lazyPage(() => import('../pages/admin/AdminTeams'))} />
          <Route path="teams/:id" lazy={lazyPage(() => import('../pages/admin/AdminTeamDetail'))} />
          <Route path="scores" lazy={lazyPage(() => import('../pages/admin/AdminScores'))} />
          <Route
            path="scores/:id"
            lazy={lazyElement(
              () => import('../pages/scores/library/ScoreDetail'),
              ({ default: ScoreDetail }) => (
                <ScoreDetail admin />
              ),
            )}
          />
          <Route path="scores/:id/edit" lazy={lazyPage(() => import('../pages/scores/editor/ScoreViewer'))} />
          <Route path="scores/:id/play" lazy={lazyPage(() => import('../pages/scores/player/ScorePlayer'))} />
          <Route path="scores/:id/processing" lazy={lazyPage(() => import('../pages/scores/upload/ScoreProcessing'))} />
          <Route path="scores/:id/review" lazy={lazyPage(() => import('../pages/scores/upload/ScoreReview'))} />
          <Route path="pending-scores" lazy={lazyPage(() => import('../pages/admin/AdminPendingScores'))} />
          <Route path="reports" lazy={lazyPage(() => import('../pages/admin/AdminReports'))} />
          <Route path="forum" lazy={lazyPage(() => import('../pages/admin/AdminForum'))} />
          <Route path="activity" lazy={lazyPage(() => import('../pages/admin/AdminActivity'))} />
          <Route path="official-scores" lazy={lazyPage(() => import('../pages/admin/AdminOfficialScores'))} />
          <Route path="announcements" lazy={lazyPage(() => import('../pages/admin/AdminAnnouncements'))} />
          <Route path="tags" lazy={lazyPage(() => import('../pages/admin/AdminTags'))} />
          <Route path="revenue" lazy={lazyPage(() => import('../pages/admin/AdminRevenue'))} />
          <Route path="plans" lazy={lazyPage(() => import('../pages/admin/AdminPlans'))} />
          <Route path="member-plans" lazy={lazyPage(() => import('../pages/admin/AdminMemberPlans'))} />
          <Route path="composers" lazy={lazyPage(() => import('../pages/admin/AdminComposers'))} />
          <Route path="ai-tasks" lazy={lazyPage(() => import('../pages/admin/AdminAiTasks'))} />
          <Route path="system" lazy={lazyPage(() => import('../pages/admin/AdminSystem'))} />
          <Route path="*" element={<NotFound embedded />} />
        </Route>
      </Route>

      {/* Đường dẫn không khớp route nào: trang 404, khách và người đã đăng nhập đều thấy (không bắt đăng nhập) */}
      <Route path="*" element={<NotFound />} />
    </Route>,
  ),
);

export default router;
