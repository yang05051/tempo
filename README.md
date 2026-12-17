# <img src="public/tempo.svg" width="40" height="40" align="absmiddle" alt=""> Tempo

Tempo is a local web app that guides you from a YouTube search to an MP3 with ID3 tags and cover art.

<p align="center">
  <a href="https://try.tempo.danielee.dev"><img src="docs/buttons/try-live-demo.svg" alt="Try Live Demo" width="246"></a>
  <a href="#run-with-docker"><img src="docs/buttons/run-with-docker.svg" alt="Run with Docker" width="246"></a>
  <a href="#run-without-docker"><img src="docs/buttons/run-without-docker.svg" alt="Run without Docker" width="246"></a>
</p>

The live demo uses three sample tracks. When you run Tempo locally, the built-in catalogs work without API keys. Soundcharts, Last.fm and Brave Search are optional. Use Tempo for music and artwork you have permission to download and use.

[Demo guide](demo/README.md) · [Use the chat](#use-the-chat) · [Configuration](#configuration)

## Features

### Light and dark mode

Switch themes from the chat header or **Settings**. Tempo remembers your choice in this browser.

<p align="center">
  <img src="docs/screenshots/new-chat.png" width="380" alt="New chat in light mode with a song search field and three example tracks">
  <img src="docs/screenshots/new-chat-dark.png" width="380" alt="The same new chat in dark mode with the sun button in the header">
</p>

### Search and convert

Search by song title, optionally add an artist, and open any result on YouTube to check the recording. Choose an MP3 bitrate from 96 to 320 kbps.

<p align="center">
  <img src="docs/screenshots/search-results.png" width="380" alt="Two YouTube results for Midnight City by M83 with thumbnails, durations and links">
  <img src="docs/screenshots/bitrate.png" width="380" alt="Seven MP3 bitrate choices with 320 kbps selected">
</p>

### Compare release matches

Tempo ranks releases from Deezer, MusicBrainz and iTunes. Compare the album, deluxe edition and single, then open a match to see which catalog supplied each tag.

<p align="center">
  <img src="docs/screenshots/release-matches.png" width="387" alt="Three editions of Midnight City ranked by score, with the album version recommended">
  <img src="docs/screenshots/release-details.png" width="373" alt="Release details with an 89 out of 100 score, tag sources and the Use this match button">
</p>

<details>
<summary>See how Tempo scored the recommended release</summary>

<p align="center">
  <img src="docs/screenshots/match-score.png" width="552" alt="Score breakdown for the recording, album, date and track position, cover art and other tags">
</p>

The score helps compare releases. See [How scoring works](#how-scoring-works) for the weights and ranking rules.

</details>

### Customize tags or enter them manually

Choose **Customize metadata** to pick a source for each field. In this example the artist comes from MusicBrainz, the album from Deezer and the genre from iTunes. Choose **Enter manually** to type your own tags, even when no catalog finds a match.

<p align="center">
  <img src="docs/screenshots/custom-tags.png" width="380" alt="Metadata editor with different catalogs selected for individual tags and a Sources differ notice for genre">
  <img src="docs/screenshots/manual-tags.png" width="380" alt="Manual tags form with a custom album, release year and genre">
</p>

### Choose cover art

Use catalog artwork, select the video thumbnail, upload your own JPEG or PNG, or save the MP3 without a cover.

<p align="center">
  <img src="docs/screenshots/cover-art.png" width="592" alt="Uploaded artwork selected alongside a Deezer cover, the video thumbnail and No cover">
</p>

### Preview and download

Listen to the tagged MP3 in the chat and check its file size and bitrate. **Downloads** keeps each finished track available for 24 hours.

<p align="center">
  <img src="docs/screenshots/preview.png" width="435" alt="Finished MP3 with cover art, audio player, file size, bitrate and Download MP3 button">
  <img src="docs/screenshots/downloads.png" width="325" alt="Downloads list with three tracks and individual download buttons">
</p>

### Set catalog priorities

In **Settings → Metadata sources**, drag providers or use the arrows to rank tag sources and cover art sources independently.

<details>
<summary>View metadata source settings</summary>

<p align="center">
  <img src="docs/screenshots/sources.png" width="436" alt="Separate provider lists for song and release tags and cover art, with weights and reorder buttons">
</p>

</details>

### Revisit earlier choices

Search your chats, pin a favorite, or use **Revert...** to return to an earlier step. You can change song details or pick another release without converting the audio again. [See what each step keeps](#manage-a-conversation).

<details>
<summary>View pinned chats and the Revert menu</summary>

<p align="center">
  <img src="docs/screenshots/chat-history.png" width="303" alt="Pinned and recent chats with the Pin chat and Delete chat actions open">
  <img src="docs/screenshots/revert.png" width="300" alt="Revert menu with five steps from song search through release selection">
</p>

</details>

*Screenshots use sample search results, catalog entries and downloads to illustrate the workflow.*

## Run with Docker

Start Docker Desktop or Docker Engine with Compose. Create a new `tempo` directory and download [compose.ghcr.yaml](https://raw.githubusercontent.com/yang05051/tempo/main/compose.ghcr.yaml) as `compose.yaml` inside it.

```sh
mkdir tempo &&
  curl -fSL https://raw.githubusercontent.com/yang05051/tempo/main/compose.ghcr.yaml -o tempo/compose.yaml
```

Once the download finishes, enter the directory and start Tempo.

```sh
cd tempo && docker compose up -d --wait
```

Then access Tempo via [http://127.0.0.1:3000](http://127.0.0.1:3000/). 

Docker pulls [`ghcr.io/yang05051/tempo:latest`](https://github.com/yang05051/tempo/pkgs/container/tempo) for Linux ARM64 (including Apple Silicon) or AMD64 (Intel and AMD x64). The image includes Node.js, Python, yt-dlp and FFmpeg.

See the [Docker guide](docs/docker.md) to build from source, change the port, stop or restart Tempo, update the image, back up or migrate data, and troubleshoot problems.

## Run without Docker

Use Node.js 22.14+ with npm (Node 24 recommended). The media installer uses Python 3.11+ with venv on macOS, Linux, or WSL.

```sh
npm ci
npm run setup:media
npm run build
npm start
```

Then access tempo via [http://127.0.0.1:3000](http://127.0.0.1:3000). After editing the frontend, run `npm run build` and refresh. Restart Node after server changes.

On macOS, after setup you can also double-click **Start Tempo.command** in Finder. Leave the Terminal window open and press Control-C to stop the server.

The installer creates a project-local Python environment in `.tools/`. Run `npm run setup:media` again to update yt-dlp and FFmpeg. To select an interpreter, use `PYTHON=/path/to/python3 npm run setup:media`. You can skip setup if you provide a current yt-dlp with its JavaScript support package and FFmpeg with libmp3lame on your PATH. The app supplies its Node executable to yt-dlp.

## Use the chat

1. Choose **New chat** and enter a song title, such as `Carefree`. The artist is optional. Typing `Carefree by Kevin MacLeod` prefills both fields for the album search.
2. Choose a YouTube result. The external link opens the original video so you can check it first.
3. Select a bitrate from 96 to 320 kbps, then choose **Convert to MP3**. The default is 320 kbps and can be changed in **Settings**. A higher output bitrate cannot restore detail missing from the source.
4. Confirm the title while the audio is processing. You can leave **Artist** blank or enter a name to narrow the search. Review the recommended release and choose **Use this match**, **Customize metadata**, or **Enter manually**. If you skip the artist and use manual tags, the filename is just the title.
5. Preview the result and select **Download MP3**. You can start another chat while a job runs. Use **Downloads** to find finished tracks.

Available ID3v2.3 tags include title, artist, album, album artist, date, genre, track and disc numbers, composer, publisher, copyright, language, BPM, ISRC, barcode, and cover art. Some releases lack an image or individual fields. FFmpeg copies the encoded audio when adding tags.

## Choosing metadata

In **Settings → Metadata sources**, drag providers or use the arrow buttons to change their order. Tag and cover priorities are independent. Tempo saves the order in this browser and uses it on the next lookup. Use **Edit search** and resubmit to refresh earlier results without converting again.

1. Confirm the suggested title and artist. For a direct lookup, choose **Add ISRC, barcode or Deezer link**. An ISRC or HTTPS Deezer track link identifies a track. For a barcode or Deezer album link, supply the song title to find it on the album. For example, try `DEUM70903334` with “Bye Bye Bye” by Lovestoned.
2. Review the highest-ranked edition first. Open **How this match scored** for the breakdown. A score is a ranking aid. Select **Use this match** to accept the tags.
3. To change individual tags, select **Customize metadata**. Each field shows its source. Pick another catalog value, type your own, clear an optional field, or reset it. Dates accept YYYY, YYYY-MM or YYYY-MM-DD. Check the warning if you mix editions. You can also start with **Enter manually** even when all catalogs are unavailable.
4. Choose a cover from Deezer or the [Cover Art Archive](https://coverartarchive.org/), explicitly select the video's thumbnail, upload your own JPEG or PNG (up to 15 MB), or choose **No cover**. The browser resizes uploads to at most 1200 pixels per side and encodes them as a JPEG up to 1 MiB. Automatic artwork may fall back to a different image for the same edition. Explicit artwork choices are never silently replaced.

## Automatic retries

Tempo searches Deezer, the US iTunes store and [MusicBrainz](https://musicbrainz.org/) in parallel. It checks additional iTunes storefronts on a weak result and follows recording codes and album hints from the catalogs. If no closely matching release turns up, Tempo automatically tries to identify the recording again.

- It checks completed, unexpired downloads in the same browser for the same title and artist. It can reuse confirmed ISRCs, barcodes and Deezer IDs. It also looks for structured credits, labeled codes and Deezer links supplied with the YouTube video. Tempo discards the description after extracting hints.
- If those identifiers fail, Tempo checks an exact artist’s top tracks and a small number of albums on Deezer. If the video names an album, Tempo can also look for that album on Deezer and its barcode on MusicBrainz. A title alone needs a matching video credit to choose an artist for this step.
- With `BRAVE_SEARCH_API_KEY` set, this step includes one [Brave web search](https://api-dashboard.search.brave.com/api-reference/web/search/get) for the song title, artist and optional album. Tempo looks for Deezer links and explicitly labeled codes in selected music listings. It does not open the result pages.
- Tempo checks discovered identifiers against Deezer and requires the original song title and lead artist to match. It tries equivalent zero-prefixed EAN and UPC spellings where applicable. The lookup has a 14-second overall deadline. A missing identifier or unavailable release can still leave the search empty.

Recovered releases show how Tempo found them. Hints do not count as extra votes. You can still use **Edit search** to give Tempo a specific identifier or **Enter manually** to supply tags. A direct lookup takes precedence over automatic retries.

## How scoring works

A matching video title and channel can support an artist and title. Video duration helps rank recordings, allowing for differences such as an intro.

Tempo keeps separate editions when known identifiers, track positions, totals or other release details conflict. A recording can appear on more than one album or edition. Uncertain release fields are marked for manual review and excluded from the automatic choices. For each compatible edition, Tempo selects the field values with the most weighted support. Priorities start at 100 and decrease by 10 per rank. A source gets one vote per field, shared across any conflicting variants from that provider. Missing values cast no vote. A single reporting source has neutral agreement (50/100).

Each category combines source priority (40%), agreement (40%) and field coverage (20%). Recording identity contributes 45% of the total, album information 25%, date and track/disc positions 15%, cover art 10%, and additional tags 5%. Video duration contributes to recording agreement when available. An exact title and artist take precedence over weaker matches. Tempo displays up to 12 ranked editions and explains score adjustments in the details.

## Manage a conversation

Use **⋯** beside a chat in the sidebar or in the chat header to pin, unpin, or delete it. Pinned chats appear above recent chats and follow the same retention limits. Deletion requires confirmation and stops any work for that chat.

Open **Revert...** in the header, or use the return arrow beside a sent message, to revisit an earlier step. Review the confirmation before reverting. Later choices are discarded. Files already saved to your device are unaffected.

| Checkpoint | What remains on the server |
| --- | --- |
| Song search | The original query as an editable draft |
| Video selection | The query and YouTube results |
| MP3 bitrate | The selected video and results |
| Song details | The selected video, bitrate, and untagged audio or ongoing conversion |
| Release selection | The same audio, previous results, edits and any uploaded cover |

Returning to the first three steps cancels later work and removes all generated audio for the chat. The last two steps preserve the audio and remove the tagged download. **Review previous edits** restores a customized selection at the release step. Starting a new lookup discards those choices and any uploaded image. If only the tagged file remains, FFmpeg copies the audio stream without re-encoding it.

## Storage and limits

- Each chat handles one track. Tempo saves chats in `tempo.sqlite` under the data directory and associates them with a random HTTP-only cookie. Use the same browser profile and hostname to return to them. Clearing site data loses access.
- Finished audio is available for 24 hours. Untagged audio expires 24 hours after conversion starts. Chats expire after 14 days without changes. Deleting a chat stops its running work and removes its files. Cleanup runs at startup and once a minute.
- Each search offers up to eight non-live YouTube results with known durations of up to 30 minutes. The download limit is 100 MiB. Tempo allows three simultaneous conversions, 30 active or stored audio jobs, 50 chats per browser, and 500 chats overall.
- Availability depends on the source and the catalogs. If a video fails, select another result. When YouTube changes affect extraction, [update the Docker image](docs/docker.md#update-tempo) or rerun `npm run setup:media` for a native install. If a catalog is down or a release is missing, use the manual option.

## Configuration

| Environment variable | Default |
| --- | --- |
| `TEMPO_PORT` | `3000` on the host (Compose only) |
| `HOST` | `127.0.0.1` for native installs, `0.0.0.0` inside Docker |
| `PORT` | `3000` for the Node server |
| `DATA_DIR` | `.data` at the project root for native installs, `/data` in Docker |
| `ITUNES_FALLBACK_COUNTRIES` | `HK,JP,GB` (up to three additional two-letter country codes, in order, or empty to disable) |
| `LASTFM_API_KEY` | Unset. Enables [Last.fm track information](https://www.last.fm/api/show/track.getInfo) for title and artist searches. |
| `SOUNDCHARTS_CLIENT_ID`, `SOUNDCHARTS_CLIENT_SECRET` | Unset. Enable [Soundcharts song search](https://developers.soundcharts.com/api/reference/search/search-song-by-name) and [recording details](https://developers.soundcharts.com/api/reference/song/get-song-metadata) for accounts with access to these endpoints. |
| `SOUNDCHARTS_TEAM_ID` | Optional team for [Soundcharts authorization](https://developers.soundcharts.com/api/authorization). |
| `BRAVE_SEARCH_API_KEY` | Unset. Enables one web search for missing recording or release identifiers after local hints fail. |
| `YT_DLP_PATH` | `.tools/bin/yt-dlp`, then PATH |
| `FFMPEG_PATH` | `.tools/bin/ffmpeg`, then PATH |

Compose reads `.env` and passes the provider settings listed in [compose.yaml](compose.yaml) to the container. For native installs, set environment variables before starting Node. The server itself does not load `.env`. Each enabled provider receives lookup terms, and requests may use your plan quota. Access tokens stay in server memory. Keep credentials out of the frontend.

This is a single-process local server. It has no account login. Keep it on loopback unless you add access controls and TLS. The server sends search terms to YouTube, song details to Deezer, iTunes and MusicBrainz, direct identifiers to Deezer, and release IDs to the Cover Art Archive. iTunes supplies text only. Uploaded covers are stored separately in the local SQLite database, scoped to the chat and removed on replacement, a new lookup, audio expiration or deletion. Browsers load thumbnails from YouTube, Deezer and the Cover Art Archive, including its Internet Archive mirrors. The [welcome illustration](docs/illustration.md) and font are local.

## Verify

For Docker, check `docker compose ps` for a healthy service. Local builds skip the tests. [GitHub Actions](.github/workflows/docker.yml) runs them in the built image with external networking disabled. For native installs, run `npm test` after setup. Tests use offline fixtures, loopback HTTP requests, and a synthetic audio sample. The FFmpeg integration test skips if FFmpeg is absent.

The live test used [“Carefree” by Kevin MacLeod](https://remote.incompetech.com/music/royalty-free/index.html?Search=Search&isrc=USUAN1400037), licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). No test music is distributed with the app.

## License

Tempo is licensed under the [MIT License](LICENSE). Third-party dependencies and media retain their own licenses.

## Open-source credits

Thanks to the maintainers and contributors of the projects that make Tempo possible.

| Area | Projects |
| --- | --- |
| Interface | [React and React DOM](https://react.dev/), [Material UI](https://mui.com/material-ui/) and [Emotion](https://emotion.sh/) |
| Icons and type | [Lucide](https://lucide.dev/) and [DM Sans](https://github.com/googlefonts/dm-fonts) via [Fontsource](https://fontsource.org/fonts/dm-sans) |
| Server and storage | [Node.js](https://nodejs.org/) and [SQLite](https://sqlite.org/) |
| Video search and audio extraction | [Python](https://www.python.org/), [yt-dlp](https://github.com/yt-dlp/yt-dlp) and [yt-dlp EJS](https://github.com/yt-dlp/ejs) |
| MP3 encoding and tagging | [FFmpeg](https://ffmpeg.org/), [LAME](https://lame.sourceforge.io/) and [imageio-ffmpeg](https://github.com/imageio/imageio-ffmpeg) |
| Build and deployment | [Vite](https://vite.dev/), [npm CLI](https://github.com/npm/cli) and [Docker Compose](https://github.com/docker/compose) |
