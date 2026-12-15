FROM python:3.13-slim-bookworm

ENV PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1 LANG=en_US.UTF-8
RUN apt-get update \
  && apt-get install -y --no-install-recommends xvfb xauth fonts-noto-color-emoji fonts-noto-cjk fonts-liberation \
  && rm -rf /var/lib/apt/lists/*

COPY requirements.txt /app/
RUN pip install -r /app/requirements.txt && patchright install --with-deps chrome

RUN useradd -m -u 1000 agent && mkdir -p /data && chown agent /data
USER agent
WORKDIR /app
COPY app.py /app/

# headful Chrome on a virtual display: headless mode is the most common bot check
CMD ["xvfb-run", "-a", "-s", "-screen 0 1920x1080x24", "uvicorn", "app:app", "--host", "127.0.0.1", "--port", "9100"]
