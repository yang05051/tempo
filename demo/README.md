# Tempo interactive demo

Try Tempo with three original instrumental clips. Pick a song, choose a bitrate, compare releases, edit the tags and cover, then preview or download the MP3. Search results, catalog records and conversion progress are simulated. Your downloaded MP3 contains the actual audio at your selected bitrate, with your edits embedded as ID3v2.3 tags.

## Run locally

Use Node.js 24 and run these commands from the repository root.

```sh
npm ci
npm run test:demo
npm run build:demo
npm run preview:demo
```

Open the local URL printed by Vite. Rebuild after editing the demo. You can skip `npm ci` if you already have the project's dependencies installed.

## Deploy on Cloudflare Pages

Connect the repository through [Cloudflare Pages Git integration](https://developers.cloudflare.com/pages/get-started/git-integration/). Use the following [build settings](https://developers.cloudflare.com/pages/configuration/build-configuration/).

| Setting | Value |
| --- | --- |
| Production branch | `main` |
| Root directory | Leave blank to use the repository root |
| Build command | `npm run build:demo` |
| Build output directory | `demo/dist` |
| Environment variable | `NODE_VERSION=24` |

Only the contents of `demo/dist/` go on the site. The demo needs no backend, media tools, database or API credentials. After publishing, check that a sample plays, a downloaded MP3 contains your edits, and **Settings → Reset demo** clears the history.

## How it works

- [Vite configuration](vite.config.js) uses the main React UI and swaps in [the demo client](client.js) at build time. The regular build and Docker image use the live API and exclude the sample files.
- [Demo searches](data/releases.js) use fictional records with Tempo's release scoring and source priorities. For example, search for **Neon Run** and try the album barcode `200000000001` in the metadata search.
- [Chat state](api.js) is saved in this browser. Downloads are available for 24 hours and chats expire after 14 days of inactivity. Uploaded covers count toward the browser's storage limit. [The tag writer](tagging.js) rebuilds the MP3 locally from the sample and saved choices.
- [The sample library](data/songs.json) includes **Neon Run**, **Glass Harbor** and **Citrus Tape**. The clips were synthesized for this demo using oscillators, noise and programmed percussion. The artwork is original, and the artists, releases, identifiers and view counts are fictional.
