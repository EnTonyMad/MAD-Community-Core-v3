#!/usr/bin/env python3
"""Create a deterministic SHA-256 inventory of source files for release review."""
import hashlib
import json
import pathlib

root = pathlib.Path(__file__).resolve().parents[1]
items = []
for path in sorted(root.rglob('*')):
    if not path.is_file() or any(part in {'.git', 'node_modules', 'dist'} for part in path.parts):
        continue
    items.append({'path': path.relative_to(root).as_posix(), 'sha256': hashlib.sha256(path.read_bytes()).hexdigest()})
print(json.dumps({'files': items}, indent=2))
