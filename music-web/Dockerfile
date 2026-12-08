# Kết quả build là file tĩnh nên tầng build chạy theo kiến trúc của máy build, không qua mô phỏng.
FROM --platform=$BUILDPLATFORM node:22-alpine AS build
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

FROM nginx:1.27-alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /src/dist /usr/share/nginx/html
EXPOSE 80
