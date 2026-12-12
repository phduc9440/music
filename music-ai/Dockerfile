# Image nền lấy từ mirror.gcr.io (bản sao Docker Hub của Google): mạng tới registry-1.docker.io hay chập chờn làm
# bước "load metadata" quá thời gian chờ. Ghim theo digest: cùng một image dù tải từ đâu, và BuildKit dùng lại bản đã
# cache. Muốn lấy thẳng từ Docker Hub: docker compose build --build-arg BASE_REGISTRY=docker.io/library
ARG BASE_REGISTRY=mirror.gcr.io/library
FROM ${BASE_REGISTRY}/python:3.12-slim@sha256:5b5fe805d367f8f5a359ded6ab2652b7f9a206453ee6ee789c0045ba6ec15016
RUN apt-get update && apt-get install -y --no-install-recommends libglib2.0-0 \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
# Mạng chậm hoặc chập chờn: chờ lâu hơn và thử lại nhiều lần khi tải gói lớn như PyTorch.
ENV PIP_DEFAULT_TIMEOUT=300 PIP_RETRIES=10
# PyTorch bản CPU (nhỏ hơn nhiều bản CUDA) nằm ở layer riêng, trước khi chép requirements.txt: sửa requirements.txt
# không làm tải lại PyTorch. Đổi bản torch thì sửa ở đây VÀ trong requirements.txt.
# Cache pip của BuildKit (thay cho --no-cache-dir): build lại sau khi đổi một gói chỉ tải gói đó.
RUN --mount=type=cache,target=/root/.cache/pip \
    pip install torch==2.15.0 --index-url https://download.pytorch.org/whl/cpu
COPY requirements.txt .
RUN --mount=type=cache,target=/root/.cache/pip \
    pip install -r requirements.txt
COPY app app
COPY scripts/check_env.py scripts/check_env.py
# Model Transcoda không đóng vào image: tải lần đầu vào volume cache.
ENV HF_HOME=/cache/huggingface \
    STORAGE_ROOT=/data/storage
EXPOSE 8000
# Kiểm tra môi trường trong container: docker exec <container> python scripts/check_env.py
HEALTHCHECK --interval=30s --timeout=5s --start-period=120s --retries=3 \
    CMD python -c "import urllib.request as u; u.urlopen('http://127.0.0.1:8000/health', timeout=4)" || exit 1
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
