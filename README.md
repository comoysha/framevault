# FrameVault

FrameVault turns online video into a local visual reference library. Build a storyboard grid to scan a video and click a tile to seek. Capture a frame or cover, or export a segment-aligned MP4 from a supported on-demand HLS stream. Copy available YouTube transcripts and use Bilibili subtitle tools on supported videos. In the library, browse by grid or timeline, organize captures with folders and tags, and jump back to the source timestamp in one click.

## Quick start

Use these same two steps on each computer. You’ll need Node.js 22.12 or later, npm, Chrome or Chromium, and FFmpeg on your PATH for clip export.

1. **Start the local companion.** From the FrameVault checkout, run:

   ```sh
   npm ci
   npm --prefix web ci
   npm run build
   npm start
   ```

   Keep this process running and open [the local library](http://127.0.0.1:53320). On first start, the companion writes a pairing token to `data/.token`. If you set `FRAMEVAULT_TOKEN` in `.env`, use that value. See `.env.example` for configuration.

2. **Load and pair the extension.** Open `chrome://extensions`, enable Developer mode, and choose **Load unpacked**. Select the `extension/` directory in this checkout. In the FrameVault popup, choose **Settings**, enter the companion port (default `53320`) and pairing token, and save. Reload the video tab, then use **Capture frame**, **Capture cover**, or **Storyboard and clips** in the popup. Enter the same token in the library’s pairing controls to edit folders and tags.

## Custom Site Rules

In Extension Options, paste a JSON array into **Site rules JSON**, or import a JSON file. Save and reload the video page. Each rule requires a hostname and can include a name and CSS selectors for the player, title, and cover. Hostnames match the specified domain and its subdomains.

```json
[
  {
    "hostname": "video.example.com",
    "name": "Example Video",
    "videoSelector": "main video",
    "titleSelector": "main h1",
    "coverSelector": ".video-cover img"
  }
]
```

## Architecture

- `extension/` contains the Manifest V3 extension, site adapters, capture controls, and HLS uploader.
- `server/` contains the loopback companion. It accepts token-authenticated writes, stores metadata in SQLite, creates thumbnails with sharp, and assembles clips with FFmpeg. Source page links are stored as metadata and validated as HTTP or HTTPS URLs without credentials. Capture does not require the companion to resolve those links. The default media and database locations are under `data/`.
- `web/` contains the React library. The companion serves its production build from `web/dist` and exposes the library API on the same origin. Vite copies the browser and Apple touch icons from `web/public/` into the build.

## Verification

From the repository root, after installing the app dependencies:

```sh
npm --prefix tests/e2e ci
npm --prefix tests/e2e exec -- playwright install chromium
npm run build
npm test
FRAMEVAULT_EXTENSION_DIR="$PWD/extension" npm run test:e2e
```

The unit suite covers the companion and extension helpers, including FFmpeg ingest for MPEG-TS and fragmented MP4. The browser suite uses Chromium with the unpacked extension and a temporary companion library to check video seeking, frame capture, and library interactions. Use `npm run dev` to run the companion with server-side file watching.

If Chromium is installed separately, set `FRAMEVAULT_CHROMIUM_EXECUTABLE` to the executable path for Chromium or Chrome for Testing.

## License

MIT License — see [LICENSE](LICENSE).
