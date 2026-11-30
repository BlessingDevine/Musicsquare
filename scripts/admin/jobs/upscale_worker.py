# Upscales images with Kandinsky ImageSR 2.0 on this Mac's GPU (MPS), loading the model once.
# Run by upscale.mjs with the Python in ~/Sites/kandinsky-image-sr/.venv, which has the
# local Mac patch (mac-mps.patch) applied.
#
#   python upscale_worker.py --creativity 4 --out <folder> --item <image> <factor 1|2|4> <name> [--item ...]
#
# <image> is what the model reads (upscale.mjs may hand it a resized copy, e.g. for 8K);
# <name> is the file name to save, e.g. "Cover (8K).png".
# Prints one "DONE <n>\t<output>" line per finished image (n counts from 1), so the caller
# knows which original to move.

import argparse
import sys
import time
from pathlib import Path

import torch
from kandinsky_image_sr import KandinskyImageSRPipeline
from kandinsky_image_sr.png import save_png

MODEL = "kandinskylab/Kandinsky-ImageSR-2.0"


def free_path(folder: Path, name: str) -> Path:
    p = folder / name
    stem, ext = p.stem, p.suffix
    n = 2
    while p.exists():
        p = folder / f"{stem} {n}{ext}"
        n += 1
    return p


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--creativity", type=int, choices=range(0, 9), required=True)
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--item", nargs=3, action="append", metavar=("IMAGE", "FACTOR", "NAME"), required=True)
    a = ap.parse_args()

    if not torch.backends.mps.is_available():
        raise SystemExit("This Mac's GPU (MPS) isn't available to PyTorch.")
    print("Loading the model (about 20 seconds)…", flush=True)
    torch.manual_seed(0)
    pipe = KandinskyImageSRPipeline.from_pretrained(MODEL, dtype=torch.bfloat16).to("mps")
    a.out.mkdir(parents=True, exist_ok=True)

    # The model works through each picture in 1024 px pieces; say "TILE" after each, for the progress bar.
    infer = pipe._infer_tiles

    def counted(*args, **kwargs):
        result = infer(*args, **kwargs)
        print("TILE", flush=True)
        return result

    pipe._infer_tiles = counted
    print("READY", flush=True)

    for i, (src, factor, name) in enumerate(a.item, 1):
        start = time.perf_counter()
        print(f"[{i}/{len(a.item)}] {Path(name).stem}…", flush=True)
        with torch.inference_mode():
            image = pipe(src, upscale_factor=int(factor), creativity=a.creativity).images[0]
        dest = free_path(a.out, name)
        save_png(image, dest)
        print(f"   {image.size[0]}×{image.size[1]} in {time.perf_counter() - start:.0f} s → {dest.name}", flush=True)
        print(f"DONE {i}\t{dest}", flush=True)
        torch.mps.empty_cache()


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        sys.exit(130)
