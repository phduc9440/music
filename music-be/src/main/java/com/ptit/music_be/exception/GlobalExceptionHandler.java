package com.ptit.music_be.exception;

import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.stream.Collectors;

import jakarta.validation.ConstraintViolation;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.ResponseEntity;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.web.HttpMediaTypeNotSupportedException;
import org.springframework.web.HttpRequestMethodNotSupportedException;
import org.springframework.web.bind.MethodArgumentNotValidException;
import org.springframework.web.bind.MissingServletRequestParameterException;
import org.springframework.web.bind.annotation.ControllerAdvice;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.method.annotation.MethodArgumentTypeMismatchException;
import org.springframework.web.multipart.MaxUploadSizeExceededException;
import org.springframework.web.multipart.support.MissingServletRequestPartException;
import org.springframework.web.servlet.NoHandlerFoundException;
import org.springframework.web.servlet.resource.NoResourceFoundException;

import com.fasterxml.jackson.databind.JsonMappingException;
import com.fasterxml.jackson.databind.exc.MismatchedInputException;
import com.fasterxml.jackson.databind.exc.ValueInstantiationException;
import com.ptit.music_be.dto.response.common.ApiResponse;
import com.ptit.music_be.exception.code.AccountErrorCode;
import com.ptit.music_be.exception.code.ScoreErrorCode;

@ControllerAdvice
public class GlobalExceptionHandler {

    private static final Logger log = LoggerFactory.getLogger(GlobalExceptionHandler.class);

    private static final String MIN_ATTRIBUTE = "min";

    @ExceptionHandler(value = Exception.class)
    ResponseEntity<ApiResponse> handlingRuntimeException(Exception exception) {
        // Lỗi không lường trước (HTTP 500): ghi log ERROR để admin xem được ở trang giám sát (mục 4.8)
        log.error("Unhandled exception", exception);
        ApiResponse apiResponse = new ApiResponse();

        apiResponse.setCode(AccountErrorCode.UNCATEGORIZED_EXCEPTION.getCode());
        apiResponse.setMessage(AccountErrorCode.UNCATEGORIZED_EXCEPTION.getMessage());

        return ResponseEntity.status(AccountErrorCode.UNCATEGORIZED_EXCEPTION.getHttpStatusCode())
                .body(apiResponse);
    }

    /** Đường dẫn không có handler (gõ sai /api/...): 404, ghi WARN thay vì ERROR để trang Hệ thống không đếm là lỗi. */
    @ExceptionHandler(value = {NoResourceFoundException.class, NoHandlerFoundException.class})
    ResponseEntity<ApiResponse> handlingNotFound(Exception exception) {
        log.warn("Không có đường dẫn: {}", exception.getMessage());
        ApiResponse apiResponse = new ApiResponse();
        apiResponse.setCode(AccountErrorCode.API_NOT_FOUND.getCode());
        apiResponse.setMessage(AccountErrorCode.API_NOT_FOUND.getMessage());
        return ResponseEntity.status(AccountErrorCode.API_NOT_FOUND.getHttpStatusCode())
                .body(apiResponse);
    }

    @ExceptionHandler(value = AppException.class)
    ResponseEntity<ApiResponse> handlingAppException(AppException exception) {
        ErrorCode errorCode = exception.getErrorCode();
        ApiResponse apiResponse = new ApiResponse();

        apiResponse.setCode(errorCode.getCode());
        apiResponse.setMessage(errorCode.getMessage());
        // Một số lỗi kèm dữ liệu cho client (ví dụ SCORE_VERSION_CONFLICT trả version mới nhất)
        apiResponse.setResult(exception.getPayload());

        return ResponseEntity.status(errorCode.getHttpStatusCode()).body(apiResponse);
    }

    @ExceptionHandler(value = MaxUploadSizeExceededException.class)
    ResponseEntity<ApiResponse> handlingMaxUploadSize(MaxUploadSizeExceededException exception) {
        ErrorCode errorCode = ScoreErrorCode.FILE_TOO_LARGE;

        return ResponseEntity.status(errorCode.getHttpStatusCode())
                .body(ApiResponse.builder()
                        .code(errorCode.getCode())
                        .message(errorCode.getMessage())
                        .build());
    }

    /**
     * Body JSON có trường sai kiểu hoặc giá trị enum không hợp lệ (ví dụ status = "ABC"): nêu tên trường và các giá trị
     * nhận được (A-05). JSON hỏng hẳn thì không có trường nào để nêu, trả lỗi chung 1009.
     */
    @ExceptionHandler(value = HttpMessageNotReadableException.class)
    ResponseEntity<ApiResponse> handlingUnreadableBody(HttpMessageNotReadableException exception) {
        if (!(exception.getCause() instanceof JsonMappingException mapping)) {
            return invalidField("", null);
        }
        String field = mapping.getPath().stream()
                .map(JsonMappingException.Reference::getFieldName)
                .filter(Objects::nonNull)
                .collect(Collectors.joining("."));
        Class<?> type = null;
        if (mapping instanceof MismatchedInputException mismatch) {
            type = mismatch.getTargetType();
        } else if (mapping instanceof ValueInstantiationException creator && creator.getType() != null) {
            type = creator.getType().getRawClass();
        }
        return invalidField(field, type);
    }

    /** Tham số trên URL sai kiểu, ví dụ ?page=abc. */
    @ExceptionHandler(value = MethodArgumentTypeMismatchException.class)
    ResponseEntity<ApiResponse> handlingBadParameter(MethodArgumentTypeMismatchException exception) {
        return invalidField(exception.getName(), exception.getRequiredType());
    }

    private ResponseEntity<ApiResponse> invalidField(String field, Class<?> type) {
        if (field.isEmpty()) {
            ErrorCode errorCode = AccountErrorCode.INVALID_REQUEST;
            return ResponseEntity.status(errorCode.getHttpStatusCode())
                    .body(ApiResponse.builder()
                            .code(errorCode.getCode())
                            .message(errorCode.getMessage())
                            .build());
        }
        ErrorCode errorCode = AccountErrorCode.FIELD_VALUE_INVALID;
        List<String> allowed = type != null && type.isEnum()
                ? Arrays.stream(type.getEnumConstants())
                        .map(value -> ((Enum<?>) value).name())
                        .toList()
                : List.of();
        String message = errorCode.getMessage().replace("{field}", field);
        return ResponseEntity.status(errorCode.getHttpStatusCode())
                .body(ApiResponse.builder()
                        .code(errorCode.getCode())
                        .message(allowed.isEmpty() ? message : message + ". Chỉ nhận: " + String.join(", ", allowed))
                        .result(Map.of("field", field, "allowed", allowed))
                        .build());
    }

    @ExceptionHandler(value = AccessDeniedException.class)
    ResponseEntity<ApiResponse> handlingAccessDeniedException(AccessDeniedException exception) {
        ErrorCode errorCode = AccountErrorCode.UNAUTHORIZED;

        return ResponseEntity.status(errorCode.getHttpStatusCode())
                .body(ApiResponse.builder()
                        .code(errorCode.getCode())
                        .message(errorCode.getMessage())
                        .build());
    }

    @ExceptionHandler(value = MethodArgumentNotValidException.class)
    ResponseEntity<ApiResponse> handlingValidation(MethodArgumentNotValidException exception) {
        String enumKey = exception.getFieldError().getDefaultMessage();
        ErrorCode errorCode = AccountErrorCode.INVALID_REQUEST;
        Map<String, Object> attributes = null;

        try {
            errorCode = ErrorCode.valueOf(enumKey);

            var constraintViolation =
                    exception.getBindingResult().getAllErrors().getFirst().unwrap(ConstraintViolation.class);

            attributes = constraintViolation.getConstraintDescriptor().getAttributes();

        } catch (IllegalArgumentException e) {
            // Thông điệp của ràng buộc không phải tên một ErrorCode: giữ INVALID_REQUEST chung
            log.debug("Validation message {} is not an ErrorCode", enumKey);
        }

        ApiResponse apiResponse = new ApiResponse();

        apiResponse.setCode(errorCode.getCode());
        apiResponse.setMessage(
                Objects.nonNull(attributes)
                        ? mapAttribute(errorCode.getMessage(), attributes)
                        : errorCode.getMessage());

        return ResponseEntity.status(errorCode.getHttpStatusCode()).body(apiResponse);
    }

    /** Thiếu tham số query bắt buộc: 400 kèm tên trường như lỗi sai kiểu, không thành 500. */
    @ExceptionHandler(value = MissingServletRequestParameterException.class)
    ResponseEntity<ApiResponse> handlingMissingParameter(MissingServletRequestParameterException exception) {
        return invalidField(exception.getParameterName(), null);
    }

    /** Upload thiếu phần bắt buộc (ví dụ không gửi part "file"): 400 kèm tên phần. */
    @ExceptionHandler(value = MissingServletRequestPartException.class)
    ResponseEntity<ApiResponse> handlingMissingPart(MissingServletRequestPartException exception) {
        return invalidField(exception.getRequestPartName(), null);
    }

    @ExceptionHandler(value = HttpRequestMethodNotSupportedException.class)
    ResponseEntity<ApiResponse> handlingMethodNotSupported(HttpRequestMethodNotSupportedException exception) {
        log.warn("Sai phương thức: {}", exception.getMessage());
        return withCode(AccountErrorCode.METHOD_NOT_ALLOWED);
    }

    @ExceptionHandler(value = HttpMediaTypeNotSupportedException.class)
    ResponseEntity<ApiResponse> handlingMediaTypeNotSupported(HttpMediaTypeNotSupportedException exception) {
        log.warn("Content-Type không được hỗ trợ: {}", exception.getMessage());
        return withCode(AccountErrorCode.UNSUPPORTED_MEDIA_TYPE);
    }

    /** Vi phạm ràng buộc DB mà service chưa chặn trước (thường do hai request cùng lúc): 409, vẫn ghi log để sửa gốc. */
    @ExceptionHandler(value = DataIntegrityViolationException.class)
    ResponseEntity<ApiResponse> handlingDataIntegrity(DataIntegrityViolationException exception) {
        log.warn(
                "Vi phạm ràng buộc dữ liệu: {}",
                exception.getMostSpecificCause().getMessage());
        return withCode(AccountErrorCode.DATA_CONFLICT);
    }

    private ResponseEntity<ApiResponse> withCode(ErrorCode errorCode) {
        return ResponseEntity.status(errorCode.getHttpStatusCode())
                .body(ApiResponse.builder()
                        .code(errorCode.getCode())
                        .message(errorCode.getMessage())
                        .build());
    }

    /** Điền {min} từ ràng buộc (ví dụ @Size); ràng buộc không có min (như @NotBlank) thì giữ nguyên, không in "null". */
    private String mapAttribute(String message, Map<String, Object> attributes) {
        Object minValue = attributes.get(MIN_ATTRIBUTE);
        if (minValue == null) {
            return message;
        }
        return message.replace("{" + MIN_ATTRIBUTE + "}", String.valueOf(minValue));
    }
}
