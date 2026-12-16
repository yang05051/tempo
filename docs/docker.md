# Running Tempo with Docker

Use Docker Desktop or Docker Engine with the Compose plugin and Linux containers. Run the commands from the directory containing [compose.yaml](../compose.yaml). The backup examples use a POSIX shell such as Bash or Zsh.

## First start

```sh
docker compose up -d --build --wait
docker compose ps
```

When the service is healthy, open [Tempo](http://127.0.0.1:3000/). Compose builds `tempo:local` from this checkout. The first build needs internet access. Searches, metadata lookups and conversions also need access to their providers.

Tempo has no login. Compose binds the host port to `127.0.0.1`. Keep this setting for local use. The server listens on all interfaces **inside** the container so Docker can forward requests to it.

| Task | Command |
| --- | --- |
| Follow the logs | `docker compose logs -f tempo` |
| Stop the service | `docker compose stop` |
| Start again or apply changes to `.env` | `docker compose up -d --wait` |
| Remove the container and network, keeping saved data | `docker compose down` |

## Set the port and providers

The defaults work without a configuration file. To customize them, copy [`.env.example`](../.env.example) to `.env` if you don't already have one. Edit only the settings you need, then run `docker compose up -d --wait`.

- If port 3000 is busy, set `TEMPO_PORT=3100` and visit [http://127.0.0.1:3100/](http://127.0.0.1:3100/). The internal port stays at 3000.
- Set optional [provider credentials](../README.md#configuration) in `.env` or the shell. Shell values take precedence. Keep `.env` private. Git and the Docker build context exclude it.

## Update Tempo

Let active jobs finish, [back up the data](#back-up-and-restore), and update your checkout to the desired revision. Rebuild and replace the container from the same project directory.

```sh
docker compose build --pull
docker compose up -d --wait
```

Docker reads the pinned versions from separate requirements files so [Dependabot](../.github/dependabot.yml) can check [yt-dlp](../requirements/yt-dlp/requirements.txt) every day and [imageio-ffmpeg](../requirements/imageio-ffmpeg/requirements.txt) on Mondays. The imageio-ffmpeg package supplies the FFmpeg executable.

For pull requests to `main`, [GitHub Actions](../.github/workflows/docker.yml) builds the image on AMD64 and ARM64. On each platform it starts a container with external networking disabled, mounts the tests read-only, checks the media tools and runs the offline suite as the non-root runtime user. Once both platforms pass, the workflow automatically squash-merges a Dependabot PR that changes only one of these version pins. Repository rules still apply. To switch to manual review, remove the `merge` job.

After an update merges, pull the changes and rebuild as shown above. Running containers keep their installed versions until replaced. The offline tests do not exercise live providers, so try a track you have permission to use and check the preview, download and tags.

## Back up and restore

Tempo writes SQLite, uploaded covers and generated audio to `/data` in the `tempo-data` volume. Compose scopes the volume to the project name, which normally comes from the directory name. Use one running Tempo instance per volume. **`docker compose down -v` deletes the volume.**

Wait for active jobs to finish and stop Tempo so SQLite and audio files stay consistent. Choose a new archive name for each backup. The archive contains private data and should stay outside the checkout.

```sh
docker compose stop
(umask 077 && docker compose run --rm --no-deps -T tempo tar -C /data -cf - . > ../tempo-backup.tar)
tar -tf ../tempo-backup.tar
docker compose up -d --wait
```

Check that the listing includes `tempo.sqlite`. Keep a separate copy of your private configuration. The archive does not contain `.env` or browser cookies.

### Migrate from a native installation

Stop the native server. To create the same archive from the default native data directory, run the following command instead of the Docker backup above. If you set `DATA_DIR`, substitute that directory for `.data`.

```sh
(umask 077 && tar -C .data -cf ../tempo-backup.tar .)
```

### Restore into a fresh volume

Use a trusted archive and a new Compose project name. Build the image first with `docker compose build` if it isn't available locally. Stop the current service to free the port. The import checks for an empty destination before extracting.

```sh
docker compose stop
docker compose -p tempo-restored run --rm --no-deps -T tempo sh -ec \
  'test -z "$(ls -A /data)" && tar -C /data --no-same-owner --no-overwrite-dir -xf -' < ../tempo-backup.tar &&
docker compose -p tempo-restored up -d --wait
```

If the import fails, stop before starting the restored service. Check the archive and use an unused project name. After a successful restore, keep using `-p tempo-restored` for that project. The original volume remains available.

Open Tempo using the same browser profile and hostname as before. The browser cookie controls access to chats. Switching between `localhost` and `127.0.0.1` changes which cookie is sent. Restoring a backup does not reset [expiration times](../README.md#storage-and-limits).

## Verify a build

Compose builds for the Docker host by default. To build for a specific architecture, use a builder with native or emulated support for that platform. Each command builds a separate local tag.

```sh
docker buildx build --platform linux/arm64 --load -t tempo:arm64 .
docker buildx build --platform linux/amd64 --load -t tempo:amd64 .
docker image ls tempo
```

Local builds skip the automated checks, even with `--no-cache`. The final image includes the compiled UI, Node server, Python, yt-dlp and the FFmpeg executable from imageio-ffmpeg. It omits npm, the frontend build tools, tests and local data. The separate `ffprobe` utility is also absent.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| Docker cannot connect to the daemon | Start Docker Desktop or the Docker service and check `docker version` for a server section. |
| Container is unhealthy | Check `docker compose logs --tail=100 tempo`. The health check requests `/api/sources` locally and does not test third-party providers. |
| Chats appear empty after an upgrade | Check the project name, browser profile and hostname before creating a new volume or restoring a backup. |
| Searches work but a conversion fails | Try another permitted source. Check the logs and the pinned yt-dlp version if several sources fail. |
