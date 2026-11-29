#!/usr/bin/env bash
set -euo pipefail

pages_token=$(printf '%s' "${ORKA_PAGES_TOKEN:?Pages credential missing}" | tr -d '[:space:]')
printf '::add-mask::%s\n' "$pages_token"
project=orka-homewear-store
pages_api="https://api.cloudflare.com/client/v4/accounts/${CLOUDFLARE_ACCOUNT_ID:?missing account}/pages/projects/$project"
worker_base=https://orka-checkout.ghalb-38.workers.dev
buyer_origin=https://orka-homewear-store-47h.pages.dev
pages_auth="Authorization: Bearer $pages_token"
metadata=$(curl -fsS --max-time 20 -H "$pages_auth" "$pages_api")
production_branch=$(jq -er '.result.production_branch | select(type=="string" and length>0)' <<< "$metadata")
previous_deployment=$(jq -er '.result.canonical_deployment | select(.environment=="production") | .id | select(type=="string" and length>0)' <<< "$metadata")
previous_live=$(curl -fsS --max-time 20 "$worker_base/health/firebase" | jq -r 'select(.firebaseConnected) | .checkoutEnabled | select(type=="boolean")')
test "$previous_live" = true || test "$previous_live" = false
test "$production_branch" != checkout-qa

deploy_worker() {
  (cd cloudflare && CLOUDFLARE_API_TOKEN="${ORKA_WORKER_TOKEN:?Worker credential missing}" \
    npx --yes wrangler@4 deploy --config wrangler.toml --var "CHECKOUT_LIVE_ENABLED:$1")
}

worker_changed=false
pages_attempted=false
rollback() {
  local status=$?
  [ "$status" -eq 0 ] && return
  set +e
  if [ "$pages_attempted" = true ]; then
    if curl -fsS --max-time 20 -X POST -H "$pages_auth" "$pages_api/deployments/$previous_deployment/rollback" -o /dev/null; then
      printf '%s\n' 'Restored the previous Pages deployment.'
    else
      printf '%s\n' '::error::Cloudflare did not confirm rollback of the Pages deployment.'
    fi
  fi
  if [ "$worker_changed" = true ] && [ "$previous_live" = false ]; then
    deploy_worker false || printf '%s\n' '::error::The previous Worker checkout setting could not be restored.'
  fi
}
trap rollback EXIT

browser_check=production
if [ "${1:-}" = --pages-only ]; then
  test "$previous_live" = true
  browser_check=official
else
  worker_changed=true
  deploy_worker true
fi
curl -fsS --max-time 15 --retry 5 --retry-all-errors "$worker_base/health/firebase" |
  jq -e '.firebaseConnected and .checkoutEnabled'
# Customer order writes must still require a valid identity on the live service.
unauthenticated=$(curl -sS --max-time 15 -o /dev/null -w '%{http_code}' -X POST \
  -H "Origin: $buyer_origin" -H 'Content-Type: application/json' "$worker_base/orders")
test "$unauthenticated" = 401
pages_attempted=true
CLOUDFLARE_API_TOKEN="$pages_token" npx --yes wrangler@4 pages deploy "$RUNNER_TEMP/orka-pages" \
  --project-name "$project" --branch "$production_branch"
for attempt in 1 2 3; do
  if curl -fsS --max-time 10 -D - -o /dev/null "$buyer_origin/orka-orders.html" |
      tr -d '\r' | grep -iFx 'location: https://orka-orders-admin.pages.dev/' &&
     node tests/checkout-qa/verify-pages-release.mjs "$browser_check"; then
    printf '%s\n' "Live storefront: $buyer_origin" >> "$GITHUB_STEP_SUMMARY"
    exit 0
  fi
  if [ "$attempt" -lt 3 ]; then sleep 6; fi
done
exit 1
