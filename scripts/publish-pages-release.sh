#!/usr/bin/env bash
set -euo pipefail

pages_token=$(printf '%s' "${ORKA_PAGES_TOKEN:?Pages credential missing}" | tr -d '[:space:]')
printf '::add-mask::%s\n' "$pages_token"
project=orka-homewear-store
pages_api="https://api.cloudflare.com/client/v4/accounts/${CLOUDFLARE_ACCOUNT_ID:?missing account}/pages/projects/$project"
buyer_origin=https://orka-homewear-store-47h.pages.dev
pages_auth="Authorization: Bearer $pages_token"
metadata=$(curl -fsS --max-time 20 -H "$pages_auth" "$pages_api")
production_branch=$(jq -er '.result.production_branch | select(type=="string" and length>0)' <<< "$metadata")
previous_deployment=$(jq -er '.result.canonical_deployment | select(.environment=="production") | .id | select(type=="string" and length>0)' <<< "$metadata")
test "$production_branch" != checkout-qa
if [ "$#" -ne 0 ]; then
  printf '%s\n' "This script publishes Pages only and takes no arguments." >&2
  exit 2
fi

pages_attempted=false
rollback() {
  local status=$?
  if [ "$status" -ne 0 ] && [ "$pages_attempted" = true ]; then
    if curl -fsS --max-time 20 -X POST -H "$pages_auth" "$pages_api/deployments/$previous_deployment/rollback" -o /dev/null; then
      printf '%s\n' 'Restored the previous Pages deployment.'
    else
      printf '%s\n' '::error::Cloudflare did not confirm rollback of the Pages deployment.'
    fi
  fi
}
trap rollback EXIT

pages_attempted=true
CLOUDFLARE_API_TOKEN="$pages_token" npx --yes wrangler@4 pages deploy "$RUNNER_TEMP/orka-pages" \
  --project-name "$project" --branch "$production_branch"
for attempt in 1 2 3; do
  if curl -fsS --max-time 10 -D - -o /dev/null "$buyer_origin/orka-orders.html" |
      tr -d '\r' | grep -iFx 'location: https://orka-orders-admin.pages.dev/' &&
     node tests/checkout-qa/verify-pages-release.mjs cart; then
    printf '%s\n' "Live storefront: $buyer_origin" >> "$GITHUB_STEP_SUMMARY"
    exit 0
  fi
  if [ "$attempt" -lt 3 ]; then sleep 6; fi
done
exit 1
