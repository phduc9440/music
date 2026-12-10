package com.ptit.music_be.service.auth.impl;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.text.ParseException;
import java.time.Instant;
import java.time.LocalDateTime;
import java.time.temporal.ChronoUnit;
import java.util.*;
import java.util.stream.Collectors;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import com.google.api.client.googleapis.auth.oauth2.GoogleIdToken;
import com.google.api.client.googleapis.auth.oauth2.GoogleIdTokenVerifier;
import com.google.api.client.http.javanet.NetHttpTransport;
import com.google.api.client.json.gson.GsonFactory;
import com.nimbusds.jose.*;
import com.nimbusds.jose.crypto.MACSigner;
import com.nimbusds.jose.crypto.MACVerifier;
import com.nimbusds.jwt.JWTClaimsSet;
import com.nimbusds.jwt.SignedJWT;
import com.ptit.music_be.configuration.MemberStatusGuard;
import com.ptit.music_be.configuration.OtpRequestLimiter;
import com.ptit.music_be.dto.enums.auth.AppLocale;
import com.ptit.music_be.dto.enums.auth.AuthProvider;
import com.ptit.music_be.dto.enums.auth.MemberStatus;
import com.ptit.music_be.dto.request.auth.ChangePasswordRequest;
import com.ptit.music_be.dto.request.auth.ForgotPasswordRequest;
import com.ptit.music_be.dto.request.auth.GoogleLoginRequest;
import com.ptit.music_be.dto.request.auth.LoginRequest;
import com.ptit.music_be.dto.request.auth.RefreshRequest;
import com.ptit.music_be.dto.request.auth.RegisterRequest;
import com.ptit.music_be.dto.request.auth.ResetPasswordRequest;
import com.ptit.music_be.dto.request.auth.SendEmailRequest;
import com.ptit.music_be.dto.request.auth.VerifyResetOtpRequest;
import com.ptit.music_be.dto.response.auth.AuthResponse;
import com.ptit.music_be.dto.response.auth.MemberResponse;
import com.ptit.music_be.dto.response.auth.VerifyResetOtpResponse;
import com.ptit.music_be.entity.Member;
import com.ptit.music_be.entity.MemberRole;
import com.ptit.music_be.entity.Otp;
import com.ptit.music_be.entity.Role;
import com.ptit.music_be.exception.AppException;
import com.ptit.music_be.exception.code.AccountErrorCode;
import com.ptit.music_be.mapper.MemberMapper;
import com.ptit.music_be.repository.auth.MemberRepository;
import com.ptit.music_be.repository.auth.MemberRoleRepository;
import com.ptit.music_be.repository.auth.OtpRepository;
import com.ptit.music_be.repository.auth.RoleRepository;
import com.ptit.music_be.service.auth.AuthService;
import com.ptit.music_be.service.auth.EmailService;
import com.ptit.music_be.utils.DefaultAvatars;
import com.ptit.music_be.utils.RequestLocale;

import lombok.AccessLevel;
import lombok.RequiredArgsConstructor;
import lombok.experimental.FieldDefaults;
import lombok.experimental.NonFinal;
import lombok.extern.slf4j.Slf4j;

@Service
@RequiredArgsConstructor
@FieldDefaults(level = AccessLevel.PRIVATE, makeFinal = true)
@Slf4j
public class AuthServiceImpl implements AuthService {

    MemberRepository memberRepository;
    RoleRepository roleRepository;
    MemberRoleRepository memberRoleRepository;
    MemberMapper memberMapper;
    PasswordEncoder passwordEncoder;
    EmailService emailService;
    OtpRepository otpRepository;
    MemberStatusGuard memberStatusGuard;
    OtpRequestLimiter otpRequestLimiter;

    static final SecureRandom RANDOM = new SecureRandom();
    static final int MAX_OTP_ATTEMPTS = 5;
    /** Hạn của mã phiên đặt mật khẩu mới, tính từ lúc xác minh đúng OTP. */
    static final int RESET_SESSION_MINUTES = 10;

    static final String TOKEN_TYPE_CLAIM = "typ";
    static final String TYPE_ACCESS = "access";
    static final String TYPE_REFRESH = "refresh";

    @NonFinal
    @Value("${jwt.signerKey}")
    String signerKey;

    @NonFinal
    @Value("${jwt.valid-duration}")
    long validDuration;

    @NonFinal
    @Value("${jwt.refreshable-duration}")
    long refreshableDuration;

    @NonFinal
    @Value("${google.client-id}")
    String googleClientId;

    @NonFinal
    @Value("${google.ios-client-id}")
    String googleIosClientId;

    @NonFinal
    @Value("${google.android-client-id}")
    String googleAndroidClientId;

    /** Id người mời theo mã giới thiệu (không phân biệt hoa thường); mã trống hoặc không tồn tại thì null. */
    private String inviterId(String code) {
        if (code == null || code.isBlank()) {
            return null;
        }
        return memberRepository
                .findByReferralCode(code.trim().toUpperCase())
                .map(Member::getId)
                .orElse(null);
    }

    @Override
    @Transactional
    public MemberResponse register(RegisterRequest request) {
        String email = (request.getEmail() != null && !request.getEmail().isBlank()
                ? request.getEmail()
                : request.getUsername());
        if (email == null || email.isBlank() || !email.matches("^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$")) {
            throw new AppException(AccountErrorCode.INVALID_CREDENTIALS);
        }
        email = email.trim().toLowerCase();

        if (memberRepository.existsByEmail(email)) {
            throw new AppException(AccountErrorCode.USER_EXISTED);
        }

        Role roleUser = roleRepository
                .findByName("USER")
                .orElseGet(() -> roleRepository.save(Role.builder().name("USER").build()));

        // Ngôn ngữ giao diện lúc đăng ký (header Accept-Language) thành lựa chọn ban đầu, dùng cho email
        AppLocale locale = RequestLocale.resolve();
        Member user = Member.builder()
                .email(email)
                .fullName(blankToNull(request.getFullName()))
                .phone(blankToNull(request.getPhone()))
                .address(blankToNull(request.getAddress()))
                .passwordHash(passwordEncoder.encode(request.getPassword()))
                .status(MemberStatus.ACTIVE)
                .emailVerified(false)
                .authProvider(AuthProvider.LOCAL)
                .referredBy(inviterId(request.getReferralCode()))
                .locale(locale)
                .build();

        Member savedUser = memberRepository.save(user);

        MemberRole memberRole =
                MemberRole.builder().member(savedUser).role(roleUser).build();

        memberRoleRepository.save(memberRole);
        savedUser.getMemberRoles().add(memberRole);

        // Send welcome email asynchronously
        if (email != null && !email.isBlank()) {
            emailService.sendWelcomeEmail(SendEmailRequest.builder()
                    .to(email)
                    .fullName(request.getFullName() != null ? request.getFullName() : email)
                    .locale(locale)
                    .build());
        }

        return memberMapper.toMemberResponse(savedUser);
    }

    @Override
    public AuthResponse login(LoginRequest request) {
        Member user = memberRepository
                .findByEmail(request.getUsername().trim().toLowerCase())
                .orElseThrow(() -> new AppException(AccountErrorCode.INVALID_CREDENTIALS));

        if (user.getPasswordHash() == null || !passwordEncoder.matches(request.getPassword(), user.getPasswordHash())) {
            throw new AppException(AccountErrorCode.INVALID_CREDENTIALS);
        }

        assertActive(user);
        memberRepository.updateLastLogin(user.getId(), LocalDateTime.now());

        return issueTokens(user);
    }

    private static String blankToNull(String value) {
        return value == null || value.isBlank() ? null : value.trim();
    }

    private void assertActive(Member user) {
        if (user.getStatus() != null && user.getStatus() != MemberStatus.ACTIVE) {
            throw new AppException(AccountErrorCode.ACCOUNT_LOCKED);
        }
    }

    private AuthResponse issueTokens(Member user) {
        return AuthResponse.builder()
                .token(generateToken(user, validDuration, TYPE_ACCESS))
                .refreshToken(generateToken(user, refreshableDuration, TYPE_REFRESH))
                .authenticated(true)
                .build();
    }

    @Override
    @Transactional
    public AuthResponse googleLogin(GoogleLoginRequest request) {
        try {
            GoogleIdTokenVerifier verifier = new GoogleIdTokenVerifier.Builder(
                            new NetHttpTransport(), new GsonFactory())
                    .setAudience(Arrays.asList(googleClientId, googleIosClientId, googleAndroidClientId))
                    .build();

            GoogleIdToken idTokenObj = parseGoogleToken(request.getIdToken());
            if (!verifier.verify(idTokenObj)) {
                throw new AppException(AccountErrorCode.UNAUTHENTICATED);
            }

            GoogleIdToken.Payload payload = idTokenObj.getPayload();
            if (!Boolean.TRUE.equals(payload.getEmailVerified())) {
                throw new AppException(AccountErrorCode.UNAUTHENTICATED);
            }
            String email = payload.getEmail();
            String name = (String) payload.get("name");

            Member user = memberRepository.findByEmail(email).orElse(null);

            if (user == null) {
                Role roleUser = roleRepository
                        .findByName("USER")
                        .orElseGet(() ->
                                roleRepository.save(Role.builder().name("USER").build()));

                AppLocale locale = RequestLocale.resolve();
                user = Member.builder()
                        .email(email)
                        .fullName(blankToNull(name))
                        .status(MemberStatus.ACTIVE)
                        .emailVerified(true)
                        .authProvider(AuthProvider.GOOGLE)
                        .referredBy(inviterId(request.getReferralCode()))
                        .locale(locale)
                        .build();

                user = memberRepository.save(user);

                MemberRole memberRole =
                        MemberRole.builder().member(user).role(roleUser).build();

                memberRoleRepository.save(memberRole);
                user.getMemberRoles().add(memberRole);

                if (email != null && !email.isBlank()) {
                    emailService.sendWelcomeEmail(SendEmailRequest.builder()
                            .to(email)
                            .fullName(name != null ? name : email)
                            .locale(locale)
                            .build());
                }
            }

            assertActive(user);
            useGooglePicture(user, (String) payload.get("picture"));
            memberRepository.updateLastLogin(user.getId(), LocalDateTime.now());

            return issueTokens(user);

        } catch (GeneralSecurityException | IOException e) {
            log.error("Google token verification failed", e);
            throw new AppException(AccountErrorCode.UNAUTHENTICATED);
        }
    }

    /** Lấy ảnh Google khi tài khoản chưa có ảnh riêng; không đè ảnh người dùng đã tự tải lên. */
    private void useGooglePicture(Member user, String picture) {
        boolean noOwnPicture = user.getAvatarUrl() == null || DefaultAvatars.isDefault(user.getAvatarUrl());
        if (noOwnPicture && picture != null && picture.startsWith("https://") && picture.length() <= 512) {
            user.setAvatarUrl(picture);
            memberRepository.save(user);
        }
    }

    /** Chuỗi không phải JWT, hoặc thiếu hạn dùng (thư viện Google sẽ ném NullPointerException), là token sai: 401. */
    private static GoogleIdToken parseGoogleToken(String idToken) {
        try {
            GoogleIdToken parsed = GoogleIdToken.parse(new GsonFactory(), idToken);
            if (parsed.getPayload().getExpirationTimeSeconds() != null
                    && parsed.getPayload().getIssuedAtTimeSeconds() != null) {
                return parsed;
            }
        } catch (IllegalArgumentException | IOException e) {
            log.warn("Token Google sai định dạng: {}", e.getMessage());
        }
        throw new AppException(AccountErrorCode.UNAUTHENTICATED);
    }

    private String generateToken(Member user, long durationHours, String type) {
        JWSHeader header = new JWSHeader(JWSAlgorithm.HS512);

        JWTClaimsSet claimsSet = new JWTClaimsSet.Builder()
                .subject(user.getEmail())
                .issuer("music-app")
                .issueTime(new Date())
                .expirationTime(new Date(
                        Instant.now().plus(durationHours, ChronoUnit.HOURS).toEpochMilli()))
                .jwtID(UUID.randomUUID().toString())
                .claim("scope", buildScope(user))
                .claim(TOKEN_TYPE_CLAIM, type)
                .build();

        SignedJWT signedJWT = new SignedJWT(header, claimsSet);

        try {
            JWSSigner signer = new MACSigner(signerKey.getBytes());
            signedJWT.sign(signer);
        } catch (JOSEException e) {
            log.error("Cannot create token", e);
            throw new RuntimeException(e);
        }

        return signedJWT.serialize();
    }

    @Override
    public AuthResponse refreshToken(RefreshRequest request) {
        try {
            SignedJWT signedJWT = verifyToken(request.getRefreshToken());
            if (!TYPE_REFRESH.equals(signedJWT.getJWTClaimsSet().getStringClaim(TOKEN_TYPE_CLAIM))) {
                throw new AppException(AccountErrorCode.UNAUTHENTICATED);
            }
            String email = signedJWT.getJWTClaimsSet().getSubject();

            Member user = memberRepository
                    .findByEmail(email)
                    .orElseThrow(() -> new AppException(AccountErrorCode.UNAUTHENTICATED));

            assertActive(user);
            // Refresh token cấp trước lần đổi/đặt lại mật khẩu gần nhất không dùng được nữa (đăng xuất các thiết bị cũ)
            Date issuedAt = signedJWT.getJWTClaimsSet().getIssueTime();
            if (user.getPasswordChangedAt() != null
                    && (issuedAt == null
                            || issuedAt.toInstant().getEpochSecond() < epochSecond(user.getPasswordChangedAt()))) {
                throw new AppException(AccountErrorCode.UNAUTHENTICATED);
            }

            return issueTokens(user);
        } catch (ParseException | JOSEException | AppException e) {
            log.error("Token refresh failed", e);
            throw new AppException(AccountErrorCode.UNAUTHENTICATED);
        }
    }

    private SignedJWT verifyToken(String token) throws ParseException, JOSEException {
        JWSVerifier verifier = new MACVerifier(signerKey.getBytes());
        SignedJWT signedJWT = SignedJWT.parse(token);

        boolean verified = signedJWT.verify(verifier);
        Date expiryTime = signedJWT.getJWTClaimsSet().getExpirationTime();

        if (!(verified && expiryTime.after(new Date()))) {
            throw new AppException(AccountErrorCode.UNAUTHENTICATED);
        }

        return signedJWT;
    }

    private String buildScope(Member user) {
        if (user.getMemberRoles() == null || user.getMemberRoles().isEmpty()) {
            return "";
        }

        // SUPER_ADMIN kéo theo ADMIN để mọi chỗ kiểm tra hasRole('ADMIN') (kể cả /api/admin/**) vẫn qua
        return user.getMemberRoles().stream()
                .filter(ur -> ur.getRole() != null)
                .flatMap(ur -> "SUPER_ADMIN".equals(ur.getRole().getName())
                        ? java.util.stream.Stream.of("ROLE_SUPER_ADMIN", "ROLE_ADMIN")
                        : java.util.stream.Stream.of("ROLE_" + ur.getRole().getName()))
                .distinct()
                .collect(Collectors.joining(" "));
    }

    @Override
    @Transactional
    public AuthResponse changePassword(ChangePasswordRequest request) {
        String email = SecurityContextHolder.getContext().getAuthentication().getName();

        Member user = memberRepository
                .findByEmail(email)
                .orElseThrow(() -> new AppException(AccountErrorCode.UNAUTHENTICATED));

        if (AuthProvider.GOOGLE.equals(user.getAuthProvider())) {
            throw new AppException(AccountErrorCode.UNAUTHORIZED);
        }

        if (user.getPasswordHash() == null
                || !passwordEncoder.matches(request.getOldPassword(), user.getPasswordHash())) {
            throw new AppException(AccountErrorCode.INVALID_CREDENTIALS);
        }

        if (request.getOldPassword().equals(request.getNewPassword())) {
            throw new AppException(AccountErrorCode.PASSWORD_SAME_AS_OLD);
        }

        applyNewPassword(user, request.getNewPassword());
        emailService.sendPasswordChangedEmail(user.getEmail(), user.getFullName(), false);
        // Các thiết bị khác bị đăng xuất; thiết bị đang dùng nhận token mới (cấp sau mốc đổi) để không bị đăng xuất
        // theo
        return issueTokens(user);
    }

    /**
     * Đặt mật khẩu mới và ghi mốc đổi mật khẩu (làm tròn xuống giây, cùng đơn vị với iat của JWT) để mọi token cấp
     * trước đó bị từ chối; xóa cache của MemberStatusGuard để có hiệu lực ngay.
     */
    private void applyNewPassword(Member user, String rawPassword) {
        user.setPasswordHash(passwordEncoder.encode(rawPassword));
        user.setPasswordChangedAt(LocalDateTime.now().truncatedTo(java.time.temporal.ChronoUnit.SECONDS));
        memberRepository.save(user);
        memberStatusGuard.evict(user.getEmail());
    }

    private static long epochSecond(LocalDateTime time) {
        return time.atZone(java.time.ZoneId.systemDefault()).toEpochSecond();
    }

    @Override
    public void forgotPassword(ForgotPasswordRequest request) {
        String email = request.getEmail().trim().toLowerCase();
        // Giới hạn theo email (cách nhau 60 giây, tối đa 5 lần/giờ), áp cả cho email không tồn tại để không lộ email
        // nào đã đăng ký; vừa chặn spam hộp thư vừa chặn xin mã mới liên tục để đoán mò
        otpRequestLimiter.acquire(email);

        // Phản hồi như nhau dù email có tồn tại hay không
        Member user = memberRepository.findByEmail(email).orElse(null);
        if (user == null || AuthProvider.GOOGLE.equals(user.getAuthProvider())) {
            return;
        }

        String otpCode = String.format("%06d", RANDOM.nextInt(1_000_000));

        otpRepository.deleteByMember(user); // Xóa các OTP cũ nếu có

        // Chỉ lưu bản băm (BCrypt): lộ bảng otps cũng không dùng được mã để đổi mật khẩu người khác
        Otp otp = Otp.builder()
                .otpCode(passwordEncoder.encode(otpCode))
                .expiryTime(LocalDateTime.now().plusMinutes(5))
                .member(user)
                .build();
        otpRepository.save(otp);

        emailService.sendForgotPasswordEmail(user.getEmail(), otpCode);
    }

    @Override
    @Transactional(noRollbackFor = AppException.class)
    public VerifyResetOtpResponse verifyResetOtp(VerifyResetOtpRequest request) {
        // Mọi trường hợp sai (email không tồn tại, không có mã, hết hạn, sai mã, mã đã dùng) đều báo cùng một lỗi
        Member user = memberRepository
                .findByEmail(request.getEmail().trim().toLowerCase())
                .orElseThrow(() -> new AppException(AccountErrorCode.OTP_INVALID));

        Otp otp = otpRepository
                .findByMember(user)
                .filter(o -> o.getResetTokenHash() == null) // OTP đã đổi thành mã phiên thì không xác minh lại được
                .orElseThrow(() -> new AppException(AccountErrorCode.OTP_INVALID));

        int attempts = otp.getAttempts() == null ? 0 : otp.getAttempts();
        if (otp.getExpiryTime().isBefore(LocalDateTime.now()) || attempts >= MAX_OTP_ATTEMPTS) {
            otpRepository.delete(otp);
            throw new AppException(AccountErrorCode.OTP_INVALID);
        }

        if (!passwordEncoder.matches(request.getOtp().trim(), otp.getOtpCode())) {
            otp.setAttempts(attempts + 1);
            otpRepository.save(otp);
            throw new AppException(AccountErrorCode.OTP_INVALID);
        }

        // OTP đúng: đổi thành mã phiên ngẫu nhiên dùng một lần, chỉ lưu bản băm; OTP cũ không dùng lại được nữa
        byte[] raw = new byte[32];
        RANDOM.nextBytes(raw);
        String token = Base64.getUrlEncoder().withoutPadding().encodeToString(raw);
        otp.setResetTokenHash(sha256(token));
        otp.setExpiryTime(LocalDateTime.now().plusMinutes(RESET_SESSION_MINUTES));
        otpRepository.save(otp);
        return VerifyResetOtpResponse.builder()
                .resetToken(token)
                .expiresInSeconds(RESET_SESSION_MINUTES * 60L)
                .build();
    }

    @Override
    @Transactional(noRollbackFor = AppException.class)
    public void resetPassword(ResetPasswordRequest request) {
        // Chỉ nhận mã phiên của bước xác minh OTP; mọi trường hợp sai báo cùng một lỗi để giao diện quay lại bước nhập
        // OTP
        Member user = memberRepository
                .findByEmail(request.getEmail().trim().toLowerCase())
                .orElseThrow(() -> new AppException(AccountErrorCode.RESET_SESSION_INVALID));

        Otp session = otpRepository
                .findByMember(user)
                .filter(o -> o.getResetTokenHash() != null)
                .orElseThrow(() -> new AppException(AccountErrorCode.RESET_SESSION_INVALID));

        if (session.getExpiryTime().isBefore(LocalDateTime.now())) {
            otpRepository.delete(session);
            throw new AppException(AccountErrorCode.RESET_SESSION_INVALID);
        }
        // So sánh thời gian hằng để không lộ thông tin qua thời gian phản hồi
        if (!MessageDigest.isEqual(
                sha256(request.getResetToken().trim()).getBytes(StandardCharsets.US_ASCII),
                session.getResetTokenHash().getBytes(StandardCharsets.US_ASCII))) {
            throw new AppException(AccountErrorCode.RESET_SESSION_INVALID);
        }

        applyNewPassword(user, request.getNewPassword());
        otpRepository.delete(session);
        emailService.sendPasswordChangedEmail(user.getEmail(), user.getFullName(), true);
    }

    private static String sha256(String value) {
        try {
            return HexFormat.of()
                    .formatHex(MessageDigest.getInstance("SHA-256").digest(value.getBytes(StandardCharsets.UTF_8)));
        } catch (java.security.NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }
}
