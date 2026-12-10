// Convert one image to SVG (or EPS / PDF / DXF / SVG for laser) with the Vectorgram.ai API. Node 18+.
//
//   export VECTORGRAM_API_KEY=vectorgram_sk_live_...
//   node node/convert.mjs logo.png            # -> logo.svg
//   node node/convert.mjs art.png pdf mesh    # -> art.pdf with mesh gradients (Pro and up)
//   node node/convert.mjs part.png dxf 200    # -> part.dxf, curves as arcs, 200 mm wide (beta)
//   node node/convert.mjs sign.png cut-svg    # -> sign_cut.svg, SVG for laser (beta)
import { download, submit, wait } from "./vectorgram-ai.mjs";

const [input, format = "svg", extra] = process.argv.slice(2);
if (!input) {
  console.error("usage: node convert.mjs IMAGE [svg|eps|pdf|dxf|cut-svg] [mesh | WIDTH_MM]");
  process.exit(2);
}

const cutting = format === "dxf" || format === "cut-svg";
let job = await submit(input, {
  output_format: format,
  mesh: extra === "mesh" ? true : undefined,
  // DXF and SVG for laser (beta): every edge between two colors is cut once.
  cut_contours: cutting ? "boundaries" : undefined,
  dxf_profile: format === "dxf" ? "arcs" : undefined, // DXF 2000, curves as arcs
  dxf_width: cutting && extra ? Number(extra) : undefined, // mm; the height keeps the proportions
});
console.log("submitted", job.id);

job = await wait(job);
if (job.status !== "completed") {
  console.error(`conversion ${job.status}: ${job.error_code ?? "unknown"}`);
  process.exit(1);
}

const stem = input.replace(/\.[^./\\]+$/, "");
const output = format === "cut-svg" ? `${stem}_cut.svg` : `${stem}.${format}`;
await download(job, output);
console.log("saved", output);
