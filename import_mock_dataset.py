#!/usr/bin/env python3
"""Import the exact approved ZIP into the draft PR branch, never directly into main."""
import hashlib, pathlib, shutil, subprocess, sys, tempfile, zipfile
REPO = "https://github.com/42433422/qingbaijiang-cdc.git"
BRANCH = "import/mock-dataset-20261209"
EXPECTED = "a8373c98e735db75a8749148e0f472b2a6e584fa1649cf5626508464a4e401de"
if len(sys.argv) != 2:
    raise SystemExit("Usage: python3 import_mock_dataset.py /path/to/archive.zip")
archive = pathlib.Path(sys.argv[1]).resolve(strict=True)
with archive.open("rb") as f:
    if hashlib.file_digest(f, "sha256").hexdigest() != EXPECTED:
        raise SystemExit("Wrong archive SHA-256")
with tempfile.TemporaryDirectory() as tmp:
    root = pathlib.Path(tmp)
    src = root / "src"
    dest = root / "checkout"
    src.mkdir()
    with zipfile.ZipFile(archive, metadata_encoding="gbk") as z:
        items = [i for i in z.infolist() if not i.is_dir()]
        if len(items) != 130 or sum(i.file_size for i in items) != 255588302 or z.testzip() is not None:
            raise SystemExit("Archive validation failed")
        paths = [pathlib.PurePosixPath(i.filename) for i in items]
        if any(p.is_absolute() or ".." in p.parts or any(s.lower() == ".git" for s in p.parts) or chr(92) in str(p) for p in paths):
            raise SystemExit("Unsafe archive path")
        strip = len({p.parts[0] for p in paths}) == 1 and all(len(p.parts) > 1 for p in paths)
        for i, p in zip(items, paths):
            out = src.joinpath(*(p.parts[1:] if strip else p.parts))
            out.parent.mkdir(parents=True, exist_ok=True)
            with z.open(i) as f, out.open("xb") as w:
                shutil.copyfileobj(f, w)
    subprocess.run(["git", "clone", "--single-branch", "--branch", BRANCH, REPO, str(dest)], check=True)
    def git(*args):
        subprocess.run(["git", "-C", str(dest), *args], check=True)
    for p in dest.iterdir():
        if p.name == ".git":
            continue
        if p.is_dir() and not p.is_symlink():
            shutil.rmtree(p)
        else:
            p.unlink()
    for p in src.iterdir():
        if p.is_dir():
            shutil.copytree(p, dest / p.name)
        else:
            shutil.copy2(p, dest / p.name)
    git("add", "--all", "--force")
    git("diff", "--cached", "--stat")
    git("commit", "-m", "Replace repository tree with approved Qingbaijiang mock dataset")
    git("push", "origin", "HEAD:" + BRANCH)
    git("rev-parse", "HEAD")
