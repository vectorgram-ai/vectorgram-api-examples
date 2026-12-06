"""Receive Vectorgram.ai webhooks, check the signature and download finished files.

Standard library only (plus requests for the download, from convert.py).

    export VECTORGRAM_API_KEY=vectorgram_sk_live_...
    export VECTORGRAM_WEBHOOK_SECRET=...      # returned once by POST /v1/webhooks
    python python/webhook_receiver.py         # listens on :8000

The endpoint must be reachable from the internet over a public address, for example behind
your web server or a tunnel during development.
"""
import hashlib
import hmac
import json
import os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

SECRET = os.environ["VECTORGRAM_WEBHOOK_SECRET"].encode()
SEEN_EVENTS = set()  # use your database in production: deliveries can repeat


def signature_is_valid(raw_body: bytes, header: str) -> bool:
    expected = "sha256=" + hmac.new(SECRET, raw_body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, header or "")


def handle(event):
    if event["event"] == "processing.completed":
        from convert import API, SESSION, check, download
        job_id = event["data"]["job_id"]
        job = check(SESSION.get(f"{API}/v1/jobs/{job_id}", timeout=30)).json()
        name = os.path.basename(job.get("file_name") or job_id).rsplit(".", 1)[0]
        target = f"{name}.{job.get('output_format', 'svg')}"
        download(job, target)
        print("saved", target, flush=True)
    elif event["event"] == "processing.failed":
        print("failed", event["data"]["job_id"], event["data"].get("error_code"))


class Receiver(BaseHTTPRequestHandler):
    def do_POST(self):
        raw = self.rfile.read(int(self.headers.get("Content-Length", 0)))
        if not signature_is_valid(raw, self.headers.get("X-Vectorgram-Signature")):
            self.send_response(401)
            self.end_headers()
            return
        # Answer quickly; a delivery without a 2xx answer is retried.
        self.send_response(204)
        self.end_headers()

        event = json.loads(raw)
        if event["id"] in SEEN_EVENTS:
            return
        SEEN_EVENTS.add(event["id"])
        handle(event)


if __name__ == "__main__":
    port = int(os.environ.get("PORT", 8000))
    print(f"listening on :{port}", flush=True)
    ThreadingHTTPServer(("", port), Receiver).serve_forever()
