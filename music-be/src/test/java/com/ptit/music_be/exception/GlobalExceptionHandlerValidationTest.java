package com.ptit.music_be.exception;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import jakarta.validation.Valid;

import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

import com.ptit.music_be.dto.request.admin.AdminUpdateMemberRequest;
import com.ptit.music_be.dto.request.auth.LoginRequest;

/** Câu lỗi kiểm tra dữ liệu: chỉ điền {min} khi ràng buộc có độ dài tối thiểu, không bao giờ in ra "null". */
class GlobalExceptionHandlerValidationTest {

    @RestController
    static class LoginStub {
        @PostMapping("/login")
        String login(@Valid @RequestBody LoginRequest request) {
            return "ok";
        }

        @PostMapping("/status")
        String status(@RequestBody AdminUpdateMemberRequest request) {
            return "ok";
        }

        @GetMapping("/list")
        String list(@RequestParam int page) {
            return "ok";
        }
    }

    MockMvc mvc;

    @BeforeEach
    void setUp() {
        mvc = MockMvcBuilders.standaloneSetup(new LoginStub())
                .setControllerAdvice(new GlobalExceptionHandler())
                .build();
    }

    @Test
    void blankUsername_hasMessageWithoutNull() throws Exception {
        mvc.perform(post("/login").contentType(MediaType.APPLICATION_JSON).content("{\"password\":\"secret123\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value(1006))
                .andExpect(jsonPath("$.message").value("Vui lòng nhập email"));
    }

    @Test
    void shortPassword_stillFillsMin() throws Exception {
        mvc.perform(post("/login")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"username\":\"a@b.c\",\"password\":\"123\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value(1007))
                .andExpect(jsonPath("$.message").value("Mật khẩu phải có ít nhất 6 ký tự"));
    }

    /** BUG-017: giá trị sai phải nêu tên trường và các giá trị nhận được, không phải "Invalid request". */
    @Test
    void invalidEnum_namesTheFieldAndAllowedValues() throws Exception {
        mvc.perform(post("/status").contentType(MediaType.APPLICATION_JSON).content("{\"status\":\"QA_INVALID\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value(1028))
                .andExpect(jsonPath("$.message")
                        .value("Giá trị của trường status không hợp lệ. Chỉ nhận: ACTIVE, INACTIVE"))
                .andExpect(jsonPath("$.result.field").value("status"))
                .andExpect(jsonPath("$.result.allowed[0]").value("ACTIVE"));
    }

    @Test
    void wrongParameterType_namesTheParameter() throws Exception {
        mvc.perform(get("/list").param("page", "abc"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value(1028))
                .andExpect(jsonPath("$.result.field").value("page"));
    }

    @Test
    void brokenJson_keepsTheGeneralError() throws Exception {
        mvc.perform(post("/status").contentType(MediaType.APPLICATION_JSON).content("{\"status\":"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value(1009));
    }
}
