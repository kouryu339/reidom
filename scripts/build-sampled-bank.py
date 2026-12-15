"""Build Reidom's offline PCM banks from pinned recordings and SFZ mappings."""

import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
from pathlib import Path, PurePosixPath
import re
import struct
import subprocess
from urllib.parse import quote

ROOT = Path(__file__).resolve().parents[1]
REVISION = "28092772094b2d9f1148d84cea97f4545b8c687d"
REPO = "sgossner/VSCO-2-CE"
RATE = 22050
CACHE = ROOT / "build/orchestra-source"
SECTION = re.compile(r"<(control|global|group|region)>")
OPCODE = re.compile(r"(?m)(?<!\S)([\w$]+)\s*=\s*(.*?)(?=\s+[\w$]+\s*=|$)")
DEFINE = re.compile(r"(?m)^#define\s+(\$\w+)\s+([^\s]+)")


def fetch(url):
    return subprocess.check_output(
        ["curl", "--location", "--fail", "--silent", "--show-error", "--retry", "2", "--max-time", "50", url],
    )


def sources(repo, revision):
    tree = json.loads(fetch(f"https://api.github.com/repos/{repo}/git/trees/{revision}?recursive=1"))
    if tree.get("truncated"):
        raise ValueError("Incomplete VSCO source tree")
    return {item["path"]: item["sha"] for item in tree["tree"] if item["type"] == "blob"}


def fetch_file(path, source):
    repo, revision, tree = source
    expected = tree[path]
    cache = CACHE / expected
    data = cache.read_bytes() if cache.is_file() else fetch(
        f"https://raw.githubusercontent.com/{repo}/{revision}/{quote(path)}")
    actual = hashlib.sha1(f"blob {len(data)}\0".encode() + data).hexdigest()
    if actual != expected:
        raise ValueError(f"VSCO blob hash mismatch: {path}")
    if not cache.is_file():
        cache.write_bytes(data)
    return data


def regions(patch, source):
    mapping = PurePosixPath(patch["mapping"])
    if mapping.suffix != ".sfz":
        mapping = mapping.with_suffix(".sfz")
    config = re.sub(r"//[^\r\n]*", "", fetch_file(mapping.as_posix(), source).decode("utf-8-sig"))
    definitions = dict(DEFINE.findall(config))
    config = re.sub(r"\$\w+", lambda token: definitions.get(token[0], token[0]), DEFINE.sub("", config))
    sections = SECTION.split(config)
    control, common, group, result = {}, {}, {}, []
    for kind, body in zip(sections[1::2], sections[2::2]):
        opts = {key: value.strip() for key, value in OPCODE.findall(body)}
        if kind == "control":
            control = opts
        elif kind == "global":
            common, group = opts, {}
        elif kind == "group":
            group = opts
        else:
            row = common | group | opts
            if int(row.get("seq_position", 1)) != 1 or row.get("trigger", "attack") != "attack":
                continue
            name = row["sample"]
            if patch.get("percussion") and not name.startswith("Snare2-HitSN_"):
                continue
            path = (mapping.parent / (control.get("default_path", "") + name).replace("\\", "/")).as_posix()
            pitch = int(row.get("pitch_keycenter", row.get("key", -1)))
            if not 0 <= pitch <= 127:
                raise ValueError(f"Missing MIDI root: {path}")
            result.append((path, pitch, int(row.get("lokey", pitch)), int(row.get("hikey", pitch)),
                           int(row.get("lovel", 1)), int(row.get("hivel", 127)),
                           int(row.get("tune", 0)), int(row.get("offset", 0)), float(row.get("volume", 0))))
    if not result:
        raise ValueError(f"No playable regions for {patch['id']}")
    return result


def pcm(path, pitch, offset, volume, sustain, source):
    raw = fetch_file(path, source)
    filters = [f"volume={volume}dB"]
    if offset:
        filters.insert(0, f"atrim=start_sample={offset}")
    command = ["ffmpeg", "-v", "error", "-i", "pipe:0", "-t",
               "2" if sustain else "3", "-ac", "1", "-ar", str(RATE)]
    if filters:
        command += ["-af", ",".join(filters)]
    data = subprocess.run(command + ["-f", "s16le", "pipe:1"], input=raw, check=True, capture_output=True).stdout
    frames = [value for (value,) in struct.iter_unpack("<h", data)]
    if len(frames) < 100 or max(map(abs, frames)) < 32:
        raise ValueError(f"Silent or invalid recording: {path}")
    loop_start = loop_end = 0
    if sustain:
        # Repeat a stable portion of the note. A short splice blends the end
        # toward the audio immediately preceding the loop start.
        loop_start, loop_end = round(len(frames) * .37), round(len(frames) * .78)
        cycle = max(1, round(RATE / (440 * 2 ** ((pitch - 69) / 12))))
        blend = max(round(.035 * RATE), cycle * 2)
        if loop_start <= blend or loop_end - loop_start <= blend:
            raise ValueError(f"Too short to loop: {path}")
        def similarity(end):
            return sum((frames[end-blend+i] - frames[loop_start-blend+i]) ** 2
                       for i in range(0, blend, 8))
        loop_end = min(range(loop_end - cycle, loop_end + cycle + 1), key=similarity)
        for i in range(blend):
            ratio = (i + 1) / blend
            index = loop_end - blend + i
            frames[index] = round(frames[index] * (1-ratio) + frames[loop_start-blend+i] * ratio)
        frames = frames[:loop_end + 1]
    else:
        fade = min(len(frames), RATE // 25)
        for i in range(fade):
            frames[-1-i] = round(frames[-1-i] * i / fade)
    return struct.pack(f"<{len(frames)}h", *frames), loop_start, loop_end


def chunk(name, data):
    return name + struct.pack("<I", len(data)) + data + bytes(len(data) % 2)


def table(name, fmt, rows):
    return chunk(name, b"".join(struct.pack("<"+fmt, *row) for row in rows))


def build(bank_name, patches):
    samples, shdr, igen, ibag, inst, phdr = bytearray(), [], [], [], [], []
    cache = {}
    upstream = {}
    with ThreadPoolExecutor(max_workers=8) as pool:
        for index, patch in enumerate(patches):
            title = patch["id"].split(".", 1)[1].replace("_", " ").encode()[:19]
            repo = patch.get("repo", REPO)
            revision = patch.get("revision", REVISION)
            if (repo, revision) not in upstream:
                upstream[repo, revision] = (repo, revision, sources(repo, revision))
            source = upstream[repo, revision]
            rows = regions(patch, source)
            jobs = {}
            for path, pitch, *_keys, tune, offset, volume in rows:
                key = (repo, path, pitch, offset, volume, patch.get("sustain", False))
                if key not in jobs and key not in cache:
                    jobs[key] = pool.submit(pcm, *key[1:], source)
            phdr.append((title, patch["program"], 0, index, 0, 0, 0))
            inst.append((title, len(ibag)))
            for path, pitch, low, high, quiet, loud, tune, offset, volume in rows:
                key = (repo, path, pitch, offset, volume, patch.get("sustain", False))
                if key not in cache:
                    frames, ls, le = jobs[key].result()
                    at = len(samples) // 2
                    cache[key] = len(shdr)
                    shdr.append((title, at, at + len(frames)//2, at+ls, at+le, RATE, pitch, 0, 0, 1))
                    samples.extend(frames + bytes(92))
                ibag.append((len(igen), 0))
                igen.extend([(43, low + 256*high), (44, max(1,quiet) + 256*loud)])
                if patch.get("percussion"):
                    igen.append((56, 0))
                if tune:
                    igen.append((52, tune % 65536))
                if key[-1]:
                    igen.append((54, 1))
                igen.append((53, cache[key]))
            print(f"{patch['id']}: {len(rows)} zones", flush=True)
    n = len(patches)
    pdta = b"".join((
        table(b"phdr","20sHHHIII",phdr+[(b"EOP",0,0,n,0,0,0)]),
        table(b"pbag","HH",[(i,0) for i in range(n+1)]), chunk(b"pmod",bytes(10)),
        table(b"pgen","HH",[(41,i) for i in range(n)]+[(0,0)]),
        table(b"inst","20sH",inst+[(b"EOI",len(ibag))]),
        table(b"ibag","HH",ibag+[(len(igen),0)]), chunk(b"imod",bytes(10)),
        table(b"igen","HH",igen+[(0,0)]),
        table(b"shdr","20sIIIIIBbHH",shdr+[(b"EOS",0,0,0,0,0,0,0,0,0)]),
    ))
    info = chunk(b"ifil",struct.pack("<HH",2,1))+chunk(b"INAM",f"Reidom {bank_name.title()}\0".encode())
    return chunk(b"RIFF",b"sfbk"+chunk(b"LIST",b"INFO"+info)+
                 chunk(b"LIST",b"sdta"+chunk(b"smpl",samples))+chunk(b"LIST",b"pdta"+pdta))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bank", choices=["orchestra", "band"], default="orchestra")
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    CACHE.mkdir(parents=True, exist_ok=True)
    patches = json.loads((ROOT / f"contracts/{args.bank}-instruments.json").read_text(encoding="utf-8"))
    bank = build(args.bank, patches)
    args.output.write_bytes(bank)
    print(f"{len(bank)} bytes, SHA-256 {hashlib.sha256(bank).hexdigest()}")
