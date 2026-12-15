"""Synthetic fixtures only: never upload the user's chat database or logs."""
import argparse
import concurrent.futures
import json
import math
import statistics
import time
import urllib.request

parser = argparse.ArgumentParser()
parser.add_argument('--url', default='http://127.0.0.1:9300')
args = parser.parse_args()


def encode(texts, kind):
    prefix = 'task: search result | query: ' if kind == 'query' else 'title: none | text: '
    req = urllib.request.Request(args.url.rstrip('/') + '/v1/embeddings', json.dumps({
        'model': 'embeddinggemma-300M', 'input': [prefix + t for t in texts]
    }).encode(), {'Content-Type': 'application/json'})
    started = time.monotonic()
    with urllib.request.urlopen(req, timeout=20) as response:
        data = sorted(json.load(response)['data'], key=lambda row: row['index'])
    assert [row['index'] for row in data] == list(range(len(texts)))
    vectors = []
    for row in data:
        assert len(row['embedding']) == 768
        v = row['embedding'][:256]
        assert all(math.isfinite(n) for n in v)
        norm = math.sqrt(sum(n * n for n in v))
        assert norm > 0
        vectors.append([n / norm for n in v])
    return vectors, (time.monotonic() - started) * 1000


documents = [
    'I decided to pitch investors for our startup.',
    'The gardener waters roses every Tuesday.',
    'For the Lighthouse project I decided the deadline is Friday.',
    'I need some quiet time because work stress is affecting my sleep.',
    'The assistant suggested moving to Berlin but I decided to stay in Bahrain.',
]
vectors, _ = encode(documents, 'document')
fixtures = [
    ('How can I raise capital for my company?', 0),
    ('What did we decide about the lighthouse timeline?', 2),
    ('أنا متوتر من العمل ولا أستطيع النوم', 3),
    ('What did I decide about relocating?', 4),
    ('What is the boiling point of water?', None),
    ('Hi', None),
]
latencies = []
for question, expected in fixtures:
    [query], elapsed = encode([question], 'query')
    scores = [sum(a * b for a, b in zip(query, v)) for v in vectors]
    floor = max(0.42, max(scores) - 0.07)
    selected = [i for i in sorted(range(len(scores)), key=lambda i: -scores[i]) if scores[i] >= floor]
    assert selected == ([] if expected is None else [expected]), (question, scores, selected)
    latencies.append(elapsed)
    print(json.dumps({'query': question, 'selected': selected, 'cosines': [round(s, 3) for s in scores], 'ms': round(elapsed)}, ensure_ascii=False))

# Concurrent background indexing must not consume the query's entire 900ms network budget.
long_doc = 'Project tasks and plans. ' * 65
with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
    for _ in range(8):
        background = pool.submit(encode, [long_doc] * 4, 'document')
        _, elapsed = encode(['What is the lighthouse deadline?'], 'query')
        background.result()
        latencies.append(elapsed)
p95 = sorted(latencies)[math.ceil(len(latencies) * 0.95) - 1]
assert p95 < 900, f'Query p95 exceeds deadline: {p95:.0f}ms'
print(json.dumps({'fixtures_passed': len(fixtures), 'query_p50_ms': round(statistics.median(latencies)), 'query_p95_ms': round(p95)}))
