package com.ptit.music_be.configuration;

import java.io.IOException;

import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;

import org.jspecify.annotations.NonNull;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.http.MediaType;
import org.springframework.security.core.AuthenticationException;
import org.springframework.security.web.AuthenticationEntryPoint;
import org.springframework.web.servlet.mvc.method.annotation.RequestMappingHandlerMapping;
import org.springframework.web.util.ServletRequestPathUtils;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.json.JsonMapper;
import com.ptit.music_be.dto.response.common.ApiResponse;
import com.ptit.music_be.exception.ErrorCode;
import com.ptit.music_be.exception.code.AccountErrorCode;

import lombok.RequiredArgsConstructor;

/** Chưa đăng nhập: 401; riêng đường dẫn /api không có thật thì 404 như khi đã đăng nhập (N-07). */
@RequiredArgsConstructor
public class JwtAuthenticationEntryPoint implements AuthenticationEntryPoint {

    private final ObjectProvider<RequestMappingHandlerMapping> handlerMapping;

    @Override
    public void commence(
            @NonNull HttpServletRequest request,
            HttpServletResponse response,
            @NonNull AuthenticationException authException)
            throws IOException {
        ErrorCode errorCode = isUnknownApi(request) ? AccountErrorCode.API_NOT_FOUND : AccountErrorCode.UNAUTHENTICATED;

        response.setStatus(errorCode.getHttpStatusCode().value());
        response.setContentType(MediaType.APPLICATION_JSON_VALUE);

        ApiResponse<?> apiResponse = ApiResponse.builder()
                .code(errorCode.getCode())
                .message(errorCode.getMessage())
                .build();

        ObjectMapper objectMapper = JsonMapper.builder().build();

        response.getWriter().write(objectMapper.writeValueAsString(apiResponse));
        response.flushBuffer();
    }

    /** Không API nào nhận đường dẫn này. Có API nhưng sai method hay kiểu dữ liệu thì Spring ném lỗi: vẫn là 401. */
    private boolean isUnknownApi(HttpServletRequest request) {
        if (!request.getRequestURI().startsWith(request.getContextPath() + "/api/")) {
            return false;
        }
        try {
            ServletRequestPathUtils.parseAndCache(request);
            return handlerMapping.getObject().getHandler(request) == null;
        } catch (Exception e) {
            return false;
        } finally {
            ServletRequestPathUtils.clearParsedRequestPath(request);
        }
    }
}
