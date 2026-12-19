# localGPT reference

[Get started](../README.md#connect-your-computer) · [Build the app](#build-and-install) · [Private chats](#private-chats-and-automatic-history) · [Code sandbox](#code-sandbox) · [Sharing](#share-server)

Run commands from the repository root unless a step says otherwise.

## Model server and optional services

Everything is optional except the model server. Services the gateway offers are set up for you; for a direct
connection, enter their URLs in Settings. Each one is off while its URL is empty.

| Service | Used for |
|---|---|
| Model server | chat (`/v1/chat/completions`, streaming), `/v1/models`, and `/props` when it's llama.cpp |
| Kokoro-FastAPI | read-aloud and Call mode voices (`/v1/audio/speech`); otherwise the phone's own voice |
| Whisper (speaches) | speech-to-text (`/audio/transcriptions`); otherwise the phone's recognizer |
| EmbeddingGemma (`server/embeddings`) | semantic search of past chats; otherwise keyword search |
| Browser agent (`server/browser-agent`) | the browse tool |
| Code sandbox (`server/code-runner`) | the `run_code` tool: Python and shell in a per-chat workspace |
| ComfyUI | image creation with Z-Image Turbo (`/prompt`, `/ws` for live previews, `/view`) |
| Linkup / Exa / Firecrawl | web search, with your API key |
| Share server (`server/share`) | public read-only links to chats, only when you share one |

- **llama-server**: start it with `--jinja` so the model can call tools. A vision model (with its mmproj) lets
  the app send photos and scanned PDF pages. Other servers don't report vision support, so the app lets you try.
- **Image creation**: the model calls a `generate_image` tool when you ask for a picture, or tap **Image** in the
  composer. ComfyUI needs the Z-Image Turbo files (`z_image_turbo_bf16`, `qwen_3_4b`, `ae`).
- **Speech to text**: *On device* uses the phone's speech recognizer. *Whisper* records audio and uploads it.
  The first Whisper request after the server starts can take about 30 s while the model loads.
- **API keys** are kept in the phone's secure storage, never in the chat database.
- **Sharing**: *Share chat* uploads a read-only copy of the chat (messages, images, sources; not document
  contents, thinking or memories) to your share server and gives you a link. Revoke the link before deleting the chat. If the server is offline during deletion, the link can stay public.
- **Reference past chats** and **Memory** are off on a new install. Turn them on in Settings.

## Background work

Ordinary Android operations use a shared foreground service for their full lifetime:
message saving and preparation, generation and tool calls, imports/PDF processing,
image preparation, audio transcription (including queued clips), sharing/revoking links,
manual browser sessions, history indexing, conversation titles, memory extraction,
and service connection checks.
Completion, errors and cancellation release each operation independently. Native
services keep a headless JS task active so React Native does not pause polling, retry,
and speech-detection timers when the activity loses focus. This task performs no
work itself and ends with the service. The service
shows a quiet notification with the current activity and holds a partial wake lock for
up to 30 minutes. No screen wake lock is needed for these operations.

Read-aloud holds playback protection across sentence synthesis and playback, enables
Expo Audio's lock-screen controls for sustained Android playback, and aborts pending
synthesis when stopped. Ordinary composer dictation uses microphone protection;
Whisper requests background recording notification permission. Calls start their
microphone foreground service before connecting and hold a bounded CPU wake lock.

A disconnected ComfyUI status poll follows the same prompt until its deadline instead
of cancelling or resubmitting it. Browser and code tools follow their existing server
jobs; result downloads retry bounded reads. Generation/tool-start requests are never
automatically replayed. Returning to the app does not regenerate a failed response;
partial output remains available for an explicit retry. Cancelled or unmounted
microphone/transcription sessions discard late results.

Rebuild the Android app to include the local services; Expo Go and older APKs cannot
provide this protection. Force-stopping the app, losing the network, Android service
limits, and microphone/audio interruptions by the OS can still interrupt work. Private
chat locking and cancellation remain in place; existing lifecycle regression tests
cover backgrounding, native picker exceptions, and private calls.

## Code sandbox

The model gets a `run_code` tool when Settings → Code has a URL. It runs Python in a Jupyter kernel per chat
(variables and files carry over between calls) or a bash command, in `server/code-runner`. The system prompt tells
the model to use it on its own for exact math, dates, statistics, data analysis, charts, reading or making files, and
checking code, and not for facts, opinions or writing. Files the user attached in the chat are copied into the
workspace first. The chat shows the code, live output, charts (`plt.show()`), and every file the run wrote as a
download card.

Run it on the computer next to the model server, and let the gateway expose it (`./install.sh --services code`):

```bash
cd server/code-runner && docker compose up -d --build
```

The container has numpy, pandas, scipy, scikit-learn, matplotlib, openpyxl, python-docx, reportlab and more, plus
node, ffmpeg and sqlite3. It has internet access (so `pip install` works) but can't reach the host's own services.
Limits: 6 GB of RAM and 4 CPUs (`MEM_LIMIT`, `CPUS`), 120 s per run by default (the model can ask for up to 600 s),
kernels stop after 30 minutes idle (files stay), workspaces are deleted after 14 days or with their chat.

## Share server

A Cloudflare Worker with an R2 bucket in `server/share`. It stores snapshots and renders them as pages at `/s/<id>`.
Deploy it with the [`cf` CLI](https://developers.cloudflare.com/cf/):

```bash
cd server/share && npm install
cf r2 buckets create-by-name local-gpt-shares
printf '{"SHARE_TOKEN":"%s"}' "$(openssl rand -hex 24)" > .secrets.json
cf deploy --secrets-file .secrets.json
```

Enter the Worker URL and the token in Settings → Sharing. They are not built into the app.

Run it locally with `npx vite` (token from `.dev.vars`: `SHARE_TOKEN=devtoken`).

## Private chats and automatic history

Private chats are available inside **Settings → Privacy**. Hold either **New chat** button
for two seconds to start a new private conversation without a fingerprint prompt. It sends
messages and streams replies using the same ChatFlow surface and agent/tool implementations
as regular chats, with an incognito dark theme. Browser, Python, web search, files, images,
message editing, retries, and both Call mode engines work through a private storage adapter.
Call transcripts stay encrypted in the private vault; leaving the app or locking the private
section ends a private call. New chats
save only their own session and do not unlock previous chats. Opening saved private chats
requires a fingerprint or Face ID, with no device passcode fallback.

Private chats use conversation context only from other private chats within an authenticated
private-space session. They can read saved memories when memory is enabled, but never create,
update or delete memories and never search regular conversations.
They are excluded from ordinary search, history retrieval, sharing and memory learning. Legacy
notes from early builds remain readable as private chats; their text is preserved. Legacy links
to regular chats or memories are ignored. Hold a compact list row for Rename/Delete; hold
the chat header to rename it. Individual deletion removes that chat and its private files.
Private attachments and tool outputs are kept outside the normal attachment directory and
removed by private deletion or hold-to-clear.

In **Private settings**, enable **hold-to-clear**. Holding Back for two seconds, even on the
locked screen, permanently erases the local encryption key and opens New Chat. When the whole
app is locked, hold its lock icon instead; the app stays locked. There is no confirmation or
undo. Clearing cannot erase server logs or copies outside this device.

With **Reference past chats** enabled (off by default), ordinary chats automatically receive relevant
excerpts from earlier ordinary conversations and uploaded transcripts before the first reply.
No manual linking or additional menu is needed. Keyword ranking and EmbeddingGemma cosine
search are fused; context is bounded, dated and labelled by speaker. The embedding service is
`server/embeddings`, reached through the gateway or at the URL set in Settings. Existing chats index incrementally;
new/edited text is searchable while vectors catch up. Outages fall back to local keyword search.
Edits/deletes invalidate indexed chunks. Private text/vectors never enter that ordinary index.

The same setting gives ordinary chats four chat tools: `search_past_chats`, `read_chat` (one chat's
messages, capped at about 12,000 characters, keeping its start and latest turns), `list_chats`
(most recent first, optional title filter), and `start_chat`, which opens a separate chat with a
message from the model and writes its reply in the background. A chat started that way can't
start another. Private chats get `search_past_chats` over other private chats only.

Embedding deployment and evaluation: [server/embeddings/README.md](../server/embeddings/README.md).
The private vault uses Expo Crypto (AES-GCM), SecureStore, and a separate encrypted-payload DB.

## Build and install

### Android

You need Node 22, the Android SDK, and a JDK 17 or newer. Android Studio's bundled JDK works.

```bash
npm install
```

```bash
export JAVA_HOME="/Applications/Android Studio.app/Contents/jbr/Contents/Home" ANDROID_HOME=~/Library/Android/sdk
```

```bash
npx expo prebuild --platform android && (cd android && ./gradlew assembleRelease -PreactNativeArchitectures=arm64-v8a)
```

Install on a phone connected over USB or wireless debugging:

```bash
adb install -r android/app/build/outputs/apk/release/app-release.apk
```

The local build uses the debug keystore. Use a dedicated release key before distributing an APK.

### iPhone

Use a Mac with Node 22, Xcode and CocoaPods. We tested with Xcode 27.2 on an iPhone 17 simulator. Start with the latest source from the main branch.

```bash
git clone https://github.com/yazinsai/localgpt.git
cd localgpt
```

To run on your own iPhone, connect it to the Mac and run these commands from the repository root.

```bash
npm install
npx expo prebuild --platform ios
open ios/localGPT.xcworkspace
```

In Xcode, select the localGPT target, choose your team under **Signing & Capabilities**, select your iPhone as the destination and click **Run**. If your team can’t use `app.localgpt.ios`, choose a unique bundle identifier.

For the simulator, run these commands instead.

```bash
npm install
npx expo run:ios
```

That builds a debug app and opens it in the iOS Simulator. To build a release simulator app without Metro:

```bash
npx expo prebuild --platform ios && (cd ios && pod install)
```

```bash
xcodebuild -workspace ios/localGPT.xcworkspace -scheme localGPT -configuration Release -sdk iphonesimulator -derivedDataPath builds/ios-derived build
```

Keep code signing on, even for the simulator: Xcode signs simulator builds locally without a team, and an unsigned
build can't use the Keychain, so saving a connection fails.

If `pod install` fails with `Unicode Normalization not appropriate for ASCII-8BIT`, run it with
`LANG=en_US.UTF-8`. `plugins/withSceneLifecycle.js` adopts the iOS scene life cycle, which iOS 27 requires at
launch.

Paste the pairing link, scan the gateway QR code in localGPT, or type the address. iOS asks once for **Local Network**
access the first time the app reaches a computer on your Wi-Fi; allow it, or the connection fails. Plain HTTP is
allowed at the system level so the app can reach your own servers, and the app still asks you to trust any plain
HTTP address outside Tailscale before it connects.

#### iOS limits

- **Background work**: Android's foreground service has no iOS equivalent. A reply, upload or import that is still
  running when you leave the app stops once iOS suspends the app. The partial reply stays in the chat for an
  explicit retry. Calls and read-aloud use iOS background audio instead.
- **Voice calls**: only the *Chat model* engine. *Speech to speech* needs the full-duplex audio module
  (`modules/realtime-audio`), which is Android-only, so the option is hidden.
- **No call notification**: the ongoing-call notification (`modules/call-notification`) is Android-only.
- **Sharing into localGPT** from other apps is Android-only. There is no iOS share extension.
- **App lock** uses Face ID (or Touch ID) with your passcode as fallback.

### Development

```bash
npx expo run:android
npx expo run:ios  # macOS only
```

```bash
npm test && npx tsc --noEmit && npx expo lint && python3 -m unittest server/gateway/test_gateway.py
```

The app installs as `app.localgpt.android` on Android or `app.localgpt.ios` on iPhone with the `localgpt://` scheme, so it sits beside other builds.
There is no EAS project in `app.json`; run `npx eas-cli init` to add your own if you build with EAS.

`npm install` runs `scripts/vendor-pdfjs.mjs`. That script generates `src/pdf/vendor/pdfjs.ts` (gitignored),
which holds pdf.js as strings for the hidden WebView that reads PDFs.

## Layout

- `src/app` – screens (Expo Router): `connect` (first run), new chat, `c/[id]`, `settings`, `call/[id]`
- `server/gateway` – the pairing gateway that `./install.sh` runs on your computer
- `src/lib` – logic with no UI: streaming client, agent/tool loop, SQLite + FTS5, search, context building,
  TTS queue, VAD, STT, attachment extraction. Most of it is unit-tested in `tests/`.
- `src/components` – chat, composer, drawer, call, attachments, and UI primitives
- `src/store` – zustand stores: settings and chat list, messages and live streams, toasts
