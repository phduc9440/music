import { Navigate, Route, createBrowserRouter, createRoutesFromElements } from 'react-router-dom';
import Login from '../pages/Login';
import UserProfile from '../pages/Profile';
import NotificationSettings from '../pages/notifications/NotificationSettings';
import ScoreLibrary from '../pages/scores/library/ScoreLibrary';
import ScoreDetail from '../pages/scores/library/ScoreDetail';
import SuggestionReview from '../pages/scores/suggestions/SuggestionReview';
import ScoreTrash from '../pages/scores/library/ScoreTrash';
import ScoreUpload from '../pages/scores/upload/ScoreUpload';
import ScoreProcessing from '../pages/scores/upload/ScoreProcessing';
import ScoreReview from '../pages/scores/upload/ScoreReview';
import ScoreViewer from '../pages/scores/editor/ScoreViewer';
import ScorePlayer, { PublicScorePlayer } from '../pages/scores/player/ScorePlayer';
import ShowPerform from '../pages/scores/perform/ShowPerform';
import EditorSpike from '../pages/scores/editor/EditorSpike';
import ScoreImport from '../pages/scores/upload/ScoreImport';
import ScoreBlank from '../pages/scores/create/ScoreBlank';
import ScoreRecord from '../pages/scores/create/ScoreRecord';
import SharedScores from '../pages/scores/library/SharedScores';
import AlbumDetail from '../pages/scores/albums/AlbumDetail';
import Albums from '../pages/scores/albums/Albums';
import ExploreAlbums from '../pages/scores/albums/ExploreAlbums';
import PublicAlbumDetail from '../pages/scores/albums/PublicAlbumDetail';
import SearchResults from '../pages/search/SearchResults';
import PublicProfile from '../pages/people/PublicProfile';
import AdminAiTasks from '../pages/admin/AdminAiTasks';
import AdminAnnouncements from '../pages/admin/AdminAnnouncements';
import AdminLayout from '../components/admin/AdminLayout';
import AdminMemberDetail from '../pages/admin/AdminMemberDetail';
import AdminMembers from '../pages/admin/AdminMembers';
import AdminOfficialScores from '../pages/admin/AdminOfficialScores';
import AdminPractice from '../pages/admin/AdminPractice';
import AdminPendingScores from '../pages/admin/AdminPendingScores';
import AdminReports from '../pages/admin/AdminReports';
import AdminForum from '../pages/admin/AdminForum';
import AdminActivity from '../pages/admin/AdminActivity';
import AdminScores from '../pages/admin/AdminScores';
import AdminSystem from '../pages/admin/AdminSystem';
import AdminTags from '../pages/admin/AdminTags';
import AdminComposers from '../pages/admin/AdminComposers';
import ComposerDetail from '../pages/composers/ComposerDetail';
import Composers from '../pages/composers/Composers';
import ExploreScores from '../pages/scores/library/ExploreScores';
import OfficialRequests from '../pages/scores/library/OfficialRequests';
import OfficialScores from '../pages/scores/library/OfficialScores';
import PracticeHistory from '../pages/scores/practice/PracticeHistory';
import PracticeStats from '../pages/scores/practice/PracticeStats';
import StudioSessionReport from '../pages/scores/practice/StudioSessionReport';
import StudioPlayer from '../pages/scores/practice/StudioPlayer';
import MyPlan from '../pages/billing/MyPlan';
import Pricing from '../pages/billing/Pricing';
import BillingResult from '../pages/billing/BillingResult';
import AdminRevenue from '../pages/admin/AdminRevenue';
import AdminPlans from '../pages/admin/AdminPlans';
import AdminMemberPlans from '../pages/admin/AdminMemberPlans';
import AdminTeams from '../pages/admin/AdminTeams';
import AdminRoles from '../pages/admin/AdminRoles';
import AdminHome from '../pages/admin/AdminHome';
import AdminTeamDetail from '../pages/admin/AdminTeamDetail';
import GuestRoute from './GuestRoute';
import ProtectedRoute from './ProtectedRoute';
import RootLayout from './RootLayout';
import UserArea from './UserArea';
import WorkspaceHome from '../pages/home/WorkspaceHome';
import NotFound from '../pages/NotFound';
import GuestLayout from '../components/layout/GuestLayout';
import PublicScore from '../pages/scores/library/PublicScore';
import Teams from '../pages/teams/Teams';
import TeamDetail from '../pages/teams/TeamDetail';
import TeamInvite from '../pages/teams/TeamInvite';
import MyTasks from '../pages/teams/MyTasks';
import ShowBoard from '../pages/teams/ShowBoard';
import Forum from '../pages/forum/Forum';
import ForumCompose from '../pages/forum/ForumCompose';
import ForumThread from '../pages/forum/ForumThread';
// Nạp sau cùng để CSS của trang lỗi (dùng chung not-found.css) giữ đúng thứ tự như trước khi có trang lỗi
import RouteError from './RouteError';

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
        element={
          <GuestRoute>
            <Login />
          </GuestRoute>
        }
      />
      {/* Trang người dùng nằm trong khung chung (thanh trên + nội dung). "/" là trang làm việc khi đã đăng nhập,
          trang giới thiệu khi chưa (xem UserArea) */}
      <Route element={<UserArea />}>
        {/* Trang con lỗi thì chỉ phần nội dung đổi sang trang lỗi, thanh điều hướng vẫn còn */}
        <Route errorElement={<RouteError embedded />}>
          <Route index element={<WorkspaceHome />} />
          <Route path="/profile" element={<UserProfile />} />
          <Route path="/settings/notifications" element={<NotificationSettings />} />
          <Route path="/scores" element={<ScoreLibrary />} />
          <Route path="/scores/upload" element={<ScoreUpload />} />
          <Route path="/scores/import" element={<ScoreImport />} />
          <Route path="/scores/blank" element={<ScoreBlank />} />
          <Route path="/scores/record" element={<ScoreRecord />} />
          <Route path="/explore" element={<ExploreScores />} />
          <Route path="/explore/albums" element={<ExploreAlbums />} />
          <Route path="/explore/albums/:id" element={<PublicAlbumDetail />} />
          <Route path="/search" element={<SearchResults />} />
          <Route path="/u/:id" element={<PublicProfile />} />
          <Route path="/pricing" element={<Pricing />} />
          <Route path="/billing" element={<MyPlan />} />
          <Route path="/billing/result" element={<BillingResult />} />
          <Route path="/composers" element={<Composers />} />
          <Route path="/composers/:slug" element={<ComposerDetail />} />
          <Route path="/scores/official" element={<OfficialScores />} />
          <Route path="/scores/official-requests" element={<OfficialRequests />} />
          <Route path="/scores/shared" element={<SharedScores />} />
          <Route path="/scores/trash" element={<ScoreTrash />} />
          <Route path="/scores/:id" element={<ScoreDetail />} />
          <Route path="/scores/:id/suggestions/:suggestionId" element={<SuggestionReview />} />
          <Route path="/scores/:id/processing" element={<ScoreProcessing />} />
          <Route path="/scores/:id/review" element={<ScoreReview />} />
          <Route path="/albums" element={<Albums />} />
          <Route path="/albums/:id" element={<AlbumDetail />} />
          <Route path="/practice-history" element={<PracticeHistory />} />
          <Route path="/practice-stats" element={<PracticeStats />} />
          {/* Lịch sử Studio gộp vào lịch sử luyện tập (ST-11); giữ đường dẫn cũ cho liên kết đã lưu */}
          <Route path="/studio/history" element={<Navigate to="/practice-history" replace />} />
          <Route path="/studio/sessions/:sessionId/report" element={<StudioSessionReport />} />
          {/* Diễn đàn (mục 5.5) */}
          <Route path="/forum" element={<Forum />} />
          <Route path="/forum/new" element={<ForumCompose />} />
          <Route path="/forum/threads/:id" element={<ForumThread />} />
          <Route path="/forum/threads/:id/edit" element={<ForumCompose />} />
          {/* Team và Show (mục 4.1) */}
          <Route path="/my-tasks" element={<MyTasks />} />
          <Route path="/teams" element={<Teams />} />
          <Route path="/teams/invite/:token" element={<TeamInvite />} />
          <Route path="/teams/:id" element={<TeamDetail />} />
          <Route path="/teams/:teamId/shows/:showId" element={<ShowBoard />} />
        </Route>
      </Route>

      {/* Trang bản nhạc công khai cho khách (mục 5.2); người đã đăng nhập được chuyển sang /scores/:id */}
      <Route element={<GuestLayout />}>
        <Route path="/s/:scoreId" element={<PublicScore />} />
      </Route>
      <Route path="/s/:id/play" element={<PublicScorePlayer />} />

      {/* Trình chỉnh sửa và trình phát dùng toàn màn hình, có thanh công cụ riêng */}
      <Route
        path="/scores/:id/edit"
        element={
          <ProtectedRoute allowedRole="USER">
            <ScoreViewer />
          </ProtectedRoute>
        }
      />
      <Route
        path="/scores/:id/play"
        element={
          <ProtectedRoute allowedRole="USER">
            <ScorePlayer />
          </ProtectedRoute>
        }
      />
      <Route
        path="/studio/scores/:scoreId/play"
        element={
          <ProtectedRoute allowedRole="USER">
            <StudioPlayer />
          </ProtectedRoute>
        }
      />
      <Route
        path="/teams/:teamId/shows/:showId/perform"
        element={
          <ProtectedRoute allowedRole="USER">
            <ShowPerform />
          </ProtectedRoute>
        }
      />
      {import.meta.env.DEV && (
        <Route
          path="/dev/editor-spike/:id"
          element={
            <ProtectedRoute allowedRole="USER">
              <EditorSpike />
            </ProtectedRoute>
          }
        />
      )}
      <Route
        path="/admin"
        element={
          <ProtectedRoute allowedRole="ADMIN">
            <AdminLayout />
          </ProtectedRoute>
        }
      >
        <Route errorElement={<RouteError embedded admin />}>
          <Route index element={<AdminHome />} />
          <Route path="profile" element={<UserProfile admin />} />
          <Route path="members" element={<AdminMembers />} />
          <Route path="roles" element={<AdminRoles />} />
          <Route path="members/:id" element={<AdminMemberDetail />} />
          <Route path="practice" element={<AdminPractice />} />
          <Route path="teams" element={<AdminTeams />} />
          <Route path="teams/:id" element={<AdminTeamDetail />} />
          <Route path="scores" element={<AdminScores />} />
          <Route path="scores/:id" element={<ScoreDetail admin />} />
          <Route path="scores/:id/edit" element={<ScoreViewer />} />
          <Route path="scores/:id/play" element={<ScorePlayer />} />
          <Route path="scores/:id/processing" element={<ScoreProcessing />} />
          <Route path="scores/:id/review" element={<ScoreReview />} />
          <Route path="pending-scores" element={<AdminPendingScores />} />
          <Route path="reports" element={<AdminReports />} />
          <Route path="forum" element={<AdminForum />} />
          <Route path="activity" element={<AdminActivity />} />
          <Route path="official-scores" element={<AdminOfficialScores />} />
          <Route path="announcements" element={<AdminAnnouncements />} />
          <Route path="tags" element={<AdminTags />} />
          <Route path="revenue" element={<AdminRevenue />} />
          <Route path="plans" element={<AdminPlans />} />
          <Route path="member-plans" element={<AdminMemberPlans />} />
          <Route path="composers" element={<AdminComposers />} />
          <Route path="ai-tasks" element={<AdminAiTasks />} />
          <Route path="system" element={<AdminSystem />} />
          <Route path="*" element={<NotFound embedded />} />
        </Route>
      </Route>

      {/* Đường dẫn không khớp route nào: trang 404, khách và người đã đăng nhập đều thấy (không bắt đăng nhập) */}
      <Route path="*" element={<NotFound />} />
    </Route>,
  ),
);

export default router;
