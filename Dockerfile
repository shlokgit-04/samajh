FROM python:3.11-slim

WORKDIR /app
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PORT=7860 \
    ENV=production \
    COOKIE_SECURE=1 \
    TRUST_PROXY_HEADERS=1

# Noto fonts for Indic PDF rendering + minimal runtime tools for healthchecks.
RUN apt-get update \
    && apt-get install -y --no-install-recommends fonts-noto-core fonts-dejavu-core curl \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --create-home --shell /usr/sbin/nologin samajh

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

# Install Playwright Chromium optionally via build arg (skip on 512MB RAM hosts).
ARG INSTALL_PLAYWRIGHT=0
RUN if [ "$INSTALL_PLAYWRIGHT" = "1" ]; then \
      pip install --no-cache-dir playwright pypdf && \
      playwright install --with-deps chromium ; \
    fi

COPY --chown=samajh:samajh app/ app/
COPY --chown=samajh:samajh data/ data/
COPY --chown=samajh:samajh static/ static/

RUN mkdir -p /app/data && chown -R samajh:samajh /app/data
USER samajh

EXPOSE 7860
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD curl -fsS "http://127.0.0.1:${PORT}/api/health" || exit 1

CMD ["sh", "-c", "uvicorn app.main:app --host 0.0.0.0 --port ${PORT}"]
