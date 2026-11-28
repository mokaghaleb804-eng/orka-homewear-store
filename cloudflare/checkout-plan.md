# Cloudflare checkout migration

Keep Firebase Authentication and Firestore. Deploy a separate Cloudflare Worker for checkout; dashboard Pages ZIP uploads do not compile Pages Functions. Keep checkout disabled until staging passes.

Worker must verify Firebase ID tokens (issuer, audience, expiry, signature), enforce App Check and abuse limits, and use server-only Google credentials with least privilege. Adapt the existing checkout service to Firestore REST transactions or a verified compatible adapter; preserve quote expiry, idempotency, server catalog pricing and order ownership. Never expose credentials in Pages assets.

Use approved catalog sizes/prices and EGP 80 customer shipping; COD only. Verify carrier coverage, deployed Firestore rules, admin access, and mobile checkout. Test duplicate requests, invalid tokens, price tampering, and transaction conflicts before enabling. No DNS change until staging succeeds.
