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
RUN pip install --no-cache-dir --no-compile --only-binary=:all: \
        'yt-dlp[default]==2026.12.12' 'imageio-ffmpeg==0.8.2' \
    && ln -s "$(python -c 'import imageio_ffmpeg, yt_dlp_ejs; print(imageio_ffmpeg.get_ffmpeg_exe())')" /usr/local/bin/ffmpeg \
    && yt-dlp --version \
    && ffmpeg -hide_banner -encoders | grep -w libmp3lame \
    && useradd --uid 1000 --user-group --create-home node \
    && install -d -o node -g node -m 700 /data

# The server uses Node built-ins and local modules. Vite bundles the UI dependencies.
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/LICENSE /usr/local/share/doc/node/LICENSE
COPY package.json LICENSE ./
COPY server/ server/
COPY shared/ shared/

USER node
# Run the offline suite against the installed media tools without shipping tests.
RUN --network=none --mount=type=bind,source=test,target=/app/test node --test test/*.test.js

COPY --from=frontend /app/dist/ dist/
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=5s \
    CMD ["node", "-e", "fetch('http://127.0.0.1:' + process.env.PORT + '/api/sources').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]
CMD ["node", "server/index.js"]
