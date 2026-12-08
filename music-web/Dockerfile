# Image nền lấy từ mirror.gcr.io (bản sao Docker Hub của Google): mạng tới registry-1.docker.io hay chập chờn làm
# bước "load metadata" quá thời gian chờ. Ghim theo digest: cùng một image dù tải từ đâu, và BuildKit dùng lại bản đã
# cache. Muốn lấy thẳng từ Docker Hub: docker compose build --build-arg BASE_REGISTRY=docker.io/library
ARG BASE_REGISTRY=mirror.gcr.io/library
# Kết quả build là file tĩnh nên tầng build chạy theo kiến trúc của máy build, không qua mô phỏng.
FROM --platform=$BUILDPLATFORM ${BASE_REGISTRY}/node:22-alpine@sha256:4e5e4d771c83a7427bf92fa7706b43a3bb0e0374ff2583319a4af2e46e05e694 AS build
WORKDIR /src
COPY package.json package-lock.json ./
# Cache ~/.npm của BuildKit: đổi package-lock.json chỉ tải gói mới.
RUN --mount=type=cache,target=/root/.npm \
    npm ci --prefer-offline --no-audit --no-fund
COPY . .
# Địa chỉ BE mà trình duyệt gọi tới. Mặc định /api cùng nguồn: nginx trong image này proxy /api và /ws sang music-be.
ARG VITE_API_BASE_URL=/api
ARG VITE_GOOGLE_CLIENT_ID=
ENV VITE_API_BASE_URL=$VITE_API_BASE_URL VITE_GOOGLE_CLIENT_ID=$VITE_GOOGLE_CLIENT_ID
RUN npm run build

FROM ${BASE_REGISTRY}/nginx:1.27-alpine@sha256:65645c7bb6a0661892a8b03b89d0743208a18dd2f3f17a54ef4b76fb8e2f2a10
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /src/dist /usr/share/nginx/html
EXPOSE 80
