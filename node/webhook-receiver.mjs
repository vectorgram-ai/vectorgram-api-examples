// Receive Vectorgram.ai webhooks, check the signature and download finished files. Node 18+.
//
//   export VECTORGRAM_API_KEY=vectorgram_sk_live_...
//   export VECTORGRAM_WEBHOOK_SECRET=...     # returned once by POST /v1/webhooks
//   node node/webhook-receiver.mjs           # listens on :8000
//
// The endpoint must be reachable from the internet over a public address.
import { createHmac, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { basename } from "node:path";
import { download, get } from "./vectorgram-ai.mjs";

const SECRET = process.env.VECTORGRAM_WEBHOOK_SECRET;
if (!SECRET) throw new Error("set VECTORGRAM_WEBHOOK_SECRET");
const seenEvents = new Set(); // use your database in production: deliveries can repeat

function signatureIsValid(rawBody, header) {
  const expected = Buffer.from(
    "sha256=" + createHmac("sha256", SECRET).update(rawBody).digest("hex"));
  const given = Buffer.from(header ?? "");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

async function handle(event) {
  if (event.event === "processing.completed") {
    const job = await get(`/v1/jobs/${event.data.job_id}`);
    const name = basename(job.file_name ?? job.id).replace(/\.[^.]+$/, "");
    const target = `${name}.${job.output_format ?? "svg"}`;
    await download(job, target);
    console.log("saved", target);
  } else if (event.event === "processing.failed") {
    console.log("failed", event.data.job_id, event.data.error_code);
  }
}

createServer((request, response) => {
  const chunks = [];
  request.on("data", (chunk) => chunks.push(chunk));
  request.on("end", () => {
    const raw = Buffer.concat(chunks);
    if (!signatureIsValid(raw, request.headers["x-vectorgram-signature"])) {
      response.writeHead(401).end();
      return;
    }
    // Answer quickly; a delivery without a 2xx answer is retried.
    response.writeHead(204).end();

    const event = JSON.parse(raw.toString("utf8"));
    if (seenEvents.has(event.id)) return;
    seenEvents.add(event.id);
    handle(event).catch((error) => console.error(error));
  });
}).listen(Number(process.env.PORT ?? 8000), () => console.log("listening"));
