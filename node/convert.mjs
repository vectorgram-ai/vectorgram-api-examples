// Convert one image to SVG (or EPS / PDF) with the Vectorgram.ai API. Node 18+.
//
//   export VECTORGRAM_API_KEY=vectorgram_sk_live_...
//   node node/convert.mjs logo.png            # -> logo.svg
//   node node/convert.mjs art.png pdf mesh    # -> art.pdf with mesh gradients (Pro and up)
import { download, submit, wait } from "./vectorgram-ai.mjs";

const [input, format = "svg", mesh] = process.argv.slice(2);
if (!input) {
  console.error("usage: node convert.mjs IMAGE [svg|eps|pdf] [mesh]");
  process.exit(2);
}

let job = await submit(input, {
  output_format: format,
  mesh: mesh === "mesh" ? true : undefined,
});
console.log("submitted", job.id);

job = await wait(job);
if (job.status !== "completed") {
  console.error(`conversion ${job.status}: ${job.error_code ?? "unknown"}`);
  process.exit(1);
}

const output = input.replace(/\.[^./\\]+$/, "") + "." + format;
await download(job, output);
console.log("saved", output);
