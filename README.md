<p align="center">
  <img src="assets/images/icon.png" width="80" alt="">
</p>

<h1 align="center">localGPT</h1>

<p align="center">
  <strong>Chat on iOS and Android. Run the model on your own computer.</strong>
</p>

<p align="center">
  <a href="https://testflight.apple.com/join/nF4tj2U8"><strong>Install on iPhone via TestFlight</strong></a> &nbsp; · &nbsp;
  <a href="https://github.com/yazinsai/localgpt/releases/latest/download/localGPT.apk"><strong>Download Android APK</strong></a> &nbsp; · &nbsp;
  <a href="https://github.com/yazinsai/localgpt/releases/latest/download/localGPT-server.zip"><strong>Download gateway</strong></a> &nbsp; · &nbsp;
  <a href="#connect-your-computer">Setup guide</a>
</p>

<p align="center">
  <img src="docs/images/connect.png" width="29%" alt="Connect your server by scanning a QR code or entering a server address">
  &nbsp;
  <img src="docs/images/iphone.png" width="29%" alt="New chat on iPhone with a local Qwen model selected">
  &nbsp;
  <img src="docs/images/chat.png" width="29%" alt="Qwen3 4B replies with a haiku about a computer humming at home">
</p>

I built localGPT because I wanted the ChatGPT experience on my phone with a model running on my own hardware.

If you already use **Ollama, llama.cpp, LM Studio, or vLLM**, you're ready to connect. Other OpenAI-compatible servers work too.

## Connect your computer

1. **Install localGPT on your phone.**

   - **iOS** · On your iPhone, [open the public beta invitation](https://testflight.apple.com/join/nF4tj2U8) and follow the steps to install TestFlight and localGPT. You can also [build from source with Xcode](docs/reference.md#iphone).
   - **Android** · [Download the signed APK](https://github.com/yazinsai/localgpt/releases/latest/download/localGPT.apk) for ARM64 phones running Android 7 or newer.

2. **On your computer**, start your model server and load a model. [Download the gateway](https://github.com/yazinsai/localgpt/releases/latest/download/localGPT-server.zip) and unzip it. Open a terminal in the extracted `localGPT` folder or the root of this repository.
3. **Run the installer** with Python 3.9 or newer and a POSIX shell.

   ```sh
   ./install.sh
   ```

   The installer finds your model server and asks how your phone will reach it. Choose Tailscale or your own HTTPS address for encryption. Plain HTTP on Wi-Fi exposes messages and credentials to anyone who can intercept the traffic.

4. **Open localGPT** and tap **Scan QR code**. Scan the code in your terminal, or tap **Paste pairing link**. If prompted, tap **Connect**. Choose a model and tap **Save and start chatting**.

Try asking *"Write a haiku about a computer humming at home."* That's the prompt in the screenshots above.

<details>
<summary><strong>Already have a server URL?</strong></summary>

Skip the gateway. Enter the address your phone can reach, such as `http://192.168.1.5:11434`, and an API key if required. A trailing `/v1` is fine. Tap **Connect** to see the available models.

Use **Settings → Connection** to test, change, or remove the connection. The app keeps the key in the iOS Keychain or Android secure storage and sends it only to that server.

</details>

<details>
<summary><strong>Need a new code or help reconnecting?</strong></summary>

Each code works once and expires after 10 minutes. Run `./install.sh pair` for a fresh code. After restarting your computer, start your model server and run `./install.sh start` to bring the gateway back online.

See the [gateway guide](server/gateway/README.md) for custom addresses, API keys, and device revocation.

</details>

## What you can do

- **Talk hands-free.** Dictate a question, listen to a reply, or start a voice call.
- **Work with files.** Summarize a PDF, ask about a photo with a vision model, or copy code from a streaming reply.
- **Find a conversation.** Organize chats in folders and search their full text. Memory and **Reference past chats** are off by default.
- **Keep a chat separate.** Hold **New chat** for two seconds. [Private chats](docs/reference.md#private-chats-and-automatic-history) stay out of regular search and memory learning. Your model server still receives the messages.

Both platforms use the same gateway. See [iOS limits](docs/reference.md#ios-limits) for background replies, voice calls and sharing.

You only need a model server to chat. You can [add optional services](docs/reference.md#model-server-and-optional-services) for web search, image generation, Python, and more. External services receive the requests you send them.

## Build and contribute

[Build the Android app](docs/reference.md#build-and-install) · [Build the iPhone app](docs/reference.md#iphone) · [Run the tests](docs/reference.md#development) · [Explore the source](docs/reference.md#layout)

Found a bug? [Open an issue](https://github.com/yazinsai/localgpt/issues/new) with your Android or iOS version, model server, and steps to reproduce it. Leave out keys, pairing links, and private messages. See [Privacy](PRIVACY.md) for where your data goes.

## License

[MIT](LICENSE). The bundled [Inter](licenses/Inter-OFL.txt) and [JetBrains Mono](licenses/JetBrainsMono-OFL.txt) fonts use the SIL Open Font License.
