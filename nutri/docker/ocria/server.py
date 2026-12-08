import json
import os
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from liteparse import LiteParse

MAX_UPLOAD_BYTES = 10 * 1024 * 1024
IMAGE_SUFFIXES = {
    "image/jpeg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
    "image/tiff": ".tiff",
}
parser = LiteParse(ocr_backend="ocria-nano")
parse_lock = threading.Lock()


def validate_upload(content_type, content_length):
    try:
        size = int(content_length)
    except (TypeError, ValueError):
        return 400, None
    if size <= 0:
        return 400, None
    if size > MAX_UPLOAD_BYTES:
        return 413, None
    suffix = IMAGE_SUFFIXES.get(content_type)
    if not suffix:
        return 415, None
    return 200, (size, suffix)


class Handler(BaseHTTPRequestHandler):
    def respond(self, status, payload, content_type="application/json"):
        body = payload if isinstance(payload, bytes) else payload.encode()
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path == "/healthz":
            self.respond(200, "ok", "text/plain; charset=utf-8")
        else:
            self.respond(404, json.dumps({"error": "not_found"}))

    def do_POST(self):
        if self.path != "/ocr":
            self.respond(404, json.dumps({"error": "not_found"}))
            return

        status, upload_info = validate_upload(
            self.headers.get_content_type(), self.headers.get("Content-Length")
        )
        if status != 200:
            error = {
                400: "invalid_content_length",
                413: "invalid_image_size",
                415: "unsupported_image_type",
            }[status]
            self.respond(status, json.dumps({"error": error}))
            return
        size, suffix = upload_info

        path = None
        try:
            image = self.rfile.read(size)
            if len(image) != size:
                self.respond(400, json.dumps({"error": "incomplete_upload"}))
                return
            with tempfile.NamedTemporaryFile(dir="/tmp", suffix=suffix, delete=False) as upload:
                upload.write(image)
                path = upload.name
            # ponytail: serialize model calls until LiteParse documents thread safety.
            with parse_lock:
                text = parser.parse(path).text
            self.respond(200, json.dumps({"text": text}, ensure_ascii=False))
        except Exception:
            self.respond(500, json.dumps({"error": "ocr_failed"}))
        finally:
            if path:
                try:
                    os.unlink(path)
                except OSError:
                    pass

    def log_message(self, *_):
        return


if __name__ == "__main__":
    ThreadingHTTPServer(("0.0.0.0", 8000), Handler).serve_forever()
