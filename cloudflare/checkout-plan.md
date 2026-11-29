# ORKA checkout on Cloudflare

Cloudflare Pages serves the storefront and the existing Worker handles checkout. Firebase Authentication supplies customer identity and Firestore stores orders. The Worker validates Firebase ID tokens and App Check attestations, rate limits by IP and UID, and signs a five-minute quote from the server catalog. Confirmation checks the quoted total and creates one document under `orders`. Retries with the same attempt can read the receipt after expiry. The existing admin panel reads those orders using its Firebase role.

## Enabling customer checkout

1. Register the storefront with Firebase App Check using a reCAPTCHA Enterprise web site key authorized for the storefront domain. Verify both Google and anonymous checkout sessions on that origin. Add the public site key to `checkout/release-config.mjs` for the release build.
2. Provision a random Worker secret `CHECKOUT_QUOTE_SECRET` with at least 32 bytes of entropy. The existing Firebase service account stays in Worker secrets. Set `CHECKOUT_LIVE_ENABLED` only after staging covers real App Check, confirmed delivery coverage, and the deployed admin/owner Firestore reads.
3. On a staging Worker with separate storage, exercise one COD order on mobile, verify its total and retry with the same attempt, and verify that it appears under the authorized admin account. The production worker staging workflow checks that customer routes return 503.
4. Publish the release build to Cloudflare Pages and verify the customer and admin views on the intended domain. Use the approved catalog and 80 EGP shipping tariff. Preparation takes 3–5 days before carrier transit.
