package com.ptit.music_be.repository.auth;

import java.util.List;
import java.util.Optional;

import jakarta.persistence.LockModeType;

import org.springframework.data.domain.Page;
import org.springframework.data.domain.Pageable;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.query.Param;
import org.springframework.stereotype.Repository;

import com.ptit.music_be.dto.enums.auth.MemberStatus;
import com.ptit.music_be.entity.Member;

@Repository
public interface MemberRepository extends JpaRepository<Member, String> {

    Optional<Member> findByEmail(String email);

    /**
     * Người đóng góp nhiều nhất trong khoảng từ {@code since} (tổng XP trong sổ điểm: công khai bản nhạc, đề xuất sửa được
     * nhận, trả lời diễn đàn...), chỉ tài khoản đang hoạt động, không phải tài khoản quản trị và có ít nhất một điểm trong
     * khoảng; cùng điểm thì theo tên. Dùng cho "Top người dùng" ở trang chủ.
     */
    @Query("""
			select m from Member m
			where m.status = com.ptit.music_be.dto.enums.auth.MemberStatus.ACTIVE
			and not exists (select 1 from MemberRole mr where mr.member = m and mr.role.name <> 'USER')
			and coalesce((select sum(p.xp) from PointsLedgerEntry p
				where p.memberId = m.id and p.createdAt >= :since), 0) > 0
			order by coalesce((select sum(p.xp) from PointsLedgerEntry p
				where p.memberId = m.id and p.createdAt >= :since), 0) desc, m.fullName
			""")
    List<Member> topContributorsSince(@Param("since") java.time.LocalDateTime since, Pageable pageable);

    /**
     * Tìm người dùng theo tên hiển thị (không tìm theo email để không lộ email), chỉ tài khoản đang hoạt động và
     * không phải tài khoản quản trị (có vai trò nào khác USER: ADMIN, SUPER_ADMIN hay vai trò nhân viên tự tạo).
     * {@code keyword} đã viết thường và bọc %...%, {@code prefix} là cùng từ khóa dạng bắt đầu bằng (...%). Xếp hạng: tên
     * bắt đầu bằng từ khóa trước, rồi người đóng góp nhiều (XP trong sổ điểm + 10 điểm mỗi bản nhạc công khai) lên trước.
     */
    @Query("""
			select m from Member m
			where m.status = com.ptit.music_be.dto.enums.auth.MemberStatus.ACTIVE
			and lower(m.fullName) like :keyword
			and not exists (select 1 from MemberRole mr where mr.member = m and mr.role.name <> 'USER')
			order by case when lower(m.fullName) like :prefix then 0 else 1 end,
			(coalesce((select sum(p.xp) from PointsLedgerEntry p where p.memberId = m.id), 0)
				+ 10 * (select count(s) from Score s where s.member = m and s.visibility = 'PUBLIC'
					and s.originalScoreId is null)) desc,
			m.fullName
			""")
    Page<Member> searchByName(@Param("keyword") String keyword, @Param("prefix") String prefix, Pageable pageable);

    /**
     * Khóa dòng thành viên (trong transaction) để các lần upload/chạy lại song song của cùng một người được xếp hàng,
     * tránh cùng vượt giới hạn số task đang chạy.
     */
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("select m from Member m where m.email = :email")
    Optional<Member> findByEmailForUpdate(@Param("email") String email);

    boolean existsByEmail(String email);

    Optional<Member> findByReferralCode(String referralCode);

    boolean existsByReferralCode(String referralCode);

    long countByReferredBy(String memberId);

    long countByReferredByAndReferralRewardedAtIsNotNull(String memberId);

    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("select m from Member m where m.id = :id")
    Optional<Member> findByIdForUpdate(@Param("id") String id);
    /** Tên các vai trò của thành viên (USER, ADMIN, SUPER_ADMIN). */
    @Query("select mr.role.name from MemberRole mr where mr.member.id = :id")
    java.util.List<String> roleNamesOf(@Param("id") String id);

    /** Ghi lần đăng nhập gần nhất mà không động đến các cột khác của tài khoản. */
    @org.springframework.transaction.annotation.Transactional
    // flushAutomatically: tài khoản Google mới tạo trong cùng transaction phải được ghi xuống DB trước câu update này,
    // nếu không update chạy trên 0 dòng và lần đăng nhập đầu tiên không được ghi nhận
    @org.springframework.data.jpa.repository.Modifying(flushAutomatically = true)
    @Query("update Member m set m.lastLoginAt = :at where m.id = :id")
    void updateLastLogin(@Param("id") String id, @Param("at") java.time.LocalDateTime at);

    /** Trạng thái xác thực tối thiểu để kiểm tra token ở mỗi request (nhẹ hơn tải cả Member). */
    interface AuthState {
        MemberStatus getStatus();

        java.time.LocalDateTime getPasswordChangedAt();
    }

    /** Trạng thái tài khoản và mốc đổi mật khẩu, dùng để chặn token của tài khoản bị khóa hoặc cấp trước khi đổi mật khẩu. */
    @Query("select m.status as status, m.passwordChangedAt as passwordChangedAt from Member m where m.email = :email")
    Optional<AuthState> findAuthStateByEmail(@Param("email") String email);

    /** Mọi thành viên đang hoạt động (status = ACTIVE), để gửi thông báo chung. */
    @Query("select m from Member m where m.status = :status")
    java.util.List<Member> findAllByStatus(@Param("status") MemberStatus status);

    /** Thành viên đang hoạt động không có vai trò ADMIN/SUPER_ADMIN. */
    @Query("""
			select m from Member m where m.status = :status
			and not exists (select 1 from MemberRole mr where mr.member = m and mr.role.name in ('ADMIN', 'SUPER_ADMIN'))
			""")
    java.util.List<Member> findNonAdminsByStatus(@Param("status") MemberStatus status);

    /** Mọi thành viên có vai trò ADMIN (để gửi thông báo duyệt). */
    @Query("select distinct mr.member from MemberRole mr where mr.role.name in ('ADMIN', 'SUPER_ADMIN')")
    java.util.List<Member> findAllAdmins();

    @Query("""
			SELECT m FROM Member m
			WHERE :keyword IS NULL
			OR LOWER(m.email) LIKE LOWER(CONCAT('%', :keyword, '%'))
			OR LOWER(m.fullName) LIKE LOWER(CONCAT('%', :keyword, '%'))
			""")
    Page<Member> search(@Param("keyword") String keyword, Pageable pageable);

    /**
     * Như {@link #search}, thêm lọc theo gói đang dùng và theo lệnh cấm. {@code planCode}: gói mua/được cấp còn hạn có mã
     * này; riêng PRO còn gồm ADMIN thường (Pro theo vai trò). {@code bannedOnly}: chỉ người đang bị cấm dùng gói trả phí.
     */
    @Query("""
			SELECT m FROM Member m
			WHERE (:keyword IS NULL
				OR LOWER(m.email) LIKE LOWER(CONCAT('%', :keyword, '%'))
				OR LOWER(m.fullName) LIKE LOWER(CONCAT('%', :keyword, '%')))
			AND (:planCode IS NULL
				OR EXISTS (SELECT 1 FROM Subscription s WHERE s.member = m AND s.status = 'ACTIVE'
					AND s.expiresAt > :now AND s.plan.code = :planCode)
				OR (:planCode = 'PRO'
					AND EXISTS (SELECT 1 FROM MemberRole a WHERE a.member = m AND a.role.name = 'ADMIN')
					AND NOT EXISTS (SELECT 1 FROM MemberRole x WHERE x.member = m AND x.role.name = 'SUPER_ADMIN')))
			AND (:bannedOnly = false
				OR EXISTS (SELECT 1 FROM PlanSanction b WHERE b.member = m AND b.type = 'BAN'
					AND b.liftedAt IS NULL AND b.startsAt <= :now AND b.endsAt > :now))
			""")
    Page<Member> searchWithPlan(
            @Param("keyword") String keyword,
            @Param("planCode") String planCode,
            @Param("bannedOnly") boolean bannedOnly,
            @Param("now") java.time.LocalDateTime now,
            Pageable pageable);
}
