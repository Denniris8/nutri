FROM python:3.12-slim

ENV HOME=/home/ocria \
    LITEPARSE_MODEL_DIR=/opt/ocria-models \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

RUN useradd --create-home --uid 10002 --shell /usr/sbin/nologin ocria \
    && mkdir -p /opt/ocria-models /app \
    && pip install --no-cache-dir liteparse==2.23.1 \
    && python -c "from liteparse import models; models.pull('ocria-nano')" \
    && chown -R ocria:ocria /opt/ocria-models /app

WORKDIR /app
COPY --chown=ocria:ocria server.py .

USER ocria
EXPOSE 8000
CMD ["python", "server.py"]
