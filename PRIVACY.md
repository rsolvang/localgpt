# Privacy

localGPT has no accounts, analytics, ads or crash reporting. I don't run a server for it and don't receive any of your data.

**Where your data goes**

- **Your chats** stay on your phone and go to the model server you connect, through your gateway if you use one. Private chats stay out of search and memory, but your model server still receives them.
- **Your server address and keys** are kept in the iOS Keychain or Android secure storage and sent only to that server.
- **Optional services** you turn on, such as web search with Exa, Firecrawl or Linkup, receive the requests you send them under their own privacy policies.
- **Shared chats** upload a read-only copy to the share server you set up, only when you tap Share chat.
- **Citation icons** load from Google's favicon service, which sees the domain of each cited page.
- **Code and chart previews** load their libraries from the jsDelivr CDN.

**Permissions.** The microphone is used for dictation and calls, the camera to scan the pairing code and take photos, and the photo library only for images you pick or save.

**Deleting your data.** Delete chats in the app, or uninstall it to remove everything on your phone. Use `./install.sh revoke <id>` to unpair a phone from your gateway.

Questions: [open an issue](https://github.com/yazinsai/localgpt/issues/new).
