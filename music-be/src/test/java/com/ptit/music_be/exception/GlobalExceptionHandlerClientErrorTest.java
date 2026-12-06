package com.ptit.music_be.exception;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.sql.SQLIntegrityConstraintViolationException;
import java.util.List;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.web.HttpMediaTypeNotSupportedException;
import org.springframework.web.HttpRequestMethodNotSupportedException;
import org.springframework.web.bind.MissingServletRequestParameterException;
import org.springframework.web.multipart.support.MissingServletRequestPartException;

import com.ptit.music_be.exception.code.AccountErrorCode;

/** Lỗi do client (sai phương thức, thiếu tham số/part, sai Content-Type, trùng dữ liệu) trả 4xx, không thành 500. */
@SpringBootTest
@AutoConfigureMockMvc
class GlobalExceptionHandlerClientErrorTest {

    final GlobalExceptionHandler handler = new GlobalExceptionHandler();

    @Autowired
    MockMvc mvc;

    @Test
    void wrongMethodIs405() {
        var response = handler.handlingMethodNotSupported(new HttpRequestMethodNotSupportedException("GET"));
        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.METHOD_NOT_ALLOWED);
        assertThat(response.getBody().getCode()).isEqualTo(AccountErrorCode.METHOD_NOT_ALLOWED.getCode());
    }

    @Test
    void missingParameterAndPartAre400WithTheFieldName() {
        var parameter = handler.handlingMissingParameter(new MissingServletRequestParameterException("page", "int"));
        assertThat(parameter.getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST);
        assertThat(parameter.getBody().getMessage()).contains("page");

        var part = handler.handlingMissingPart(new MissingServletRequestPartException("file"));
        assertThat(part.getStatusCode()).isEqualTo(HttpStatus.BAD_REQUEST);
        assertThat(part.getBody().getMessage()).contains("file");
    }

    @Test
    void unsupportedContentTypeIs415() {
        var response = handler.handlingMediaTypeNotSupported(
                new HttpMediaTypeNotSupportedException(MediaType.TEXT_PLAIN, List.of(MediaType.APPLICATION_JSON)));
        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.UNSUPPORTED_MEDIA_TYPE);
    }

    @Test
    void constraintViolationIs409() {
        var response = handler.handlingDataIntegrity(new DataIntegrityViolationException(
                "duplicate", new SQLIntegrityConstraintViolationException("Duplicate entry")));
        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(response.getBody().getCode()).isEqualTo(AccountErrorCode.DATA_CONFLICT.getCode());
    }

    @Test
    void realRequestsGetTheseCodes() throws Exception {
        // /api/auth/login chỉ nhận POST JSON
        mvc.perform(get("/api/auth/login"))
                .andExpect(status().isMethodNotAllowed())
                .andExpect(jsonPath("$.code").value(AccountErrorCode.METHOD_NOT_ALLOWED.getCode()));
        mvc.perform(post("/api/auth/login").contentType(MediaType.TEXT_PLAIN).content("x"))
                .andExpect(status().isUnsupportedMediaType())
                .andExpect(jsonPath("$.code").value(AccountErrorCode.UNSUPPORTED_MEDIA_TYPE.getCode()));
    }
}
