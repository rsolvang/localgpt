FROM python:3.13-slim-bookworm

ENV PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1 LANG=C.UTF-8 PIP_DISABLE_PIP_VERSION_CHECK=1
RUN apt-get update \
  && apt-get install -y --no-install-recommends curl wget git zip unzip jq sqlite3 poppler-utils ffmpeg nodejs npm fonts-dejavu-core fonts-noto-cjk \
  && rm -rf /var/lib/apt/lists/*

# the server, root-owned so code in the sandbox can't change it
COPY requirements.txt /app/
RUN pip install -r /app/requirements.txt

# the sandbox's Python: a venv owned by the sandbox user, so `pip install` works from inside a run
RUN useradd -m -u 1000 sandbox && python -m venv /opt/venv && chown -R sandbox /opt/venv
COPY sandbox-requirements.txt /tmp/
USER sandbox
RUN /opt/venv/bin/pip install -r /tmp/sandbox-requirements.txt
USER root
RUN /opt/venv/bin/python -m ipykernel install --prefix /usr/local --name sandbox --display-name "Sandbox" \
  && mkdir -p /work && chown sandbox /work

COPY app.py /app/
USER sandbox
WORKDIR /app
# the sandbox's tools come first on PATH: python, pip and friends are the venv's
ENV PATH=/opt/venv/bin:$PATH HOME=/home/sandbox MPLCONFIGDIR=/home/sandbox/.config/matplotlib
CMD ["/usr/local/bin/python", "-m", "uvicorn", "app:app", "--host", "0.0.0.0", "--port", "9200"]
