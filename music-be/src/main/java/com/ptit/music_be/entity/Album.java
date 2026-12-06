package com.ptit.music_be.entity;

import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.List;

import jakarta.persistence.*;

import org.hibernate.annotations.CreationTimestamp;
import org.hibernate.annotations.UpdateTimestamp;

import com.ptit.music_be.dto.enums.library.AlbumVisibility;

import lombok.*;
import lombok.experimental.FieldDefaults;

@Entity
@Table(name = "albums")
@Getter
@Setter
@Builder
@NoArgsConstructor
@AllArgsConstructor
@FieldDefaults(level = AccessLevel.PRIVATE)
public class Album {

    @Id
    @GeneratedValue(strategy = GenerationType.UUID)
    String id;

    @ManyToOne(fetch = FetchType.LAZY)
    @JoinColumn(name = "member_id", nullable = false)
    Member member;

    @Column(nullable = false)
    String name;

    @Column(columnDefinition = "TEXT")
    String description;

    /** PUBLIC: hiện ở Khám phá > Album (không cần ADMIN duyệt); người khác chỉ thấy các bài đã công khai bên trong. */
    @Enumerated(EnumType.STRING)
    @Column(nullable = false, length = 16)
    @Builder.Default
    AlbumVisibility visibility = AlbumVisibility.PRIVATE;

    /** Số lượt thích, cập nhật cùng lúc với album_likes (để sắp xếp "Nhiều lượt thích"). */
    @Column(name = "like_count", nullable = false)
    @Builder.Default
    int likeCount = 0;

    @CreationTimestamp
    @Column(name = "created_at", updatable = false)
    LocalDateTime createdAt;

    @UpdateTimestamp
    @Column(name = "updated_at")
    LocalDateTime updatedAt;

    @OneToMany(mappedBy = "album", cascade = CascadeType.ALL, orphanRemoval = true)
    @Builder.Default
    List<AlbumItem> albumItems = new ArrayList<>();
}
