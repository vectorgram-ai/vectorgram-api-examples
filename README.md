# Vectorgram.ai API examples

Working examples for the [Vectorgram.ai](https://vectorgram.ai) REST API, which converts
raster images (PNG, JPEG, WebP, BMP) into vector files: **SVG**, from the Pro plan also
**EPS** and **PDF** with optional mesh gradients, and, in beta, cutting files: **DXF** and
**SVG for laser** (see [Cutting files](#cutting-files-dxf-and-svg-for-laser-beta)).

Each example is a single file with no SDK: plain HTTP calls you can copy into your own code.

| Language | Example | Run |
|---|---|---|
| curl / Bash | [`curl/convert.sh`](curl/convert.sh) | `./curl/convert.sh logo.png` |
| Python | [`python/convert.py`](python/convert.py) | `python python/convert.py logo.png` |
| Python, whole folder | [`python/convert_folder.py`](python/convert_folder.py) | `python python/convert_folder.py ./images` |
| Python, webhook receiver | [`python/webhook_receiver.py`](python/webhook_receiver.py) | `python python/webhook_receiver.py` |
| Node.js 18+ | [`node/convert.mjs`](node/convert.mjs) | `node node/convert.mjs logo.png` |
| Node.js, whole folder | [`node/convert-folder.mjs`](node/convert-folder.mjs) | `node node/convert-folder.mjs ./images` |
| Node.js, webhook receiver | [`node/webhook-receiver.mjs`](node/webhook-receiver.mjs) | `node node/webhook-receiver.mjs` |
| PHP 8 | [`php/convert.php`](php/convert.php) | `php php/convert.php logo.png` |
| Go 1.21+ | [`go/main.go`](go/main.go) | `cd go && go run . ../logo.png` |
| Ruby 3 | [`ruby/convert.rb`](ruby/convert.rb) | `ruby ruby/convert.rb logo.png` |
| Java 17+ | [`java/Convert.java`](java/Convert.java) | `java java/Convert.java logo.png` |
| C# / .NET 8 | [`csharp/Program.cs`](csharp/Program.cs) | `cd csharp && dotnet run -- ../logo.png` |
| Postman | [`postman/vectorgram-ai-api.postman_collection.json`](postman/vectorgram-ai-api.postman_collection.json) | import into Postman |

Every example reads the key from the `VECTORGRAM_API_KEY` environment variable:

```bash
export VECTORGRAM_API_KEY=vectorgram_sk_live_...
```

Full reference: <https://vectorgram.ai/api-docs> · OpenAPI document: <https://vectorgram.ai/openapi.json>

## How a conversion works

The API is asynchronous. A conversion is three calls to `https://api.vectorgram.ai`:

1. **Submit.** `POST /v1/vectorize` with the image as multipart form data. The answer is
   `202 Accepted` and a job with `status: "queued"`.
2. **Wait.** `GET /v1/jobs/{id}` until `status` is `completed` (or `failed`). The status goes
   `queued` → `processing` → `completed`. Instead of polling you can register a
   [webhook](#webhooks).
3. **Download.** `GET /v1/jobs/{id}/download` returns the file. A completed job also carries this
   path in `download_url` (relative to the API host).

```bash
# 1. submit
curl -X POST https://api.vectorgram.ai/v1/vectorize \
  -H "Authorization: Bearer $VECTORGRAM_API_KEY" \
  -H "Idempotency-Key: $(uuidgen)" \
  -F "file=@logo.png"
# → 202 {"id":"job_...","status":"queued", ...}

# 2. check
curl https://api.vectorgram.ai/v1/jobs/JOB_ID \
  -H "Authorization: Bearer $VECTORGRAM_API_KEY"
# → {"id":"job_...","status":"completed","download_url":"/v1/jobs/job_.../download", ...}

# 3. download
curl https://api.vectorgram.ai/v1/jobs/JOB_ID/download \
  -H "Authorization: Bearer $VECTORGRAM_API_KEY" \
  -o logo.svg
```

## Getting an API key

The API is included from the **Pro** plan. Create a key in your account at
<https://vectorgram.ai>. Keys start with `vectorgram_sk_live_`, so a key left in an old `.env`
file can be recognised without trying it.

Calls draw on the plan's monthly API allowance: Pro 300, Studio 1,000, Agency 5,000 conversions a
month. There is no overage: when the allowance is used up, calls answer `402 quota_exhausted`
with the reset date. `GET /v1/account` shows what is left. To see the result on your own image
before subscribing, use the preview on the [home page](https://vectorgram.ai).

## Conversion options

Send these as extra multipart fields next to `file`. All are optional.

| Field | Values | What it does |
|---|---|---|
| `output_format` | `svg` (default), `eps`, `pdf`, `dxf`, `cut-svg` | EPS and PDF are included from Pro and are real vector files. `dxf` and `cut-svg` (SVG for laser) are cutting files, in beta: see [Cutting files](#cutting-files-dxf-and-svg-for-laser-beta) |
| `mesh` | `true`, `false` (default) | With `eps` or `pdf`: smooth colour transitions as a gradient mesh, editable in Adobe Illustrator. Counted against the plan's monthly mesh allowance |
| `trace_style` | `fill` (default), `centerline` | `centerline` draws one stroke along the middle of each line, for plotters, laser engravers, CNC and vinyl cutters. Not with EPS or PDF; with `dxf` or `cut-svg` each stroke becomes one cut line |
| `picture_type` | `regular` (default), `drawing` | `drawing` is for plans, technical drawings, schematics, line art, black pencil sketches and their scans: clean, even black lines on white |
| `geometry` | `stacked` (default), `flat` | `flat` makes every visible area one shape with nothing underneath (real holes in letters, no ink under ink) |
| `gradients` | `smooth` (default), `stepped`, `auto` | `stepped` and `auto` give flat fills |
| `retention` | `none`, `24h` (default), `3d`, `7d`, `10d` | How long the result is kept. `none` deletes it after the first download. Clamped to the plan's maximum |
| `batch_id` | any string, up to 128 characters | Your own grouping key. One request per image; Pro allows 30 files per batch, Studio 50, Agency 100 |
| `folder_name` | any string, up to 128 characters | Dashboard folder name for the batch; needs `batch_id` |

Example: a PDF with mesh gradients, kept for three days.

```bash
curl -X POST https://api.vectorgram.ai/v1/vectorize \
  -H "Authorization: Bearer $VECTORGRAM_API_KEY" \
  -F "file=@illustration.png" \
  -F "output_format=pdf" \
  -F "mesh=true" \
  -F "retention=3d"
```

Combinations the API refuses with `400 export_incompatible`: `trace_style=centerline` with EPS or
PDF.

## Cutting files: DXF and SVG for laser (beta)

Two output formats give cut lines instead of a picture: no fills, in millimeters or inches, each
edge between two colors cut once. They are in beta and included with every plan that has the API;
a cutting job counts like any other conversion.

- `output_format=dxf`: cut lines for CAD and CAM programs, CNC routers, plasma and waterjet
  cutters, one layer per color. Downloads as `<name>.dxf` (`application/dxf`).
- `output_format=cut-svg` (SVG for laser): hairline cut lines for laser cutters and engravers such
  as Glowforge, xTool and LightBurn, colored by area. Downloads as `<name>_cut.svg`
  (`image/svg+xml`).

These fields are read only with `dxf` or `cut-svg`:

| Field | Values | What it does |
|---|---|---|
| `cut_contours` | `silhouette`, `boundaries` | What to cut. `silhouette`: one cut around the whole drawing, openings inside skipped. `boundaries`: every edge between two colors, once. **Required** with `trace_style=fill` (the default); ignored with `centerline`, where each stroke is one cut line |
| `dxf_profile` | `compatible` (default), `arcs`, `curves` | DXF only. `compatible`: DXF R12, curves as short lines, the widest support (plasma, older CAM). `arcs`: DXF 2000, curves as arcs, no splines (CNC, plasma and waterjet G2/G3, CAM such as SheetCam). `curves`: DXF 2000, curves exact as splines, one object per contour (offset and pocket tools) |
| `dxf_tolerance` | mm, above 0 up to 100 (default 0.05) | How closely the curves follow the drawing |
| `dxf_width` | mm, above 0 up to 10000 | Width of the cut lines themselves, without margins; the height keeps the proportions |
| `dxf_height` | mm, above 0 up to 10000 | Height of the cut lines; the width keeps the proportions. With `dxf_width` too, the drawing fits inside both, never stretched |
| `dxf_units` | `mm` (default), `in` | The unit written in the file. Sizes and precision in the request are always mm (8 in = `dxf_width=203.2`). DXF R12 (`compatible`) does not record the unit: choose it when you import the file |

Without a size, one image pixel is 1/96 inch (about 0.265 mm). The job echoes `output_format`
and the cutting fields you sent.

Example: a DXF with every edge between colors cut once, curves as arcs, 200 mm wide.

```bash
curl -X POST https://api.vectorgram.ai/v1/vectorize \
  -H "Authorization: Bearer $VECTORGRAM_API_KEY" \
  -H "Idempotency-Key: $(uuidgen)" \
  -F "file=@part.png" \
  -F "output_format=dxf" \
  -F "cut_contours=boundaries" \
  -F "dxf_profile=arcs" \
  -F "dxf_width=200"
```

For SVG for laser, send `output_format=cut-svg` and leave out `dxf_profile`. Every example in this
repository takes the format as an argument, for instance `./curl/convert.sh part.png dxf 200` or
`python python/convert.py sign.png cut-svg --cut silhouette --width 300`.

| Status | Code | When |
|---|---|---|
| `400` | `cut_contours_required` | `dxf` or `cut-svg` with a fill trace and no `cut_contours` |
| `400` | `invalid_argument` | A cutting field with an unknown value or a number out of range |
| `402` | `output_format_not_included` | The account has no plan (`details.next_plan` names the plan to choose) |

If a file doesn't open or cut as expected, write to info@vectorgram.ai with the job id.

## Input limits

- Formats: PNG, JPEG, WebP, BMP. The format is read from the file content, not the name.
- Size: up to 50 MB per file.
- Resolution: up to 5 megapixels on Pro and above. A larger image is refused at upload with
  `402 megapixels_exceeded`, and no conversion is spent. Scale it down first.

## Retries and idempotency

Send an `Idempotency-Key` header (any unique string, a UUID is fine) with every submit. If the
network drops and you send the same request again with the same key, you get the first job back
instead of a second conversion. The same key with a different file or settings answers
`409 idempotency_key_reuse`.

Answers worth retrying:

| Status | Code | What to do |
|---|---|---|
| `429` | `too_many_active_jobs` | Wait until one of your running jobs finishes, then submit again |
| `503` | `queue_full` | Wait the number of seconds in the `Retry-After` header |
| `503` | `storage_full` | Retry later |
| `409` | `request_in_progress` | The same `Idempotency-Key` is still in flight; retry shortly |
| `500` | `internal_error` | Something broke on our side. Retry after a pause; if it keeps failing, write to info@vectorgram.ai and quote `details.request_id` |
| `502`, `504` | (no JSON body) | The connection broke on the way. Retry after a pause; a submit is safe to repeat with the same `Idempotency-Key` |

Downloading a result is safe to repeat until the job's `expires_at`, so a download that fails
with any of the answers above can simply be tried again.

All other errors are final. Errors are JSON in one shape; read `code`, not `message`:

```json
{ "error": { "code": "quota_exhausted", "message": "...", "details": { } } }
```

The full list of codes is in the [reference](https://vectorgram.ai/api-docs).

## Batches

To convert many files at once, give them one `batch_id`. A batch holds up to your plan's batch
limit of files (`batch_limit` in `GET /v1/account`). The folder examples
in [`python/convert_folder.py`](python/convert_folder.py) and
[`node/convert-folder.mjs`](node/convert-folder.mjs) do exactly this: they read the limit, submit
a batch, wait for it, download every result and go on to the next batch.

## Webhooks

Large images can take minutes. Instead of polling, register an endpoint once:

```bash
curl -X POST https://api.vectorgram.ai/v1/webhooks \
  -H "Authorization: Bearer $VECTORGRAM_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{"url":"https://example.com/vectorgram-ai-webhook","events":["processing.completed","processing.failed"]}'
# → {"id":"...","secret":"..."}   the secret is shown only once
```

Events: `processing.started`, `processing.completed`, `processing.failed`. Each delivery is a
`POST` with a JSON body:

```json
{
  "id": "evt_...",
  "event": "processing.completed",
  "created_at": "2026-12-06T10:15:30Z",
  "data": { "job_id": "job_...", "output_bytes": 48213 }
}
```

The `X-Vectorgram-Signature` header is `sha256=` followed by the hex HMAC-SHA256 of the raw
body, keyed with your endpoint secret. Check it in constant time before trusting the body.
A delivery that gets no 2xx answer is retried, so handle the same event `id` more than once
without harm. Receivers: [`python/webhook_receiver.py`](python/webhook_receiver.py),
[`node/webhook-receiver.mjs`](node/webhook-receiver.mjs).

## Endpoints

| Method | Path | What it does |
|---|---|---|
| `POST` | `/v1/vectorize` | Submit an image; returns 202 and a queued job |
| `GET` | `/v1/jobs/{id}` | Job status and progress |
| `GET` | `/v1/jobs/{id}/download` | Download the result |
| `DELETE` | `/v1/jobs/{id}` | Delete a job and its files now |
| `GET` | `/v1/jobs` | List jobs (cursor-paginated, filters `status` and `batch_id`) |
| `GET` | `/v1/folders` | List batch folders |
| `DELETE` | `/v1/folders/{id}` | Delete a folder and every file in it |
| `GET` | `/v1/account` | Plan, allowances and what is left, batch limit, retention maximum |
| `GET` `POST` | `/v1/keys` | List or create API keys |
| `DELETE` | `/v1/keys/{id}` | Revoke a key |
| `GET` `POST` | `/v1/webhooks` | List or register webhook endpoints |
| `DELETE` | `/v1/webhooks/{id}` | Delete a webhook endpoint |

## Links

- Vectorgram.ai: <https://vectorgram.ai>
- API reference: <https://vectorgram.ai/api-docs>
- Pricing: <https://vectorgram.ai/pricing>
- Guides: <https://vectorgram.ai/guides>
- Contact: info@vectorgram.ai

## License

The examples are MIT-licensed: copy them into your own projects. See [LICENSE](LICENSE).
