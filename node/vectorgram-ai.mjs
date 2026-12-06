// Small helpers for the Vectorgram.ai API, shared by the Node examples. Node 18+, no dependencies.
import { randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

export const API = process.env.VECTORGRAM_API_BASE ?? "https://api.vectorgram.ai";
const KEY = process.env.VECTORGRAM_API_KEY;
if (!KEY) throw new Error("set VECTORGRAM_API_KEY");
const auth = { Authorization: `Bearer ${KEY}` };

const FINISHED = new Set(["completed", "failed", "canceled", "expired"]);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class ApiError extends Error {
  constructor(status, error) {
    super(`${status} ${error.code}: ${error.message}`);
    this.status = status;
    this.code = error.code;
    this.details = error.details;
  }
}

async function errorOf(response) {
  try {
    return (await response.json()).error;
  } catch {
    return { code: "http_error", message: response.statusText };
  }
}

export async function get(path) {
  const response = await fetch(API + path, { headers: auth });
  if (!response.ok) throw new ApiError(response.status, await errorOf(response));
  return response.json();
}

/** POST /v1/vectorize. Returns the queued job; retries the answers worth retrying. */
export async function submit(file, options = {}) {
  const bytes = await readFile(file);
  const idempotencyKey = randomUUID(); // one key per file, reused by every retry of it
  for (let attempt = 0; attempt < 10; attempt++) {
    const form = new FormData();
    form.append("file", new Blob([bytes]), basename(file));
    for (const [name, value] of Object.entries(options)) {
      if (value !== undefined && value !== null) form.append(name, String(value));
    }
    const response = await fetch(`${API}/v1/vectorize`, {
      method: "POST",
      headers: { ...auth, "Idempotency-Key": idempotencyKey },
      body: form,
    });
    if (response.ok) return response.json();

    const error = await errorOf(response);
    const busy = response.status === 429 || response.status === 503 ||
      (response.status === 409 && error.code === "request_in_progress");
    if (!busy) throw new ApiError(response.status, error);
    const delay = Number(response.headers.get("Retry-After") ?? 5);
    console.error(`busy (${error.code}), retrying in ${delay}s`);
    await sleep(delay * 1000);
  }
  throw new Error("the API stayed busy, try again later");
}

/** Poll GET /v1/jobs/{id} until the job is finished. */
export async function wait(job, intervalMs = 2000) {
  while (!FINISHED.has(job.status)) {
    await sleep(intervalMs);
    job = await get(`/v1/jobs/${job.id}`);
  }
  return job;
}

/** Stream the job's download_url (a path on the API host) to a file. */
export async function download(job, target) {
  const response = await fetch(API + job.download_url, { headers: auth });
  if (!response.ok) throw new ApiError(response.status, await errorOf(response));
  await pipeline(Readable.fromWeb(response.body), createWriteStream(target));
}
