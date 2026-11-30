#!/usr/bin/env python3
"""Copy the tracked storefront and its runtime assets into a Pages upload directory."""
from html import escape
import json
from pathlib import Path
import re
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


def publish_product_pages():
    storefront = (destination / "index.html").read_text(encoding="utf-8")
    catalog = json.loads(Path("config/catalog-launch-draft.json").read_text(encoding="utf-8"))["catalog"]
    origin = "https://www.orkahomewear.com"
    start = storefront.index('<div class="product-modal" id="productModal"')
    end = storefront.index("\n", start)
    detail = storefront[start:end]
    shared = (storefront[:start] + storefront[end:]).replace("<main>", "<main>\n<!-- product-detail -->", 1)
    shared = shared.replace("<head>", '<head><base href="/">', 1)
    # Remove the homepage hero media on detail pages. The shared catalog markup supplies the size guide.
    shared = re.sub(r'<section class="orka-signature-hero" id="home".*?</section>', "", shared, count=1, flags=re.S)

    sitemap_file = destination / "sitemap.xml"
    sitemap = sitemap_file.read_text(encoding="utf-8").replace("https://orkahomewear.com/", origin + "/")
    sitemap_entries = []
    for product_id, product in catalog.items():
        sku = product["sku"]
        name = product["name"]
        path = "products/" + sku.lower() + "/"
        url = origin + "/" + path
        product_source = re.search(r'^\{[^\n]*?(?:"id"|\bid):\s*' + re.escape(product_id) + r'\b[^\n]*', storefront, re.M)
        assert product_source, f"Missing storefront product: {sku}"
        image = re.search(r'''(?:\bimg|"img"):\s*['"]([^'"]+)''', product_source.group())[1]
        assert (destination / image).is_file(), f"Missing product image: {image}"
        title = escape(f"{name} | ORKA HOMEWEAR", quote=True)
        description = escape(f"{name} from ORKA Kids. Browse photos, sizes and prices. Order online and pay on delivery.", quote=True)
        preview = Path("images/share") / f"{sku.lower()}-{Path(image).stem}.jpg"
        has_preview = (destination / preview).is_file()
        image_url = escape(origin + "/" + (preview.as_posix() if has_preview else image), quote=True)
        markup = detail.replace('<button class="modal-close" onclick="closeProductDetails()" aria-label="إغلاق">×</button>', '')
        markup = markup.replace('<h2 id="detailName">اسم المنتج</h2>', f'<h1 id="detailName">{escape(name)}</h1>')
        markup = markup.replace('<img class="product-modal-image" id="detailImage" src="" alt="تفاصيل المنتج"',
                                f'<img class="product-modal-image" id="detailImage" src="/{escape(image, quote=True)}" alt="{escape(name, quote=True)}"')
        markup = markup.replace('<div class="product-modal-info">', '<div class="product-modal-info"><a class="product-back" href="/#shop">كل الموديلات</a>')
        markup = markup.replace('id="detailAdd" type="button"', 'id="detailAdd" type="button" disabled')
        markup = markup.replace('<p id="detailDesc"></p>', f'<p id="detailDesc">{description}</p>')
        minimum = min(product["priceEGPBySize"].values())
        markup = markup.replace('<div class="product-modal-price" id="detailPrice"></div>',
                                f'<div class="product-modal-price" id="detailPrice">From EGP {minimum}</div>')
        page = shared.replace("<body>", f'<body data-product-page="{product_id}" data-product-name="{escape(name, quote=True)}">', 1)
        page = page.replace("<!-- product-detail -->", markup, 1)
        page = re.sub(r"<title>[^<]+</title>", lambda _: f"<title>{title}</title>", page, count=1)
        page = re.sub(r'<meta name="description" content="[^"]*">', lambda _: f'<meta name="description" content="{description}">', page, count=1)
        page = re.sub(r'<link rel="canonical" href="[^"]*">', lambda _: f'<link rel="canonical" href="{url}">', page, count=1)
        for key, value in {"type": "product", "title": title, "description": description,
                           "url": url, "image": image_url, "image:alt": escape(name, quote=True)}.items():
            page = re.sub(rf'<meta property="og:{key}" content="[^"]*">', lambda _: f'<meta property="og:{key}" content="{value}">', page, count=1)
        if has_preview:
            image_metadata = (
                '<meta property="og:image:type" content="image/jpeg">\n'
                '<meta property="og:image:width" content="1200">\n'
                '<meta property="og:image:height" content="630">\n'
            )
            page = page.replace('<meta property="og:image:alt"', image_metadata + '<meta property="og:image:alt"', 1)
        page = re.sub(r'<meta name="twitter:image" content="[^"]*">', lambda _: f'<meta name="twitter:image" content="{image_url}">', page, count=1)
        output = destination / path / "index.html"
        output.parent.mkdir(parents=True, exist_ok=True)
        output.write_text(page, encoding="utf-8")
        sitemap_entries.append(f"  <url><loc>{url}</loc></url>\n")

    sitemap_file.write_text(sitemap.replace("</urlset>", "".join(sitemap_entries) + "</urlset>"), encoding="utf-8")


publish_product_pages()
