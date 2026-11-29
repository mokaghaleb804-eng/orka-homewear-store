#!/usr/bin/env python3
"""Package the admin app's own HTML and assets for Cloudflare Pages."""
import json
from pathlib import Path
import re
from shutil import copy2
import subprocess
import sys

output = Path(sys.argv[1])
output.mkdir(parents=True, exist_ok=True)
html = Path("orka-orders.html").read_text(encoding="utf-8")
html = html.replace('<p class="small">هذه نسخة تجريبية منفصلة؛ لا تغيّر الموقع الرئيسي.</p>', '')
match = re.search(r'<script type="module">(.*?)</script>', html, re.S)
assert match, "Admin module missing"
subprocess.run(["node", "--input-type=module", "--check"], input=match.group(1), text=True, check=True)
assert "a.data().role!=='admin'" in html, "Firebase admin role check missing"
assert "data-fulfillment" in html and "deliver: {status:'delivered'" in html, "Delivery button missing"
assert "runTransaction" not in html, "Fulfillment should use the authenticated order service"
(output / "index.html").write_text(html, encoding="utf-8")

manifest = json.loads(Path("orka-orders.webmanifest").read_text(encoding="utf-8"))
manifest.update(id="./", start_url="./")
(output / "orka-orders.webmanifest").write_text(json.dumps(manifest, ensure_ascii=False), encoding="utf-8")

source = Path("orka-orders-sw.js").read_text(encoding="utf-8")
fragment = "const isAppFile = APP_FILES.some"
assert fragment in source
worker = source.replace(fragment, "const isAppFile = url.pathname === new URL(self.registration.scope).pathname || APP_FILES.some")
(output / "orka-orders-sw.js").write_text(worker, encoding="utf-8")
for name in ("orka-orders-icon.svg", "orders/_headers", "orders/_redirects"):
    source = Path(name)
    copy2(source, output / source.name)

reference = Path("checkout/order-reference.mjs")
(output / reference.parent).mkdir(parents=True, exist_ok=True)
copy2(reference, output / reference)
