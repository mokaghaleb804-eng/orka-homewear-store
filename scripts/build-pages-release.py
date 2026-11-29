#!/usr/bin/env python3
"""Copy the tracked storefront and its runtime assets into a Pages upload directory."""
from pathlib import Path
from shutil import copy2
from subprocess import check_output
import sys

destination = Path(sys.argv[1])
documents = {
    "index.html", "privacy.html", "shipping.html", "returns.html",
    "_redirects", "orka-orders-sw.js", "orka-orders.webmanifest",
    "site.webmanifest", "robots.txt", "sitemap.xml",
}
checkout_modules = {
    "release-config.mjs", "storefront-checkout-form.mjs", "storefront-checkout.mjs",
    "secure-checkout-client.js", "worker-quote-client.mjs", "catalog-cart-adapter.mjs",
    "attempt-store.mjs", "order-reference.mjs",
}
media_types = {".jpg", ".jpeg", ".png", ".webp", ".svg", ".gif", ".mp4"}

for entry in check_output(["git", "ls-files", "-z"]).decode().split("\0"):
    if not entry:
        continue
    source = Path(entry)
    checkout_file = source.parent == Path("checkout") and source.name in checkout_modules
    media = (source.parent == Path(".") or source.parts[0] == "images") and source.suffix.lower() in media_types
    if source.as_posix() in documents or checkout_file or media:
        target = destination / source
        target.parent.mkdir(parents=True, exist_ok=True)
        copy2(source, target)

assert (destination / "index.html").is_file()
assert not (destination / "orka-orders.html").exists(), "The legacy dashboard must redirect"
for module in checkout_modules:
    assert (destination / "checkout" / module).is_file(), module
