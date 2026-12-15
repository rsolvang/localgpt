# localGPT gateway

A small server that lets the localGPT app (Android or iPhone) use the model already running on your computer. It pairs phones with
a single-use QR code, gives each phone its own revocable key, and forwards a fixed list of routes to your model
server. It is one Python file (`gateway.py`) with no dependencies beyond Python 3.9. The optional `qrcode`
package draws the QR code in the terminal. The installer uses an existing qrencode executable when available.

## Install

From the repository root, on the computer that runs the model:

```sh
./install.sh
```

It does four things:

1. Finds a model server on `127.0.0.1`: Ollama (11434), llama.cpp (8080 or 8081), LM Studio (1234) or vLLM (8000).
   It lists the server's models. Pass `--upstream URL` for another address. A trailing `/v1` is fine.
2. Asks how the phone reaches this computer:
   - **Tailscale** (recommended): listens on this machine's tailnet address. The traffic is encrypted by WireGuard.
   - **Wi-Fi / LAN**: plain HTTP on the selected LAN address. Anyone on that network can read the traffic, so it
     needs your explicit confirmation (`--trust-http`), and the app asks again before it connects.
   - **Your own HTTPS address**: listens on `127.0.0.1` only. Point your reverse proxy or tunnel at the port.
3. Offers optional services, all off unless you pick them (see below).
4. Starts the gateway in the background and shows a pairing QR code, a link to paste, and a code to type.

In the app, tap **Scan QR code**. You can also paste the link or type the address and code. The app tests the
connection and lists the models before it saves anything.

With an explicit HTTP address, the gateway listens on that address. Match the port using `--port`.
An advertised HTTPS address assumes a reverse proxy and keeps the listener on loopback.
Use `--bind` to override the listener. Five incorrect codes from one address pause pairing for that address for a minute.
Ten failed attempts across clients invalidate outstanding codes. Run `./install.sh pair` to get a new one.

Non-interactive examples:

```sh
./install.sh --network tailscale
./install.sh --upstream http://127.0.0.1:1234 --network lan --trust-http
LLM_KEY=sk-... ./install.sh --upstream http://127.0.0.1:8000 --upstream-key-env LLM_KEY --advertise https://gpt.example.com
./install.sh --network tailscale --services tts,code --yes
./install.sh --network tailscale --service-url tts=http://127.0.0.1:8880
```

Rerun `./install.sh` at any time to change the setup. Paired phones stay paired.

## Day to day

```sh
./install.sh pair            # new single-use code (10 minutes) for another phone
./install.sh devices         # paired phones and when each was last seen
./install.sh revoke <id>     # unpair a phone
./install.sh status | stop | start
```

Settings → Connection → Disconnect in the app also unpairs that phone.

## What the gateway exposes

Every request needs the phone's key (`Authorization: Bearer …`), except `GET /localgpt/health` and
`POST /localgpt/pair`. Any other path or method returns 404. The gateway is not a general proxy: each route
goes to one upstream fixed in the config.

| Route | Goes to |
|---|---|
| `GET /v1/models`, `POST /v1/chat/completions`, `GET /props` | the model server |
| `/svc/tts/v1/audio/{speech,voices}` | Kokoro, if enabled |
| `/svc/stt/v1/audio/transcriptions`, `/svc/stt/v1/models` | speaches, if enabled |
| `POST /svc/embeddings/v1/embeddings` | EmbeddingGemma, if enabled |
| `/svc/browser/...`, `/svc/code/...` | only the routes the app uses (see `SERVICES` in `gateway.py`) |
| `GET /localgpt/info`, `DELETE /localgpt/device` | the phone's view of the gateway; unpair itself |
| `/localgpt/admin/*` | `pair`, `devices`, `revoke`: loopback only, with the admin token from the config |

- Chat streams through as it is generated. If the phone stops a reply or loses the network, the gateway closes
  the upstream request, so the model stops generating.
- Upstream errors keep their status code and body, so the app shows the model server's own message.
- Your upstream API key is added by the gateway. The phone's key is never sent upstream.
- The browser's live view runs in a WebView, which can't send a bearer header with each request. Opening the
  view with the key sets a cookie that works only for that one browser run and that phone. It expires after an hour.

## Optional services

| Service | Port | How the installer starts it |
|---|---|---|
| `tts` voice synthesis (Kokoro-FastAPI) | 8880 | `docker run ghcr.io/remsky/kokoro-fastapi-cpu` |
| `stt` transcription (speaches) | 9000 | `docker run ghcr.io/speaches-ai/speaches:latest-cpu` |
| `embeddings` past-chat search | 9300 | `docker compose` in `server/embeddings` (you download the model first) |
| `browser` browser agent | 9100 | `docker compose` in `server/browser-agent` |
| `code` code sandbox | 9200 | `docker compose` in `server/code-runner` |

If a service already answers on its port, the installer uses it and starts nothing. Before it pulls an image
or builds one, it says roughly how much it will download and asks first (`--yes` agrees in advance). It never
fetches separate model weights during setup. Some container images include models.
The included launch commands bind services to loopback. If you already run a service, check its network settings
before enabling it. The gateway cannot restrict direct access to a separately exposed port. In the app, a service your gateway doesn't offer stays off in Settings.

## Files

`~/.localgpt-gateway/` (or `$LOCALGPT_HOME`), mode 0700:

- `config.json` (0600): upstream address and API key, services, phone address, admin token.
- `devices.json` (0600): paired phones. It stores only a SHA-256 of each phone's key.
- `gateway.log`, `gateway.pid`, and `venv/`, which holds the optional `qrcode` package.

On the phone, the key is kept in SecureStore (Android Keystore or the iOS Keychain) and is only sent to the gateway's address.

## Tests

```sh
python3 -m unittest server/gateway/test_gateway.py
```

They run the gateway against a mock OpenAI-compatible server. They cover pairing, replayed and expired codes,
guessing, auth, revocation, streaming, error passthrough, cancellation, route allowlisting, the browser view
cookie, and upstream detection.

## Limitations

- The gateway runs as a background process. It doesn't start again after a reboot; run `./install.sh start`, or
  add `gateway.py serve` to launchd or systemd yourself.
- Plain HTTP on Wi-Fi is not encrypted. Prefer Tailscale or HTTPS. The gateway doesn't terminate TLS itself.
- Image generation (ComfyUI) and speech-to-speech calls use WebSockets. The gateway doesn't proxy them; set
  their URLs in the app's Settings if you run them.
- Pairing codes live in the gateway's memory, so restarting the gateway cancels codes that haven't been used.
- The installer's container images and tags come from their projects and can change. Depending on its version,
  speaches may download the Whisper model picked in the app on first use. The default large-v3-turbo is about 1.6 GB.
