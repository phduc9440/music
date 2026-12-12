package com.ptit.music_be.service.score.impl;

import java.time.LocalDateTime;
import java.util.Collection;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.stream.Collectors;

import org.springframework.context.ApplicationEventPublisher;
import org.springframework.data.domain.Page;
import org.springframework.data.domain.PageRequest;
import org.springframework.data.domain.Sort;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.util.StringUtils;

import com.ptit.music_be.dto.enums.ai.AiTaskStatus;
import com.ptit.music_be.dto.enums.ai.ProcessingStatus;
import com.ptit.music_be.dto.enums.auth.AdminPermission;
import com.ptit.music_be.dto.enums.notification.NotificationType;
import com.ptit.music_be.dto.enums.score.DifficultyLevel;
import com.ptit.music_be.dto.enums.score.FileType;
import com.ptit.music_be.dto.enums.score.ScoreAccess;
import com.ptit.music_be.dto.enums.score.ScoreLicense;
import com.ptit.music_be.dto.enums.score.ScoreSource;
import com.ptit.music_be.dto.enums.score.Visibility;
import com.ptit.music_be.dto.request.score.ScoreUpdateRequest;
import com.ptit.music_be.dto.response.ai.AiTaskResponse;
import com.ptit.music_be.dto.response.common.PageResponse;
import com.ptit.music_be.dto.response.library.TagResponse;
import com.ptit.music_be.dto.response.score.ScoreDetailResponse;
import com.ptit.music_be.dto.response.score.ScoreSummaryResponse;
import com.ptit.music_be.entity.AiTask;
import com.ptit.music_be.entity.Member;
import com.ptit.music_be.entity.Score;
import com.ptit.music_be.entity.ScoreFile;
import com.ptit.music_be.entity.ScoreTag;
import com.ptit.music_be.entity.Tag;
import com.ptit.music_be.entity.Team;
import com.ptit.music_be.event.RewardEarnedEvent;
import com.ptit.music_be.event.RewardReason;
import com.ptit.music_be.event.ScoreTrashedByAdminEvent;
import com.ptit.music_be.exception.AppException;
import com.ptit.music_be.exception.code.AccountErrorCode;
import com.ptit.music_be.exception.code.LibraryErrorCode;
import com.ptit.music_be.exception.code.ScoreErrorCode;
import com.ptit.music_be.mapper.AiTaskMapper;
import com.ptit.music_be.mapper.ScoreFileMapper;
import com.ptit.music_be.repository.ai.AiTaskRepository;
import com.ptit.music_be.repository.auth.MemberRepository;
import com.ptit.music_be.repository.library.TagRepository;
import com.ptit.music_be.repository.score.MemberScoreRepository;
import com.ptit.music_be.repository.score.OfficialRequestRepository;
import com.ptit.music_be.repository.score.ScoreCounterRepository;
import com.ptit.music_be.repository.score.ScoreFileRepository;
import com.ptit.music_be.repository.score.ScoreRepository;
import com.ptit.music_be.repository.score.ScoreReviewRepository;
import com.ptit.music_be.repository.score.ScoreTagRepository;
import com.ptit.music_be.repository.team.TeamRepository;
import com.ptit.music_be.service.notification.NotificationService;
import com.ptit.music_be.service.permission.AccessDecision;
import com.ptit.music_be.service.permission.ScorePermissionService;
import com.ptit.music_be.service.score.CopyOptions;
import com.ptit.music_be.service.score.PublicScoreFilter;
import com.ptit.music_be.service.score.ScoreCopyService;
import com.ptit.music_be.service.score.ScoreFileService;
import com.ptit.music_be.service.score.ScoreRanker;
import com.ptit.music_be.service.score.ScoreService;
import com.ptit.music_be.utils.ScoreTitles;
import com.ptit.music_be.utils.SecurityUtils;

import lombok.AccessLevel;
import lombok.RequiredArgsConstructor;
import lombok.experimental.FieldDefaults;

@Service
@RequiredArgsConstructor
@FieldDefaults(level = AccessLevel.PRIVATE, makeFinal = true)
public class ScoreServiceImpl implements ScoreService {

    static final int DEFAULT_PAGE_SIZE = 10;
    static final int MAX_PAGE_SIZE = 50;
    static final int MAX_KEYWORD_LENGTH = 100;
    static final int MAX_TAGS_PER_SCORE = 10;
    static final int MAX_DELETE_REASON_LENGTH = 500;
    /** Số bản phối tối đa mỗi người tạo trong 24 giờ (mục R4). */
    static final int MAX_FORKS_PER_DAY = 20;

    MemberRepository memberRepository;
    ScoreRepository scoreRepository;
    TeamRepository teamRepository;
    ScoreFileRepository scoreFileRepository;
    AiTaskRepository aiTaskRepository;
    TagRepository tagRepository;
    MemberScoreRepository memberScoreRepository;
    ScoreReviewRepository scoreReviewRepository;
    ScoreRanker scoreRanker;
    ScoreCounterRepository scoreCounterRepository;
    OfficialRequestRepository officialRequestRepository;
    ScoreTagRepository scoreTagRepository;
    ScoreFileService scoreFileService;
    ScoreCopyService scoreCopyService;
    NotificationService notificationService;
    ScorePermissionService scorePermissionService;
    ApplicationEventPublisher eventPublisher;
    ScoreFileMapper scoreFileMapper;
    AiTaskMapper aiTaskMapper;

    // ------------------------------------------------------------------ danh sách

    @Override
    @Transactional(readOnly = true)
    public PageResponse<ScoreSummaryResponse> getMyScores(
            int page,
            int size,
            String keyword,
            String status,
            String source,
            String difficulty,
            String tagId,
            String sort) {
        Member member = memberRepository
                .findByEmail(SecurityUtils.getCurrentEmail())
                .orElseThrow(() -> new AppException(AccountErrorCode.USER_NOT_EXISTED));

        // Chuẩn hóa tham số: page >= 0, 1 <= size <= 50, keyword đã trim và cắt tối đa 100 ký tự
        int safePage = Math.max(page, 0);
        int safeSize = size <= 0 ? DEFAULT_PAGE_SIZE : Math.min(size, MAX_PAGE_SIZE);
        String safeKeyword = normalizeKeyword(keyword);
        // Giá trị lọc sai (ví dụ status=ABC) thì báo lỗi 2020 thay vì âm thầm bỏ qua
        String safeStatus = parseEnumName(status, ProcessingStatus.class);
        String safeSource = parseEnumName(source, ScoreSource.class);
        String safeDifficulty = parseEnumName(difficulty, DifficultyLevel.class);
        String safeTagId = tagId == null ? "" : tagId.trim();

        PageRequest pageable = PageRequest.of(safePage, safeSize, toSort(sort));
        Page<Score> result = scoreRepository.searchOfMember(
                member.getId(), safeKeyword, safeStatus, safeSource, safeDifficulty, safeTagId, pageable);

        Map<String, ScoreFile> thumbnails = loadThumbnails(result.getContent());
        Map<String, List<TagResponse>> tagsByScore = loadTags(result.getContent());
        List<ScoreSummaryResponse> content = result.getContent().stream()
                .map(score -> toSummary(
                        score, thumbnails.get(score.getId()), tagsByScore.getOrDefault(score.getId(), List.of())))
                .toList();
        applyRatings(content);

        return PageResponse.<ScoreSummaryResponse>builder()
                .content(content)
                .pageNumber(result.getNumber())
                .pageSize(result.getSize())
                .totalElements(result.getTotalElements())
                .totalPages(result.getTotalPages())
                .build();
    }

    // ------------------------------------------------------------------ chi tiết

    @Override
    @Transactional(readOnly = true)
    public PageResponse<ScoreSummaryResponse> getSharedWithMe(int page, int size) {
        Member member = memberRepository
                .findByEmail(SecurityUtils.getCurrentEmail())
                .orElseThrow(() -> new AppException(AccountErrorCode.USER_NOT_EXISTED));
        int safeSize = size <= 0 ? DEFAULT_PAGE_SIZE : Math.min(size, MAX_PAGE_SIZE);
        Page<Score> result =
                scoreRepository.findSharedWithMember(member.getId(), PageRequest.of(Math.max(page, 0), safeSize));

        Map<String, ScoreFile> thumbnails = loadThumbnails(result.getContent());
        Map<String, List<TagResponse>> tagsByScore = loadTags(result.getContent());
        Map<String, String> levels = new HashMap<>();
        for (var share : memberScoreRepository.findByMember(member)) {
            if (share.getPermission() != null) {
                levels.put(share.getScore().getId(), share.getPermission().name());
            }
        }
        List<ScoreSummaryResponse> content = result.getContent().stream()
                .map(score -> {
                    ScoreSummaryResponse summary = toSummary(
                            score, thumbnails.get(score.getId()), tagsByScore.getOrDefault(score.getId(), List.of()));
                    summary.setAccessLevel(levels.get(score.getId()));
                    summary.setOwnerEmail(
                            score.getMember() == null ? null : score.getMember().getEmail());
                    return summary;
                })
                .toList();
        applyRatings(content);
        return PageResponse.<ScoreSummaryResponse>builder()
                .content(content)
                .pageNumber(result.getNumber())
                .pageSize(result.getSize())
                .totalElements(result.getTotalElements())
                .totalPages(result.getTotalPages())
                .build();
    }

    @Override
    @Transactional(readOnly = true)
    public ScoreDetailResponse getScore(String scoreId) {
        Score score = findScore(scoreId);
        scoreFileService.checkCanView(score);
        scorePermissionService.auditModeratorAccess(score, "VIEW");
        return toDetail(score);
    }

    // ------------------------------------------------------------------ sửa thông tin

    @Override
    @Transactional
    public ScoreDetailResponse updateScore(String scoreId, ScoreUpdateRequest request) {
        Score score = findScore(scoreId);
        scoreFileService.checkCanEdit(score);

        // PATCH: trường nào null thì giữ nguyên
        if (request.getTitle() != null) {
            String title = request.getTitle().trim();
            if (!ScoreTitles.isValid(title)) {
                throw new AppException(ScoreErrorCode.SCORE_TITLE_INVALID);
            }
            score.setTitle(title);
        }
        if (request.getComposer() != null) {
            score.setComposer(blankToNull(request.getComposer()));
        }
        if (request.getStudyNotes() != null) {
            score.setStudyNotes(blankToNull(request.getStudyNotes()));
        }
        if (request.getDifficulty() != null) {
            score.setDifficulty(request.getDifficulty());
        }
        if (request.getVisibility() != null) {
            changeVisibility(score, request.getVisibility());
        }
        if (request.getAllowDownload() != null) {
            // Chỉ chủ sở hữu quyết định người khác có được tải hay không
            scoreFileService.checkCanManageSharing(score);
            score.setAllowDownload(request.getAllowDownload());
        }
        if (request.getLicense() != null || request.getAllowArrange() != null) {
            scoreFileService.checkCanManageSharing(score);
            applyLicense(score, request.getLicense(), request.getAllowArrange());
        }

        return toDetail(scoreRepository.save(score));
    }

    /**
     * Đổi chế độ hiển thị. Chỉ chủ sở hữu hoặc ADMIN được đổi. Chủ xin PUBLIC thì thành PENDING chờ ADMIN duyệt; ADMIN
     * đặt PUBLIC thì có hiệu lực ngay; về PRIVATE thì có hiệu lực ngay (kể cả hủy yêu cầu đang chờ).
     */
    private void changeVisibility(Score score, Visibility requested) {
        scoreFileService.checkCanManageSharing(score);
        String current = score.getVisibility() == null ? Visibility.PRIVATE.name() : score.getVisibility();
        if (requested == Visibility.PRIVATE) {
            score.setVisibility(Visibility.PRIVATE.name());
            score.setRejectReason(null);
        } else if (SecurityUtils.hasPermission(AdminPermission.SCORES_APPROVE)) {
            score.setVisibility(Visibility.PUBLIC.name());
            score.setRejectReason(null);
        } else if (!Visibility.PUBLIC.name().equals(current)) {
            score.setVisibility(Visibility.PENDING.name());
            score.setRejectReason(null);
            if (!Visibility.PENDING.name().equals(current)) { // xin lại khi đang chờ thì không báo lần nữa
                Member me = memberRepository
                        .findByEmail(SecurityUtils.getCurrentEmail())
                        .orElse(null);
                notificationService.notifyAdmins(
                        me,
                        NotificationType.PUBLISH_REQUESTED,
                        score.getId(),
                        "Có bản nhạc xin công khai: \"" + score.getTitle() + "\"",
                        NotificationService.params("title", score.getTitle()));
            }
        }
    }

    @Override
    @Transactional(readOnly = true)
    public PageResponse<ScoreSummaryResponse> getPendingPublic(int page, int size) {
        SecurityUtils.requirePermission(AdminPermission.SCORES_APPROVE);
        int safeSize = size <= 0 ? DEFAULT_PAGE_SIZE : Math.min(size, MAX_PAGE_SIZE);
        // Bản gửi duyệt mới nhất lên đầu
        Page<Score> result = scoreRepository.findByVisibility(
                Visibility.PENDING.name(),
                PageRequest.of(Math.max(page, 0), safeSize, Sort.by(Sort.Direction.DESC, "updatedAt")));
        Map<String, ScoreFile> thumbnails = loadThumbnails(result.getContent());
        Map<String, List<TagResponse>> tagsByScore = loadTags(result.getContent());
        List<ScoreSummaryResponse> content = result.getContent().stream()
                .map(score -> {
                    ScoreSummaryResponse summary = toSummary(
                            score, thumbnails.get(score.getId()), tagsByScore.getOrDefault(score.getId(), List.of()));
                    summary.setOwnerEmail(
                            score.getMember() == null ? null : score.getMember().getEmail());
                    return summary;
                })
                .toList();
        return PageResponse.<ScoreSummaryResponse>builder()
                .content(content)
                .pageNumber(result.getNumber())
                .pageSize(result.getSize())
                .totalElements(result.getTotalElements())
                .totalPages(result.getTotalPages())
                .build();
    }

    @Override
    @Transactional(readOnly = true)
    public PageResponse<ScoreSummaryResponse> getAllForAdmin(
            int page,
            int size,
            String keyword,
            String visibility,
            String official,
            String source,
            String difficulty,
            String sort) {
        SecurityUtils.requirePermission(AdminPermission.SCORES_MODERATE);
        int safeSize = size <= 0 ? DEFAULT_PAGE_SIZE : Math.min(size, MAX_PAGE_SIZE);
        String safeOfficial = official == null ? "" : official.trim().toLowerCase();
        if (!safeOfficial.isEmpty() && !"true".equals(safeOfficial) && !"false".equals(safeOfficial)) {
            throw new AppException(AccountErrorCode.INVALID_REQUEST);
        }
        Page<Score> result = scoreRepository.searchAllForAdmin(
                normalizeKeyword(keyword),
                parseEnumName(visibility, Visibility.class),
                safeOfficial,
                parseEnumName(source, ScoreSource.class),
                parseEnumName(difficulty, DifficultyLevel.class),
                PageRequest.of(Math.max(page, 0), safeSize, adminSort(sort)));
        return toSummaryPage(result, true);
    }

    /** Sắp xếp danh sách admin theo danh sách trắng, luôn kèm id để thứ tự ổn định giữa các trang. */
    private static Sort adminSort(String sort) {
        String key = sort == null ? "" : sort.trim().toUpperCase();
        Sort.Order primary =
                switch (key) {
                    case "", "UPDATED" -> Sort.Order.desc("updatedAt");
                    case "CREATED" -> Sort.Order.desc("createdAt");
                    case "TITLE" -> Sort.Order.asc("title");
                    case "VIEWS" -> Sort.Order.desc("viewCount");
                    default -> throw new AppException(AccountErrorCode.INVALID_REQUEST);
                };
        return Sort.by(primary, Sort.Order.asc("id"));
    }

    @Override
    @Transactional
    public ScoreDetailResponse setVisibilityByAdmin(String scoreId, Visibility visibility, String reason) {
        SecurityUtils.requirePermission(AdminPermission.SCORES_MODERATE);
        if (visibility == null || visibility == Visibility.PENDING) {
            throw new AppException(AccountErrorCode.INVALID_REQUEST);
        }
        Score score = findScore(scoreId);
        String current = score.getVisibility() == null ? Visibility.PRIVATE.name() : score.getVisibility();
        if (current.equals(visibility.name())) {
            return toDetail(score);
        }
        // Admin chỉ kiểm duyệt: duyệt bản đang chờ (PENDING → PUBLIC) hoặc gỡ bản đã công khai (PUBLIC → PRIVATE).
        // Không tự công khai bản riêng tư của người khác khi chủ chưa xin.
        if (visibility == Visibility.PUBLIC && !Visibility.PENDING.name().equals(current)) {
            throw new AppException(ScoreErrorCode.SCORE_NOT_PENDING_PUBLIC);
        }
        if (visibility == Visibility.PRIVATE && !Visibility.PUBLIC.name().equals(current)) {
            throw new AppException(ScoreErrorCode.SCORE_NOT_PUBLIC);
        }
        if (visibility == Visibility.PUBLIC) {
            score.setVisibility(Visibility.PUBLIC.name());
            score.setRejectReason(null);
        } else {
            // Gỡ công khai: bản không còn public thì cũng rời kho bản nhạc mẫu
            score.setVisibility(Visibility.PRIVATE.name());
            score.setRejectReason(blankToNull(reason));
            score.setIsOfficial(false);
        }
        Score saved = scoreRepository.save(score);
        if (visibility == Visibility.PUBLIC) {
            publishRewardIfOwned(score);
        }
        boolean selfOwned = score.getMember() != null
                && score.getMember().getEmail() != null
                && score.getMember().getEmail().equalsIgnoreCase(SecurityUtils.getCurrentEmail());
        if (!selfOwned) {
            boolean makePublic = visibility == Visibility.PUBLIC;
            notificationService.notify(
                    score.getMember(),
                    null,
                    makePublic ? NotificationType.PUBLISH_APPROVED : NotificationType.PUBLISH_REJECTED,
                    score.getId(),
                    "Bản nhạc \"" + score.getTitle() + "\""
                            + (makePublic ? " đã được duyệt công khai" : " đã bị quản trị viên gỡ công khai")
                            + (!makePublic && saved.getRejectReason() != null ? ": " + saved.getRejectReason() : ""),
                    NotificationService.params(
                            "title",
                            score.getTitle(),
                            "variant",
                            makePublic ? null : "unpublished",
                            "reason",
                            makePublic ? null : saved.getRejectReason()));
        }
        return toDetail(saved);
    }

    @Override
    @Transactional(readOnly = true)
    public PageResponse<ScoreSummaryResponse> getOfficialScores(
            int page, int size, String keyword, String difficulty, String composerId) {
        int safeSize = size <= 0 ? DEFAULT_PAGE_SIZE : Math.min(size, MAX_PAGE_SIZE);
        Page<Score> result = scoreRepository.searchOfficial(
                normalizeKeyword(keyword),
                parseEnumName(difficulty, DifficultyLevel.class),
                composerId == null ? "" : composerId.trim(),
                PageRequest.of(Math.max(page, 0), safeSize));
        PageResponse<ScoreSummaryResponse> cards = toSummaryPage(result, false);
        applyRatings(cards.getContent());
        return cards;
    }

    @Override
    @Transactional(readOnly = true)
    public PageResponse<ScoreSummaryResponse> getPublicScores(
            int page, int size, PublicScoreFilter filter, String sort) {
        int safeSize = size <= 0 ? DEFAULT_PAGE_SIZE : Math.min(size, MAX_PAGE_SIZE);
        int safePage = Math.max(page, 0);
        String safeKeyword = normalizeKeyword(filter.keyword());
        String safeDifficulty = parseEnumName(filter.difficulty(), DifficultyLevel.class);
        String safeTagId = filter.tagId() == null ? "" : filter.tagId().trim();
        String safeComposerId =
                filter.composerId() == null ? "" : filter.composerId().trim();
        String safeKey = filter.key() == null ? "" : filter.key().trim();
        // Số khuông: 1 = một bè, 2 = hai khuông, 3 = từ ba khuông trở lên
        int staffMin = 0;
        int staffMax = 0;
        if (filter.staffs() != null) {
            switch (filter.staffs()) {
                case 1 -> staffMin = staffMax = 1;
                case 2 -> staffMin = staffMax = 2;
                case 3 -> {
                    staffMin = 3;
                    staffMax = Integer.MAX_VALUE;
                }
                default -> throw new AppException(AccountErrorCode.INVALID_REQUEST);
            }
        }
        String key = sort == null ? "" : sort.trim().toUpperCase(Locale.ROOT);
        if ("BEST".equals(key) || "CONTRIBUTORS".equals(key)) {
            // Xếp hạng nhiều yếu tố (khớp từ khóa, lượt xem, điểm sao, đóng góp của người đăng): lấy ứng viên nhiều
            // lượt xem
            // nhất rồi xếp lại, xem ScoreRanking
            Page<Score> candidates = scoreRepository.searchPublic(
                    safeKeyword,
                    safeDifficulty,
                    safeTagId,
                    safeComposerId,
                    staffMin,
                    staffMax,
                    safeKey,
                    PageRequest.of(0, RANK_CANDIDATES, Sort.by(Sort.Order.desc("viewCount"), Sort.Order.asc("id"))));
            List<Score> ranked = scoreRanker.rank(
                    candidates.getContent(),
                    filter.keyword(),
                    "BEST".equals(key) ? ScoreRanker.Mode.BEST : ScoreRanker.Mode.CONTRIBUTORS);
            int from = Math.min(safePage * safeSize, ranked.size());
            int to = Math.min(from + safeSize, ranked.size());
            long total = Math.min(candidates.getTotalElements(), RANK_CANDIDATES);
            return toExplorePage(new org.springframework.data.domain.PageImpl<>(
                    ranked.subList(from, to), PageRequest.of(safePage, safeSize), total));
        }
        Page<Score> result =
                switch (key) {
                    case "", "NEWEST" ->
                        scoreRepository.searchPublic(
                                safeKeyword,
                                safeDifficulty,
                                safeTagId,
                                safeComposerId,
                                staffMin,
                                staffMax,
                                safeKey,
                                PageRequest.of(
                                        safePage,
                                        safeSize,
                                        Sort.by(Sort.Order.desc("createdAt"), Sort.Order.asc("id"))));
                    case "VIEWS" ->
                        scoreRepository.searchPublic(
                                safeKeyword,
                                safeDifficulty,
                                safeTagId,
                                safeComposerId,
                                staffMin,
                                staffMax,
                                safeKey,
                                PageRequest.of(
                                        safePage,
                                        safeSize,
                                        Sort.by(Sort.Order.desc("viewCount"), Sort.Order.asc("id"))));
                    case "RATING" ->
                        scoreRepository.searchPublicTopRated(
                                safeKeyword,
                                safeDifficulty,
                                safeTagId,
                                safeComposerId,
                                staffMin,
                                staffMax,
                                safeKey,
                                PageRequest.of(safePage, safeSize));
                    default -> throw new AppException(AccountErrorCode.INVALID_REQUEST);
                };
        return toExplorePage(result);
    }

    @Override
    @Transactional(readOnly = true)
    public ScoreSummaryResponse getPublicScore(String scoreId) {
        Score score = scoreRepository
                .findById(scoreId)
                .filter(s -> Visibility.PUBLIC.name().equals(s.getVisibility()))
                .orElseThrow(() -> new AppException(ScoreErrorCode.SCORE_NOT_EXISTED));
        return toExplorePage(new org.springframework.data.domain.PageImpl<>(List.of(score)))
                .getContent()
                .get(0);
    }

    /** Thẻ ở trang Khám phá: thêm tên người chia sẻ, lượt xem và điểm sao; không lộ email chủ sở hữu. */
    @Override
    @Transactional(readOnly = true)
    public List<ScoreSummaryResponse> getTopScoresSince(java.time.LocalDate since, int limit) {
        int size = Math.min(Math.max(limit, 1), MAX_PAGE_SIZE);
        // Lấy dư ứng viên theo lượt xem trong khoảng rồi xếp lại có tính điểm sao và đóng góp của người đăng
        List<Object[]> rows = scoreCounterRepository.topViewedSince(since, size * 5);
        Map<String, Long> views = new LinkedHashMap<>();
        for (Object[] row : rows) {
            views.put((String) row[0], ((Number) row[1]).longValue());
        }
        if (views.isEmpty()) {
            return List.of();
        }
        List<Score> candidates = scoreRepository.findAllById(views.keySet()).stream()
                .filter(s -> Visibility.PUBLIC.name().equals(s.getVisibility()) && s.getOriginalScoreId() == null)
                .toList();
        List<Score> top = scoreRanker.rank(candidates, "", ScoreRanker.Mode.BEST, views).stream()
                .limit(size)
                .toList();
        List<ScoreSummaryResponse> cards = toExplorePage(new org.springframework.data.domain.PageImpl<>(top))
                .getContent();
        cards.forEach(card -> card.setViewCount(views.getOrDefault(card.getId(), 0L)));
        return cards;
    }

    @Override
    @Transactional(readOnly = true)
    public PageResponse<ScoreSummaryResponse> getPublicScoresOfMember(String memberId, int page, int size) {
        int safeSize = size <= 0 ? DEFAULT_PAGE_SIZE : Math.min(size, MAX_PAGE_SIZE);
        return toExplorePage(scoreRepository.findPublicByMember(
                memberId == null ? "" : memberId, PageRequest.of(Math.max(page, 0), safeSize)));
    }

    /** Số ứng viên tối đa được xếp hạng lại khi sắp xếp BEST / CONTRIBUTORS (lấy theo lượt xem giảm dần). */
    private static final int RANK_CANDIDATES = 500;

    private PageResponse<ScoreSummaryResponse> toExplorePage(Page<Score> result) {
        PageResponse<ScoreSummaryResponse> page = toSummaryPage(result, false);
        Map<String, Score> byId = result.getContent().stream().collect(Collectors.toMap(Score::getId, s -> s));
        for (ScoreSummaryResponse card : page.getContent()) {
            Member owner = byId.get(card.getId()).getMember();
            card.setOwnerName(owner == null || !StringUtils.hasText(owner.getFullName()) ? null : owner.getFullName());
        }
        applyRatings(page.getContent());
        return page;
    }

    /**
     * Gắn điểm sao trung bình (làm tròn 1 chữ số) và số lượt chấm vào các thẻ, một truy vấn cho cả trang. Bản chưa ai
     * chấm: trung bình null, số lượt 0. Mọi danh sách bản nhạc dùng chung để thẻ hiện đủ số liệu như nhau.
     */
    private void applyRatings(List<ScoreSummaryResponse> cards) {
        if (cards.isEmpty()) {
            return;
        }
        Map<String, ScoreReviewRepository.ScoreRatingStats> ratings = new HashMap<>();
        scoreReviewRepository
                .getRatingStatsFor(
                        cards.stream().map(ScoreSummaryResponse::getId).toList())
                .forEach(r -> ratings.put(r.getScoreId(), r));
        for (ScoreSummaryResponse card : cards) {
            ScoreReviewRepository.ScoreRatingStats stats = ratings.get(card.getId());
            card.setRatingCount(stats == null || stats.getRatingCount() == null ? 0L : stats.getRatingCount());
            card.setRatingAverage(
                    stats == null || stats.getAverage() == null ? null : Math.round(stats.getAverage() * 10.0) / 10.0);
        }
    }

    @Override
    @Transactional(readOnly = true)
    public PageResponse<ScoreSummaryResponse> getOfficialCandidates(int page, int size, String keyword) {
        SecurityUtils.requirePermission(AdminPermission.OFFICIAL_LIBRARY);
        int safeSize = size <= 0 ? DEFAULT_PAGE_SIZE : Math.min(size, MAX_PAGE_SIZE);
        Page<Score> result = scoreRepository.searchOfficialCandidates(
                normalizeKeyword(keyword), PageRequest.of(Math.max(page, 0), safeSize));
        return toSummaryPage(result, true);
    }

    @Override
    @Transactional
    public ScoreDetailResponse unmarkOfficial(String scoreId) {
        SecurityUtils.requirePermission(AdminPermission.OFFICIAL_LIBRARY);
        Score score = findScore(scoreId);
        score.setIsOfficial(false);
        if (score.getOriginalScoreId() != null) {
            // Bản sao trong kho mẫu thuộc tài khoản hệ thống: vào thùng rác, bản gốc của người dùng không đụng tới
            Member actor = memberRepository
                    .findByEmail(SecurityUtils.getCurrentEmail())
                    .orElseThrow(() -> new AppException(AccountErrorCode.USER_NOT_EXISTED));
            score.setVisibility(Visibility.PRIVATE.name());
            score.setDeletedAt(LocalDateTime.now());
            score.setDeletedBy(actor.getId());
            score.setDeleteReason("Gỡ khỏi kho bản nhạc mẫu");
        }
        Score saved = scoreRepository.save(score);
        // Rút lời xin đã nhận để quản trị viên có thể xin lại bản gốc sau này
        officialRequestRepository.cancelAcceptedByCopy(scoreId);
        return toDetail(saved);
    }

    private PageResponse<ScoreSummaryResponse> toSummaryPage(Page<Score> result, boolean withOwner) {
        Map<String, ScoreFile> thumbnails = loadThumbnails(result.getContent());
        Map<String, List<TagResponse>> tagsByScore = loadTags(result.getContent());
        List<ScoreSummaryResponse> content = result.getContent().stream()
                .map(score -> {
                    ScoreSummaryResponse summary = toSummary(
                            score, thumbnails.get(score.getId()), tagsByScore.getOrDefault(score.getId(), List.of()));
                    if (withOwner) {
                        summary.setOwnerEmail(
                                score.getMember() == null
                                        ? null
                                        : score.getMember().getEmail());
                    }
                    return summary;
                })
                .toList();
        return PageResponse.<ScoreSummaryResponse>builder()
                .content(content)
                .pageNumber(result.getNumber())
                .pageSize(result.getSize())
                .totalElements(result.getTotalElements())
                .totalPages(result.getTotalPages())
                .build();
    }

    /** Bản vừa được duyệt công khai: báo cho sổ điểm để thưởng chủ bản (không phát cho bản không có chủ). */
    private void publishRewardIfOwned(Score score) {
        if (score.getMember() != null) {
            eventPublisher.publishEvent(
                    new RewardEarnedEvent(score.getMember().getId(), RewardReason.SCORE_PUBLISHED, score.getId()));
        }
    }

    @Override
    @Transactional
    public ScoreDetailResponse approvePublic(String scoreId) {
        SecurityUtils.requirePermission(AdminPermission.SCORES_APPROVE);
        Score score = findPending(scoreId);
        score.setVisibility(Visibility.PUBLIC.name());
        score.setRejectReason(null);
        Score saved = scoreRepository.save(score);
        publishRewardIfOwned(score);
        notificationService.notify(
                score.getMember(),
                null,
                NotificationType.PUBLISH_APPROVED,
                score.getId(),
                "Bản nhạc \"" + score.getTitle() + "\" đã được duyệt công khai",
                NotificationService.params("title", score.getTitle()));
        return toDetail(saved);
    }

    @Override
    @Transactional
    public ScoreDetailResponse rejectPublic(String scoreId, String reason) {
        SecurityUtils.requirePermission(AdminPermission.SCORES_APPROVE);
        Score score = findPending(scoreId);
        score.setVisibility(Visibility.PRIVATE.name());
        score.setRejectReason(blankToNull(reason));
        Score saved = scoreRepository.save(score);
        notificationService.notify(
                score.getMember(),
                null,
                NotificationType.PUBLISH_REJECTED,
                score.getId(),
                "Bản nhạc \"" + score.getTitle() + "\" bị từ chối công khai"
                        + (score.getRejectReason() == null ? "" : ": " + score.getRejectReason()),
                NotificationService.params(
                        "title", score.getTitle(), "variant", "rejected", "reason", score.getRejectReason()));
        return toDetail(saved);
    }

    // ------------------------------------------------------------------ thể loại (tags)

    @Override
    @Transactional
    public ScoreDetailResponse updateTags(String scoreId, List<String> tagIds) {
        Score score = findScore(scoreId);
        scoreFileService.checkCanEdit(score);

        Set<String> wanted = new LinkedHashSet<>(tagIds == null ? List.of() : tagIds);
        if (wanted.size() > MAX_TAGS_PER_SCORE) {
            throw new AppException(LibraryErrorCode.TOO_MANY_TAGS);
        }
        Map<String, Tag> found =
                tagRepository.findAllById(wanted).stream().collect(Collectors.toMap(Tag::getId, t -> t));
        if (found.size() != wanted.size()) {
            throw new AppException(LibraryErrorCode.TAG_NOT_EXISTED);
        }

        // Chỉ xóa tag không còn được chọn và thêm tag mới, tag giữ nguyên thì không đụng tới (orphanRemoval lo việc
        // xóa)
        score.getScoreTags().removeIf(st -> !wanted.contains(st.getTag().getId()));
        Set<String> have =
                score.getScoreTags().stream().map(st -> st.getTag().getId()).collect(Collectors.toSet());
        for (String id : wanted) {
            if (!have.contains(id)) {
                score.getScoreTags()
                        .add(ScoreTag.builder().score(score).tag(found.get(id)).build());
            }
        }
        return toDetail(scoreRepository.save(score));
    }

    private Map<String, List<TagResponse>> loadTags(Collection<Score> scores) {
        Map<String, List<TagResponse>> result = new HashMap<>();
        if (scores.isEmpty()) {
            return result;
        }
        List<String> ids = scores.stream().map(Score::getId).toList();
        for (ScoreTag st : scoreTagRepository.findByScoreIdInFetchTag(ids)) {
            result.computeIfAbsent(st.getScore().getId(), k -> new java.util.ArrayList<>())
                    .add(toTagResponse(st.getTag()));
        }
        result.values()
                .forEach(list ->
                        list.sort(java.util.Comparator.comparing(TagResponse::getName, String.CASE_INSENSITIVE_ORDER)));
        return result;
    }

    private static TagResponse toTagResponse(Tag tag) {
        return TagResponse.builder()
                .id(tag.getId())
                .name(tag.getName())
                .slug(tag.getSlug())
                .build();
    }

    // ------------------------------------------------------------------ xóa

    @Override
    @Transactional
    public void deleteScore(String scoreId) {
        deleteScore(scoreId, null);
    }

    /**
     * Chuyển bản nhạc vào thùng rác (xóa mềm): file trên đĩa và các dòng liên quan được giữ nguyên tới khi bị xóa hẳn
     * (xem {@code ScoreTrashService}). Chủ sở hữu xóa bản của mình; ADMIN chỉ xóa để kiểm duyệt bản đang PUBLIC /
     * PENDING và khi đó bản nhạc về PRIVATE để chủ khôi phục xong không tự công khai lại.
     */
    @Override
    @Transactional
    public void deleteScore(String scoreId, String reason) {
        Score score = findScore(scoreId);
        AccessDecision decision = scorePermissionService.resolve(score);
        if (!scorePermissionService.canDelete(score, decision)) {
            throw new AppException(AccountErrorCode.UNAUTHORIZED);
        }
        // Bản trong kho bản nhạc mẫu chỉ ADMIN được xóa (chủ sở hữu muốn xóa thì nhờ admin gỡ khỏi kho trước)
        if (Boolean.TRUE.equals(score.getIsOfficial())
                && !SecurityUtils.hasPermission(AdminPermission.OFFICIAL_LIBRARY)) {
            throw new AppException(ScoreErrorCode.SCORE_OFFICIAL_LOCKED);
        }
        // Đang có tác vụ chạy thì không cho xóa (worker/AI service còn đang ghi file vào thư mục của score)
        if (aiTaskRepository.existsByScoreIdAndStatusIn(
                scoreId, List.of(AiTaskStatus.PENDING, AiTaskStatus.PROCESSING))) {
            throw new AppException(ScoreErrorCode.SCORE_BUSY);
        }

        Member actor = memberRepository
                .findByEmail(SecurityUtils.getCurrentEmail())
                .orElseThrow(() -> new AppException(AccountErrorCode.USER_NOT_EXISTED));
        boolean byOwner = decision.level() == ScoreAccess.OWNER;
        String cleanReason = truncate(blankToNull(reason), MAX_DELETE_REASON_LENGTH);

        if (!byOwner) {
            scorePermissionService.auditModeratorAccess(score, "DELETE");
        }
        score.setDeletedAt(LocalDateTime.now());
        score.setDeletedBy(actor.getId());
        score.setDeleteReason(cleanReason);
        // Yêu cầu công khai đang chờ bị hủy; bản bị ADMIN gỡ thì không còn công khai và rời kho bản nhạc mẫu
        if (!byOwner || Visibility.PENDING.name().equals(score.getVisibility())) {
            score.setVisibility(Visibility.PRIVATE.name());
        }
        if (!byOwner) {
            score.setIsOfficial(false);
        }
        scoreRepository.save(score);

        if (!byOwner && score.getMember() != null) {
            eventPublisher.publishEvent(new ScoreTrashedByAdminEvent(
                    score.getId(), score.getMember().getId(), score.getTitle(), cleanReason));
        }
    }

    // ------------------------------------------------------------------ helpers

    /** Bản nhạc phải đang chờ duyệt (PENDING): tránh duyệt nhầm bản riêng tư hoặc thu hồi bản đã công khai. */
    private Score findPending(String scoreId) {
        Score score = findScore(scoreId);
        if (!Visibility.PENDING.name().equals(score.getVisibility())) {
            throw new AppException(ScoreErrorCode.SCORE_NOT_PENDING_PUBLIC);
        }
        return score;
    }

    private Score findScore(String scoreId) {
        return scoreRepository.findById(scoreId).orElseThrow(() -> new AppException(ScoreErrorCode.SCORE_NOT_EXISTED));
    }

    private ScoreSummaryResponse toSummary(Score score, ScoreFile thumbnail, List<TagResponse> tags) {
        return ScoreSummaryResponse.builder()
                .id(score.getId())
                .title(score.getTitle())
                .composer(score.getComposer())
                .difficulty(score.getDifficulty())
                .processingStatus(score.getProcessingStatus())
                .sourceType(score.getSourceType())
                .visibility(score.getVisibility())
                .isOfficial(score.getIsOfficial())
                .arrangerName(score.getArrangerName())
                .license(licenseOf(score))
                .allowArrange(score.isAllowArrange())
                .measureCount(score.getMeasureCount())
                .viewCount(score.getViewCount() == null ? 0L : score.getViewCount())
                .tags(tags)
                .thumbnailUrl(thumbnail == null ? null : "/api/files/" + thumbnail.getId() + "/download?inline=true")
                .coverUrl(score.getCoverUrl())
                .createdAt(score.getCreatedAt())
                .updatedAt(score.getUpdatedAt())
                .build();
    }

    /**
     * Bản sao trong kho mẫu thuộc tài khoản hệ thống nên chủ của bản gốc xem nó như bản của người khác. Trả về id bản gốc
     * của người đang xem để giao diện dẫn về đúng bản của họ (null nếu không phải bản sao hoặc người xem không phải chủ).
     */
    private String myOriginalScoreId(Score score) {
        if (score.getOriginalScoreId() == null) {
            return null;
        }
        String me = SecurityUtils.getCurrentEmail();
        return scoreRepository
                .findById(score.getOriginalScoreId())
                .filter(original -> original.getMember() != null
                        && me.equals(original.getMember().getEmail()))
                .map(Score::getId)
                .orElse(null);
    }

    // ------------------------------------------------------------------ giấy phép và bản phối (mục R4)

    private static ScoreLicense licenseOf(Score score) {
        return score.getLicense() == null ? ScoreLicense.ALL_RIGHTS_RESERVED : score.getLicense();
    }

    /**
     * Đổi giấy phép / cờ cho phép phối. Bản phối của CC BY-SA hoặc CC BY-NC giữ nguyên giấy phép gốc; bật cho phép phối
     * cần giấy phép khác "bảo lưu mọi quyền"; đổi về bảo lưu mọi quyền thì tự tắt cho phép phối.
     */
    private void applyLicense(Score score, ScoreLicense license, Boolean allowArrange) {
        Score source = score.getForkedFrom();
        if (license != null && source != null && licenseOf(source).locksDerivatives() && license != licenseOf(source)) {
            throw new AppException(ScoreErrorCode.SCORE_LICENSE_LOCKED);
        }
        ScoreLicense next = license != null ? license : licenseOf(score);
        if (Boolean.TRUE.equals(allowArrange) && !next.allowsDerivatives()) {
            throw new AppException(ScoreErrorCode.SCORE_LICENSE_REQUIRED);
        }
        score.setLicense(next);
        if (allowArrange != null) {
            score.setAllowArrange(allowArrange);
        }
        if (!next.allowsDerivatives()) {
            score.setAllowArrange(false);
        }
    }

    /** Bản công khai, chủ cho phép phối và giấy phép cho phép; người đã đăng nhập (cả chủ) tạo được. */
    private static boolean forkable(Score score) {
        return Visibility.PUBLIC.name().equals(score.getVisibility())
                && score.isAllowArrange()
                && licenseOf(score).allowsDerivatives();
    }

    /** Ghi công bản gốc: chỉ khi bản gốc còn công khai, tên người chia sẻ tính khi trả (không lộ email). */
    /** Tên hiển thị của thành viên: họ tên, thiếu thì phần trước @ của email; null nếu không có chủ. */
    static String displayNameOf(Member member) {
        if (member == null) {
            return null;
        }
        if (member.getFullName() != null && !member.getFullName().isBlank()) {
            return member.getFullName().trim();
        }
        String email = member.getEmail();
        if (email == null) {
            return null;
        }
        int at = email.indexOf('@');
        return at < 0 ? email : email.substring(0, at);
    }

    private ScoreDetailResponse.ForkSource forkSource(Score score) {
        Score source = score.getForkedFrom();
        if (source == null || !Visibility.PUBLIC.name().equals(source.getVisibility())) {
            return null;
        }
        Member owner = source.getMember();
        String ownerName = owner == null
                ? null
                : (owner.getFullName() == null || owner.getFullName().isBlank() ? null : owner.getFullName());
        return ScoreDetailResponse.ForkSource.builder()
                .id(source.getId())
                .title(source.getTitle())
                .ownerName(ownerName)
                .license(licenseOf(source))
                .build();
    }

    @Override
    @Transactional
    public ScoreDetailResponse forkScore(String scoreId) {
        Member me = memberRepository
                .findByEmail(SecurityUtils.getCurrentEmail())
                .orElseThrow(() -> new AppException(AccountErrorCode.USER_NOT_EXISTED));
        Score source = scoreRepository
                .findById(scoreId)
                .filter(s -> Visibility.PUBLIC.name().equals(s.getVisibility()))
                .orElseThrow(() -> new AppException(ScoreErrorCode.SCORE_NOT_EXISTED));
        if (!forkable(source)) {
            throw new AppException(ScoreErrorCode.SCORE_FORK_NOT_ALLOWED);
        }
        // Đếm trong bảng thật (kể cả bản đã vào thùng rác) để xóa bản phối không mở thêm hạn mức
        if (scoreRepository.countForksSince(me.getId(), LocalDateTime.now().minusHours(24)) >= MAX_FORKS_PER_DAY) {
            throw new AppException(ScoreErrorCode.SCORE_FORK_RATE_LIMITED);
        }
        Score copy = scoreCopyService.copy(source.getId(), me, new CopyOptions(null, ScoreSource.MANUAL, true, true));
        copy.setForkedFrom(source);
        copy.setLicense(licenseOf(source)); // bản phối thừa hưởng giấy phép; SA và NC không đổi được
        Score saved = scoreRepository.save(copy);
        // Báo chủ bản gốc (notify bỏ qua khi tự phối bản của mình); bản trong kho mẫu thuộc tài khoản hệ thống nên
        // không báo
        if (!Boolean.TRUE.equals(source.getIsOfficial())) {
            String who = me.getFullName() != null && !me.getFullName().isBlank() ? me.getFullName() : me.getEmail();
            notificationService.notify(
                    source.getMember(),
                    me,
                    NotificationType.SCORE_FORKED,
                    source.getId(),
                    who + " đã tạo bản phối từ bản nhạc \"" + source.getTitle() + "\"",
                    NotificationService.params("name", who, "title", source.getTitle()));
        }
        return toDetail(saved);
    }

    private ScoreDetailResponse toDetail(Score score) {
        AccessDecision decision = scorePermissionService.resolve(score);
        boolean canEdit = scorePermissionService.canEdit(score, decision);
        boolean isOwner = decision.level() == ScoreAccess.OWNER;
        Team activeTeam = score.getTeamId() == null
                ? null
                : teamRepository
                        .findById(score.getTeamId())
                        .filter(t -> !t.isDeleted())
                        .orElse(null);
        // Chỉ hiện các file hiện hành (is_current null coi như hiện hành, vì dữ liệu cũ chưa có cột này).
        // Người xem dưới quyền sửa không thấy file gốc (PDF/ảnh/MusicXML/MIDI gốc, kern, ảnh trang)
        List<ScoreFile> currentFiles =
                scoreFileRepository.findByScoreIdOrderByFileTypeAscPageNumberAsc(score.getId()).stream()
                        .filter(f -> f.getIsCurrent() == null || f.getIsCurrent())
                        .filter(f -> canEdit || !ScoreFileServiceImpl.SOURCE_FILE_TYPES.contains(f.getFileType()))
                        .toList();

        // Task mới nhất của mỗi loại: danh sách đã sắp xếp mới -> cũ nên lấy phần tử đầu tiên của từng loại.
        // Lịch sử tác vụ chỉ dành cho người có quyền sửa
        List<AiTaskResponse> latestTasks = List.of();
        if (canEdit) {
            Map<Object, AiTask> latestByType = new LinkedHashMap<>();
            for (AiTask task : aiTaskRepository.findByScoreIdOrderByCreatedAtDesc(score.getId())) {
                latestByType.putIfAbsent(task.getTaskType(), task);
            }
            latestTasks =
                    latestByType.values().stream().map(aiTaskMapper::toResponse).toList();
        }

        var rating = scoreReviewRepository.getRatingStats(score.getId());

        return ScoreDetailResponse.builder()
                .id(score.getId())
                .title(score.getTitle())
                .composer(score.getComposer())
                .difficulty(score.getDifficulty())
                .studyNotes(score.getStudyNotes())
                .processingStatus(score.getProcessingStatus())
                .rejectReason(score.getRejectReason())
                .sourceType(score.getSourceType())
                .visibility(score.getVisibility())
                .isOfficial(score.getIsOfficial())
                .arrangerName(score.getArrangerName())
                .myOriginalScoreId(myOriginalScoreId(score))
                .tags(score.getScoreTags().stream()
                        .map(ScoreTag::getTag)
                        .map(ScoreServiceImpl::toTagResponse)
                        .sorted(java.util.Comparator.comparing(TagResponse::getName, String.CASE_INSENSITIVE_ORDER))
                        .toList())
                .keySignature(score.getKeySignature())
                .timeSignature(score.getTimeSignature())
                .tempoBpm(score.getTempoBpm())
                .measureCount(score.getMeasureCount())
                .staffCount(score.getStaffCount())
                .pageCount(score.getPageCount())
                .currentVersion(score.getCurrentVersion())
                .viewCount(score.getViewCount())
                .averageRating(rating.getAverage() == null ? null : Math.round(rating.getAverage() * 10) / 10.0)
                .ratingCount(rating.getRatingCount() == null ? 0 : rating.getRatingCount())
                // N-05: email chủ bản nhạc chỉ cho chính chủ và quản trị viên; người khác thấy tên
                .ownerEmail(
                        score.getMember() == null || !(isOwner || SecurityUtils.isAdmin())
                                ? null
                                : score.getMember().getEmail())
                .ownerName(displayNameOf(score.getMember()))
                .canEdit(canEdit)
                .canDelete(scorePermissionService.canDelete(score, decision))
                .canReview(decision.can(ScoreAccess.VIEW))
                .canComment(decision.canComment())
                .canManageSharing(isOwner)
                .accessLevel(
                        decision.level() == ScoreAccess.NONE
                                ? null
                                : decision.level().name())
                .canDownload(canEdit || (decision.can(ScoreAccess.VIEW) && score.isAllowDownload()))
                .allowDownload(isOwner && score.isAllowDownload())
                .license(licenseOf(score))
                .allowArrange(isOwner && score.isAllowArrange())
                .canFork(forkable(score))
                .forkCount(scoreRepository.countByForkedFromId(score.getId()))
                .forkedFrom(forkSource(score))
                .coverUrl(score.getCoverUrl())
                // N-13: ảnh trang 1 như ở thư viện, để trang chi tiết không hiện hình giữ chỗ
                .thumbnailUrl(thumbnailUrlOf(score))
                // Team đã xóa mềm coi như không còn: bản nhạc hiện như bản cá nhân
                .teamId(activeTeam == null ? null : activeTeam.getId())
                .teamName(activeTeam == null ? null : activeTeam.getName())
                .createdAt(score.getCreatedAt())
                .updatedAt(score.getUpdatedAt())
                .files(scoreFileMapper.toResponses(currentFiles))
                .latestTasks(latestTasks)
                .build();
    }

    /**
     * Ảnh đại diện của mỗi bản nhạc = ảnh trang 1. Ưu tiên ảnh đã tiền xử lý (PNG), không có thì dùng ảnh gốc
     * (ORIGINAL_IMAGE). Bản nhạc tải lên bằng PDF chưa có ảnh trang nào thì không có ảnh đại diện (null).
     */
    private String thumbnailUrlOf(Score score) {
        ScoreFile thumbnail = loadThumbnails(List.of(score)).get(score.getId());
        return thumbnail == null ? null : "/api/files/" + thumbnail.getId() + "/download?inline=true";
    }

    private Map<String, ScoreFile> loadThumbnails(Collection<Score> scores) {
        Map<String, ScoreFile> result = new HashMap<>();
        if (scores.isEmpty()) {
            return result;
        }
        List<String> ids = scores.stream().map(Score::getId).toList();
        List<ScoreFile> files = scoreFileRepository.findByScoreIdInAndFileTypeInAndPageNumber(
                ids, List.of(FileType.PNG, FileType.ORIGINAL_IMAGE), 1);
        for (ScoreFile file : files) {
            ScoreFile existing = result.get(file.getScore().getId());
            if (existing == null || file.getFileType() == FileType.PNG) {
                result.put(file.getScore().getId(), file);
            }
        }
        return result;
    }

    private static String normalizeKeyword(String keyword) {
        if (!StringUtils.hasText(keyword)) {
            return "";
        }
        String trimmed = keyword.trim();
        trimmed = trimmed.length() > MAX_KEYWORD_LENGTH ? trimmed.substring(0, MAX_KEYWORD_LENGTH) : trimmed;
        // Escape ký tự đại diện của LIKE để "%" và "_" được tìm như ký tự thường (khớp với escape '\\' ở repository)
        return trimmed.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_");
    }

    /** Rỗng -> "" (không lọc); đúng tên enum -> trả tên đó; sai -> INVALID_FILTER. */
    private static <E extends Enum<E>> String parseEnumName(String value, Class<E> type) {
        if (!StringUtils.hasText(value)) {
            return "";
        }
        try {
            return Enum.valueOf(type, value.trim().toUpperCase(Locale.ROOT)).name();
        } catch (IllegalArgumentException e) {
            throw new AppException(ScoreErrorCode.INVALID_FILTER);
        }
    }

    private static Sort toSort(String sort) {
        String key = sort == null ? "newest" : sort.trim().toLowerCase(Locale.ROOT);
        return switch (key) {
            case "created" -> Sort.by(Sort.Order.desc("createdAt"), Sort.Order.desc("id"));
            case "oldest" -> Sort.by(Sort.Order.asc("createdAt"), Sort.Order.asc("id"));
            case "title" -> Sort.by(Sort.Order.asc("title").ignoreCase(), Sort.Order.asc("id"));
            // Nhiều lượt xem trước; bằng nhau thì bản cập nhật gần nhất trước
            case "views" -> Sort.by(Sort.Order.desc("viewCount"), Sort.Order.desc("updatedAt"), Sort.Order.desc("id"));
            // Mặc định (và mọi giá trị lạ): cập nhật gần nhất trước
            default -> Sort.by(Sort.Order.desc("updatedAt"), Sort.Order.desc("id"));
        };
    }

    private static String truncate(String value, int max) {
        return value == null || value.length() <= max ? value : value.substring(0, max);
    }

    private static String blankToNull(String value) {
        return StringUtils.hasText(value) ? value.trim() : null;
    }
}
