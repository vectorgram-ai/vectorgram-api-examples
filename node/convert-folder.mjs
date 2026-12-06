// Convert every image in a folder to SVG with the Vectorgram.ai API, one batch at a time. Node 18+.
//
//   export VECTORGRAM_API_KEY=vectorgram_sk_live_...
//   node node/convert-folder.mjs ./images            # writes ./images/*.svg
//   node node/convert-folder.mjs ./images eps
//
// Files of one batch share a batch_id. A batch holds up to your plan's batch limit
// (Pro 30, Studio 50, Agency 100), read from GET /v1/account.
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { extname, join } from "node:path";
import { download, get, submit, wait } from "./vectorgram-ai.mjs";

const [folder, format = "svg"] = process.argv.slice(2);
if (!folder) {
  console.error("usage: node convert-folder.mjs FOLDER [svg|eps|pdf]");
  process.exit(2);
}

const IMAGES = new Set([".png", ".jpg", ".jpeg", ".webp", ".bmp"]);
const outputOf = (file) => file.slice(0, -extname(file).length) + "." + format;

const account = await get("/v1/account");
console.log(`plan ${account.plan}, batch limit ${account.batch_limit}, ` +
  `API conversions left this month: ${account.api_quota?.remaining}`);
const batchSize = Math.max(1, account.batch_limit);

const pending = (await readdir(folder))
  .filter((name) => IMAGES.has(extname(name).toLowerCase()))
  .sort()
  .map((name) => join(folder, name))
  .filter((file) => !existsSync(outputOf(file)));
console.log(`${pending.length} images to convert`);

let failed = 0;
for (let start = 0; start < pending.length; start += batchSize) {
  const chunk = pending.slice(start, start + batchSize);
  const batchId = `folder-${randomUUID()}`;
  const jobs = [];
  for (const file of chunk) {
    jobs.push([file, await submit(file, { output_format: format, batch_id: batchId })]);
  }
  await Promise.all(jobs.map(async ([file, job]) => {
    job = await wait(job);
    if (job.status === "completed") {
      await download(job, outputOf(file));
      console.log("done   ", outputOf(file));
    } else {
      failed++;
      console.log("failed ", file, job.error_code ?? job.status);
    }
  }));
}

if (failed) {
  console.error(`${failed} file(s) failed`);
  process.exit(1);
}
