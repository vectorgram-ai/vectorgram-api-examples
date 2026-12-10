"""Convert one image to SVG (or EPS / PDF / DXF / SVG for laser) with the Vectorgram.ai API.

    pip install requests
    export VECTORGRAM_API_KEY=vectorgram_sk_live_...
    python python/convert.py logo.png               # -> logo.svg
    python python/convert.py art.png pdf --mesh     # -> art.pdf with mesh gradients (Pro and up)
    python python/convert.py part.png dxf --profile arcs --width 200
                                                    # -> part.dxf, curves as arcs, 200 mm wide (beta)
    python python/convert.py sign.png cut-svg --cut silhouette --width 300
                                                    # -> sign_cut.svg, one outline cut (beta)
"""
import argparse
import os
import pathlib
import sys
import time
import uuid

import requests

API = os.environ.get("VECTORGRAM_API_BASE", "https://api.vectorgram.ai")
SESSION = requests.Session()
SESSION.headers["Authorization"] = f"Bearer {os.environ['VECTORGRAM_API_KEY']}"

FINISHED = {"completed", "failed", "canceled", "expired"}


class ApiError(Exception):
    def __init__(self, response):
        try:
            error = response.json()["error"]
        except (ValueError, KeyError):
            error = {"code": "http_error", "message": response.text}
        super().__init__(f"{response.status_code} {error.get('code')}: {error.get('message')}")
        self.status = response.status_code
        self.code = error.get("code")
        self.details = error.get("details")


def check(response):
    if not response.ok:
        raise ApiError(response)
    return response


def submit(path, **options):
    """POST /v1/vectorize. Returns the queued job. Retries the answers that are worth retrying."""
    idempotency_key = str(uuid.uuid4())  # one key per file, reused by every retry of it
    fields = {name: str(value).lower() if isinstance(value, bool) else str(value)
              for name, value in options.items() if value is not None}
    for attempt in range(10):
        with open(path, "rb") as image:
            response = SESSION.post(
                f"{API}/v1/vectorize",
                headers={"Idempotency-Key": idempotency_key},
                files={"file": (pathlib.Path(path).name, image)},
                data=fields,
                timeout=120,
            )
        if response.status_code in (429, 503) or (
                response.status_code == 409 and _code(response) == "request_in_progress"):
            delay = int(response.headers.get("Retry-After", 5))
            print(f"busy ({_code(response)}), retrying in {delay}s", file=sys.stderr)
            time.sleep(delay)
            continue
        return check(response).json()
    raise RuntimeError("the API stayed busy, try again later")


def wait(job, interval=2.0):
    """Poll GET /v1/jobs/{id} until the job is finished."""
    while job["status"] not in FINISHED:
        time.sleep(interval)
        job = check(SESSION.get(f"{API}/v1/jobs/{job['id']}", timeout=30)).json()
    return job


def download(job, target):
    """GET the job's download_url (a path on the API host) and save it."""
    with check(SESSION.get(API + job["download_url"], stream=True, timeout=120)) as response:
        with open(target, "wb") as out:
            for chunk in response.iter_content(64 * 1024):
                out.write(chunk)


def _mm(value):
    """A length in mm as the form sends it: 200 rather than 200.0."""
    return None if value is None else f"{value:g}"


def _code(response):
    try:
        return response.json()["error"]["code"]
    except (ValueError, KeyError):
        return None


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("image")
    parser.add_argument("format", nargs="?", default="svg",
                        choices=["svg", "eps", "pdf", "dxf", "cut-svg"])
    parser.add_argument("--mesh", action="store_true", help="mesh gradients (EPS / PDF only)")
    parser.add_argument("--centerline", action="store_true",
                        help="one stroke per line (not with EPS / PDF); with DXF or SVG for laser, one cut per line")
    parser.add_argument("--drawing", action="store_true", help="plans, schematics, line art, scans")
    cutting = parser.add_argument_group("DXF and SVG for laser (beta)")
    cutting.add_argument("--cut", default="boundaries", choices=["silhouette", "boundaries"],
                         help="silhouette: one cut around the drawing; boundaries: every edge between colors, once")
    cutting.add_argument("--profile", choices=["compatible", "arcs", "curves"],
                         help="DXF only: R12 lines (default), DXF 2000 lines and arcs, or with splines")
    cutting.add_argument("--width", type=float, help="width of the cut lines in mm")
    cutting.add_argument("--height", type=float, help="height of the cut lines in mm (both: fit inside)")
    cutting.add_argument("--units", choices=["mm", "in"], help="unit written in the file (sizes stay in mm)")
    cutting.add_argument("--tolerance", type=float, help="how closely curves follow the drawing, in mm")
    args = parser.parse_args()

    cut = args.format in ("dxf", "cut-svg")
    job = submit(
        args.image,
        output_format=args.format,
        mesh=True if args.mesh else None,
        trace_style="centerline" if args.centerline else None,
        picture_type="drawing" if args.drawing else None,
        # The cutting fields are read only with dxf / cut-svg; cut_contours is required on a fill trace.
        cut_contours=args.cut if cut and not args.centerline else None,
        dxf_profile=args.profile if args.format == "dxf" else None,
        dxf_width=_mm(args.width) if cut else None,
        dxf_height=_mm(args.height) if cut else None,
        dxf_units=args.units if cut else None,
        dxf_tolerance=_mm(args.tolerance) if cut else None,
    )
    print("submitted", job["id"])
    job = wait(job)
    if job["status"] != "completed":
        sys.exit(f"conversion {job['status']}: {job.get('error_code', 'unknown')}")

    image = pathlib.Path(args.image)
    target = (image.with_name(image.stem + "_cut.svg") if args.format == "cut-svg"
              else image.with_suffix("." + args.format))
    download(job, target)
    print("saved", target)


if __name__ == "__main__":
    try:
        main()
    except ApiError as error:
        sys.exit(str(error))
