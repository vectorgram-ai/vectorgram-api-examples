"""Convert every image in a folder to SVG with the Vectorgram.ai API, one batch at a time.

    pip install requests
    export VECTORGRAM_API_KEY=vectorgram_sk_live_...
    python python/convert_folder.py ./images              # writes ./images/*.svg
    python python/convert_folder.py ./images --format eps

Files of one batch share a batch_id. A batch holds up to your plan's batch limit
(Pro 30, Studio 50, Agency 100), read from GET /v1/account.
"""
import argparse
import pathlib
import sys
import uuid

from convert import API, SESSION, ApiError, check, download, submit, wait

IMAGES = {".png", ".jpg", ".jpeg", ".webp", ".bmp"}


def main():
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("folder", type=pathlib.Path)
    parser.add_argument("--format", default="svg", choices=["svg", "eps", "pdf"])
    args = parser.parse_args()

    account = check(SESSION.get(f"{API}/v1/account", timeout=30)).json()
    api_quota = account.get("api_quota") or {}
    print(f"plan {account['plan']}, batch limit {account['batch_limit']}, "
          f"API conversions left this month: {api_quota.get('remaining')}")
    batch_size = max(1, account["batch_limit"])

    images = sorted(p for p in args.folder.iterdir() if p.suffix.lower() in IMAGES)
    pending = [p for p in images if not p.with_suffix("." + args.format).exists()]
    print(f"{len(pending)} of {len(images)} images to convert")

    failed = 0
    for start in range(0, len(pending), batch_size):
        chunk = pending[start:start + batch_size]
        batch_id = f"folder-{uuid.uuid4()}"
        jobs = [(path, submit(path, output_format=args.format, batch_id=batch_id))
                for path in chunk]
        for path, job in jobs:
            job = wait(job)
            if job["status"] == "completed":
                target = path.with_suffix("." + args.format)
                download(job, target)
                print("done   ", target.name)
            else:
                failed += 1
                print("failed ", path.name, job.get("error_code", job["status"]))

    if failed:
        sys.exit(f"{failed} file(s) failed")


if __name__ == "__main__":
    try:
        main()
    except ApiError as error:
        sys.exit(str(error))
