# ============================================================================
# 菜谱解析 sidecar 镜像（规格 §10.1：2C2G，绝不在服务器上构建）
# 构建：docker build -t ash-recipe-parser:latest services/recipe-parser
# ============================================================================
FROM python:3.12-slim

# 中文注释与日志不乱码；禁止 .pyc，日志实时输出
ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    RECIPE_PARSER_HOST=0.0.0.0 \
    RECIPE_PARSER_PORT=8000 \
    UPLOAD_DIR=/data/uploads

WORKDIR /app

# 先装依赖，利用镜像层缓存
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

# 拷贝应用代码
COPY app ./app

# 非 root 用户运行；上传目录交给该用户
RUN useradd --create-home --uid 10001 appuser \
    && mkdir -p /data/uploads \
    && chown -R appuser:appuser /app /data
USER appuser

EXPOSE 8000

# 不依赖 curl，用 python 自检
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD python -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8000/health', timeout=4).status==200 else 1)"

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
