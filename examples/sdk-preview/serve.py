from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path


class DemoHandler(SimpleHTTPRequestHandler):
    extensions_map = {
        **SimpleHTTPRequestHandler.extensions_map,
        ".mjs": "text/javascript",
        ".wasm": "application/wasm",
    }

    def send_head(self):
        del self.headers["If-Modified-Since"]
        return super().send_head()

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()


if __name__ == "__main__":
    root = Path(__file__).resolve().parents[2]
    handler = partial(DemoHandler, directory=root)
    entry = "/" if (root / "index.html").is_file() else "/examples/sdk-preview/index.html"
    with ThreadingHTTPServer(("127.0.0.1", 3031), handler) as server:
        print(f"http://127.0.0.1:3031{entry}", flush=True)
        server.serve_forever()
