FROM node:24-bookworm-slim AS node
FROM node AS frontend
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY index.html vite.config.js ./
COPY public/ public/
COPY src/ src/
COPY shared/ shared/
RUN npm run build

FROM python:3.12-slim-bookworm
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000 DATA_DIR=/data \
    PYTHONDONTWRITEBYTECODE=1

# Use the same bundled FFmpeg as native setup without Debian's graphics stack.
RUN --mount=type=bind,source=requirements,target=/requirements \
    pip install --no-cache-dir --no-compile --only-binary=:all: \
        -r /requirements/yt-dlp/requirements.txt \
        -r /requirements/imageio-ffmpeg/requirements.txt \
    && ln -s "$(python -c 'import imageio_ffmpeg; print(imageio_ffmpeg.get_ffmpeg_exe())')" /usr/local/bin/ffmpeg \
    && useradd --uid 1000 --user-group --create-home node \
    && install -d -o node -g node -m 700 /data

# The server uses Node built-ins and local modules. Vite bundles the UI dependencies.
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/LICENSE /usr/local/share/doc/node/LICENSE
COPY package.json LICENSE ./
COPY server/ server/
COPY shared/ shared/

COPY --from=frontend /app/dist/ dist/
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s \
    CMD ["node", "-e", "fetch('http://127.0.0.1:' + process.env.PORT + '/api/sources').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]
CMD ["node", "server/index.js"]
