#!/usr/bin/env bash
# Convert one image to SVG with the Vectorgram.ai API, using curl and jq.
#
#   export VECTORGRAM_API_KEY=vectorgram_sk_live_...
#   ./curl/convert.sh logo.png            # → logo.svg
#   ./curl/convert.sh photo.jpg pdf       # → photo.pdf (EPS and PDF from the Pro plan)
#
# Needs: curl, jq.
set -euo pipefail

API="${VECTORGRAM_API_BASE:-https://api.vectorgram.ai}"
KEY="${VECTORGRAM_API_KEY:?set VECTORGRAM_API_KEY}"
INPUT="${1:?usage: convert.sh IMAGE [svg|eps|pdf]}"
FORMAT="${2:-svg}"
OUTPUT="${INPUT%.*}.${FORMAT}"

# A fresh key per conversion: resending this request after a network error returns the same job.
IDEMPOTENCY_KEY="$(cat /proc/sys/kernel/random/uuid 2>/dev/null || uuidgen)"

# 1. Submit. The answer is 202 with a queued job. 429 and 503 mean "busy": wait and send the
#    same request again (same Idempotency-Key, so it can never convert twice).
headers="$(mktemp)"; trap 'rm -f "$headers"' EXIT
for attempt in $(seq 1 10); do
  job="$(curl -sS -D "$headers" -w '\n%{http_code}' -X POST "$API/v1/vectorize" \
    -H "Authorization: Bearer $KEY" \
    -H "Idempotency-Key: $IDEMPOTENCY_KEY" \
    -F "file=@$INPUT" \
    -F "output_format=$FORMAT")"
  status="${job##*$'\n'}"; job="${job%$'\n'*}"
  case "$status" in
    2??) break ;;
    429|503)
      delay="$(awk 'tolower($1)=="retry-after:" {print $2+0}' "$headers")"
      echo "busy ($(jq -r .error.code <<<"$job")), retrying in ${delay:-5}s" >&2
      sleep "${delay:-5}" ;;
    *) echo "HTTP $status: $job" >&2; exit 1 ;;
  esac
done
[[ "$status" == 2?? ]] || { echo "the API stayed busy, try again later" >&2; exit 1; }
id="$(jq -r .id <<<"$job")"
echo "submitted $id"

# 2. Poll until the job is finished.
while :; do
  status="$(jq -r .status <<<"$job")"
  case "$status" in
    completed) break ;;
    failed|canceled|expired)
      echo "conversion $status: $(jq -r '.error_code // "unknown"' <<<"$job")" >&2
      exit 1 ;;
  esac
  sleep 2
  job="$(curl -sS --fail-with-body "$API/v1/jobs/$id" -H "Authorization: Bearer $KEY")"
done

# 3. Download. download_url is a path on the API host.
curl -sS --fail-with-body "$API$(jq -r .download_url <<<"$job")" \
  -H "Authorization: Bearer $KEY" \
  -o "$OUTPUT"
echo "saved $OUTPUT"
