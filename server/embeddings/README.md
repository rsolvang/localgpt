# Automatic conversation retrieval service

The app uses local SQLite chunks/FTS and a dedicated CPU EmbeddingGemma process. It sends
eligible text to the same trusted server host as chat, not an external embedding provider.
The service doesn't persist documents or vectors. Public vectors stay in `chat.db`; private
vectors exist only in the unlocked private screen's memory.

## Deployment

`compose.yaml` pins the tested llama.cpp image digest and uses the model's default pooling.
Download the original text-only EmbeddingGemma-300M GGUF, verify it, then start:

```sh
mkdir -p models
curl -fL https://huggingface.co/ggml-org/embeddinggemma-300M-GGUF/resolve/main/embeddinggemma-300M-Q8_0.gguf -o models/embeddinggemma-300M-Q8_0.gguf
sha256sum models/embeddinggemma-300M-Q8_0.gguf
# Expected: b5ce9d77a3fc4b3b39ccb5643c36777911cc4eb46a66962eadfa3f5f60490d63
docker compose up -d
```

Docker binds localhost only. The gateway exposes it to paired phones when you enable it
(`./install.sh --services embeddings`); with a direct connection, enter its URL under Settings →
Behavior → Reference past chats. CPU allocation is four cores and the container memory limit is 3 GiB.

Changing model weights, retrieval prefixes, output dimensions or quantization requires a new
embedding key in `chatEmbeddings.ts`. Old vectors cannot be mixed with the new space.
Responses must contain one finite 768D vector per input with valid indices; the client truncates
to 256D and re-normalizes, following the model's Matryoshka support. Queries use
`task: search result | query:`; documents use `title: none | text:`.

## Retrieval behavior

Public backfill runs incrementally, with resumable source markers. Chunks cap at 1,600 characters
and 1,800 UTF-8 bytes with overlap, leaving tokenizer headroom. Embeddings are computed in
batches of four to leave capacity for interactive queries. Queries have a 900ms network deadline;
offline services are bypassed for 30 seconds. Existing FTS remains available during backfill.
New native builds include Expo's bundled `sqlite-vec`; cosine ranking runs in native SQLite
and returns only the best candidates to JavaScript. Older binaries and web builds retain a
fallback that pages 256 vectors at a time and yields between pages. Regenerate the Android
project with Expo prebuild before the next APK build so the config plugin takes effect.

Ranking combines independent keyword and semantic candidates using reciprocal rank fusion,
with a modest user-speaker preference and diversity penalty. Initial measured 256D cosine floor
is 0.42, with candidates within 0.07 of the best semantic match. At most six excerpts and two
per chat are selected. Overlapping chunks are collapsed. Context caps at 1,500 estimated tokens
and 12% of the model window, reduced further for the current request and system prompt.
These are measured defaults, not a claim of exact ChatGPT behavior or perfect recall.

Message/attachment edits and deletion remove chunks and vectors via SQLite triggers. Late
embedding writes are guarded by source identity/text and cannot recreate deleted rows. Results
are revalidated after network retrieval. Recall blocks enter requests only and are not indexed
as messages or automatically converted to new memories. Ordinary recall never opens private
storage. Private chat automatic retrieval uses a separate session-only cache and biometric gate.

Run the synthetic paraphrase/multilingual/no-match and contention checks with:

```sh
python3 scripts/evaluate-chat-recall.py --url http://127.0.0.1:9300
```

Research and sources: [automatic-chat-context-research.md](../../docs/automatic-chat-context-research.md).
