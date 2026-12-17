# Running Tempo with Docker

Use Docker Desktop or Docker Engine with the Compose plugin and Linux containers. The examples use a POSIX shell such as Bash or Zsh.

Replace `/path/to/tempo` with the directory containing your `compose.yaml` and optional `.env` file. For a source build, this is the repository root. Run all Compose commands from that same directory.

## First start

### Pull the published image

Create a new `tempo` directory and download [compose.ghcr.yaml](https://raw.githubusercontent.com/yang05051/tempo/main/compose.ghcr.yaml) as `compose.yaml` inside it.

```sh
mkdir tempo &&
  curl -fSL https://raw.githubusercontent.com/yang05051/tempo/main/compose.ghcr.yaml -o tempo/compose.yaml
```

Once the download finishes, enter the directory and start Tempo.

```sh
cd tempo && docker compose up -d --wait
```

Docker selects Linux AMD64 or ARM64 automatically. The default image is `ghcr.io/yang05051/tempo:latest`. Set `TEMPO_TAG` in a local `.env` to choose a different channel.

| Tag | What you get |
| --- | --- |
| `latest` | Newest stable release |
| `1.0` | Newest patch release in the 1.0 series |
| `1.0.0` | A specific release |
| `edge` | Tested builds of main, including automatic media dependency updates |

### Build from source

To build from a source checkout, run these commands from the repository root. The repository's [compose.yaml](../compose.yaml) builds `tempo:local` with the same service settings as the published image. It ignores `TEMPO_TAG`.

```sh
cd /path/to/tempo
docker compose up -d --build --wait
docker compose ps
```

### Open Tempo

When the service is healthy, open [http://127.0.0.1:3000](http://127.0.0.1:3000/). Searches, metadata lookups and conversions also need access to their providers.

Tempo has no login. Compose binds the host port to `127.0.0.1` so only this computer can access Tempo. Keep this setting for local use. The server listens on all interfaces **inside** the container so Docker can forward requests to it.

## Manage Tempo

The `tempo-data` volume keeps chats and audio when Compose replaces the container. If you open a new terminal, run `cd /path/to/tempo` before using these commands.

| Task | Command |
| --- | --- |
| Follow the logs | `docker compose logs -f tempo` |
| Stop the service | `docker compose stop` |
| Start again or apply changes to `.env` | `docker compose up -d --wait` |
| Remove the container and network, keeping saved data | `docker compose down` |

## Set the port and providers

The defaults work without a configuration file. To customize them, download [`.env.example`](https://raw.githubusercontent.com/yang05051/tempo/main/.env.example) as `.env` in the directory containing `compose.yaml`. If you already have a `.env` file, skip the download and edit your existing file.

```sh
cd /path/to/tempo && [ ! -e .env ] &&
  (umask 077 && curl -fSL https://raw.githubusercontent.com/yang05051/tempo/main/.env.example -o .env)
```

- To use another port, set `TEMPO_PORT=3100` in `.env`. The internal port stays at 3000.
- Set optional [provider credentials](../README.md#configuration) in `.env` or the shell. Shell values take precedence. Keep `.env` private. Git and the Docker build context exclude it.

Apply the changes from the directory containing `compose.yaml`.

```sh
cd /path/to/tempo
docker compose up -d --wait
```

If you set `TEMPO_PORT=3100`, open [http://127.0.0.1:3100/](http://127.0.0.1:3100/).

## Update Tempo

Let active jobs finish and [back up the data](#back-up-and-restore). For a published image, change `TEMPO_TAG` in `.env` if needed, then pull and start the updated image from the directory containing `compose.yaml`.

```sh
cd /path/to/tempo
docker compose pull
docker compose up -d --wait
```

To switch an existing source install to GHCR, run these commands from your checkout.

```sh
cd /path/to/tempo
docker compose -f compose.ghcr.yaml up -d --pull always --wait
```

Keep using `-f compose.ghcr.yaml` for subsequent commands. Keep the project name unchanged to reuse the data volume.

For a source build, update the checkout to the desired revision and rebuild.

```sh
cd /path/to/tempo
docker compose build --pull
docker compose up -d --wait
```

## Release process

[Publish Docker image](../.github/workflows/publish.yml) stages each architecture by digest on a native Linux runner, pulls the image back and runs the offline suite. Once both pass, it combines the tested digests into one index and verifies each tag. Only this workflow has package write access. The repository token authenticates to GHCR.

Push a new stable Git tag such as `v1.0.0` on the intended commit to publish `1.0.0`. The newest version for its series also updates `1.0`, and the highest stable version updates `latest`. Use a new patch version for a fix. For the first release, set the [package visibility](https://docs.github.com/en/packages/learn-github-packages/configuring-a-packages-access-control-and-visibility) to public for anonymous pulls.

Pushes to `main` update `edge`. To retry an edge build, run the publishing workflow on `main` from GitHub Actions. To retry a failed release, rerun its original tag workflow.

### Media updates

Docker reads the pinned versions from separate requirements files so [Dependabot](../.github/dependabot.yml) can check [yt-dlp](../requirements/yt-dlp/requirements.txt) every day and [imageio-ffmpeg](../requirements/imageio-ffmpeg/requirements.txt) on Mondays. The imageio-ffmpeg package supplies the FFmpeg executable.

For pull requests to `main`, [GitHub Actions](../.github/workflows/docker.yml) builds the image on AMD64 and ARM64. On each platform it starts a container with external networking disabled, copies in the tests, checks the media tools and runs the offline suite as the non-root runtime user. Once both platforms pass, the workflow automatically squash-merges a Dependabot PR that changes only one of these version pins. Repository rules still apply. To switch to manual review, remove the `merge` job.

The merge job explicitly starts an `edge` build because [GitHub suppresses push workflows for token-based merges](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/trigger-a-workflow). Stable users receive the new media tools at the next release. Running containers keep their installed versions until replaced. The offline tests do not exercise live providers, so try a track you have permission to use and check the preview, download and tags.

## Back up and restore

Tempo writes SQLite, uploaded covers and generated audio to `/data` in the `tempo-data` volume. Compose scopes the volume to the project name, which normally comes from the directory name. Use one running Tempo instance per volume. **`docker compose down -v` deletes the volume.**

Wait for active jobs to finish and stop Tempo so SQLite and audio files stay consistent. Choose a new archive name for each backup. The archive contains private data and should stay outside the checkout.

```sh
cd /path/to/tempo
docker compose stop
(umask 077 && docker compose run --rm --no-deps -T tempo tar -C /data -cf - . > ../tempo-backup.tar)
tar -tf ../tempo-backup.tar
docker compose up -d --wait
```

Check that the listing includes `tempo.sqlite`. Keep a separate copy of your private configuration. The archive does not contain `.env` or browser cookies.

### Migrate from a native installation

Stop the native server. For this step, use the **native installation directory** containing `.data`. If you set `DATA_DIR`, substitute that directory for `.data`. Run these commands instead of the Docker backup above.

```sh
cd /path/to/native-tempo
(umask 077 && tar -C .data -cf ../tempo-backup.tar .)
```

### Restore into a fresh volume

Use a trusted archive and a new Compose project name. The example assumes `tempo-backup.tar` is one directory above the directory containing `compose.yaml`. Adjust the archive path if needed.

If the image is missing, run `docker compose pull` for GHCR or `docker compose build` for a source install from the directory containing `compose.yaml`. Stop the current service to free the port. The import checks for an empty destination before extracting.

```sh
cd /path/to/tempo
docker compose stop
docker compose -p tempo-restored run --rm --no-deps -T tempo sh -ec \
  'test -z "$(ls -A /data)" && tar -C /data --no-same-owner --no-overwrite-dir -xf -' < ../tempo-backup.tar &&
docker compose -p tempo-restored up -d --wait
```

If the import fails, stop before starting the restored service. Check the archive and use an unused project name. After a successful restore, keep using `-p tempo-restored` for that project. The original volume remains available.

Open Tempo using the same browser profile and hostname as before. The browser cookie controls access to chats. Switching between `localhost` and `127.0.0.1` changes which cookie is sent. Restoring a backup does not reset [expiration times](../README.md#storage-and-limits).

## Verify a build

Compose builds for the Docker host by default. To build for a specific architecture, use a builder with native or emulated support for that platform. Run these commands from the repository root. Each build creates a separate local tag.

```sh
cd /path/to/tempo
docker buildx build --platform linux/arm64 --load -t tempo:arm64 .
docker buildx build --platform linux/amd64 --load -t tempo:amd64 .
docker image ls tempo
./scripts/test-image.sh tempo:arm64  # or tempo:amd64
```

Local builds skip the automated checks, even with `--no-cache`. The final image includes the compiled UI, Node server, Python, yt-dlp and the FFmpeg executable from imageio-ffmpeg. It omits npm, the frontend build tools, tests and local data. The separate `ffprobe` utility is also absent.

## Troubleshooting

| Symptom | What to check |
| --- | --- |
| Docker cannot connect to the daemon | Start Docker Desktop or the Docker service and check `docker version` for a server section. |
| Container is unhealthy | Run `cd /path/to/tempo`, then `docker compose logs --tail=100 tempo`. The health check requests `/api/sources` locally and does not test third-party providers. |
| Chats appear empty after an upgrade | Check the project name, browser profile and hostname before creating a new volume or restoring a backup. |
| Searches work but a conversion fails | Try another permitted source. Check the logs and the pinned yt-dlp version if several sources fail. |
