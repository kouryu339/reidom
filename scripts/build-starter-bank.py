"""Build the checked-in compact SF2 from the four upstream banks (see ASSETS.md).

Developer-only: Python and NumPy. No download or conversion at app startup.
"""
import argparse
import struct
from pathlib import Path
import numpy as np

# Upstream MuldjordKit uses its own keyboard layout. Expose standard MIDI
# percussion keys so existing clips, drum steps and AI patterns agree.
DRUM_KEYS = {
    35:49, 36:48, 37:65, 38:50, 40:51, 41:64, 42:52, 43:64,
    44:52, 45:63, 46:53, 47:62, 48:62, 49:58, 50:61, 51:54,
    52:60, 53:55, 57:59, 59:56,
}

def chunk(tag, data):
    return tag + struct.pack("<I", len(data)) + data + bytes(len(data) % 2)


def chunks(data):
    i = 0
    while i + 8 <= len(data):
        tag, size = struct.unpack_from("<4sI", data, i)
        yield tag, data[i+8:i+8+size]
        i += 8 + size + size % 2


def table(data, fmt):
    return list(struct.iter_unpack("<" + fmt, data))


def zones(headers, bags, gens, index, link):
    shared = {}
    for i in range(headers[index], headers[index+1]):
        local = dict(gens[bags[i][0]:bags[i+1][0]])
        if link in local:
            yield shared | local
        else:
            shared.update(local)


def source(path):
    parts = {bytes(v[:4]): dict(chunks(v[4:])) for k, v in
             chunks(memoryview(path.read_bytes())[12:]) if k == b"LIST"}
    h = parts[b"pdta"]
    samples = table(h[b"shdr"], "20sIIIIIBbHH")
    presets = table(h[b"phdr"], "20sHHHIII")
    ih = [row[1] for row in table(h[b"inst"], "20sH")]
    ib, ig = table(h[b"ibag"], "HH"), table(h[b"igen"], "Hh")
    voices = []
    for p in zones([row[3] for row in presets], table(h[b"pbag"], "HH"),
                   table(h[b"pgen"], "Hh"), 0, 41):
        for z in zones(ih, ib, ig, p[41], 53):
            voice = samples[z[53]]
            kr, vr = z.get(43, 0x7f00), z.get(44, 0x7f00)
            if (vr & 255) <= 90 <= (vr >> 8):
                voices.append((kr & 255, kr >> 8, z, voice))
    return voices, np.frombuffer(parts[b"sdta"][b"smpl"], dtype="<i2")


def build(directory):
    pcm, headers, ibags, igens, inst = bytearray(), [], [], [], []
    programs = [(b"Upright Piano", "UprightPianoKW", 0, 0),
                (b"Nylon Guitar", "SpanishClassicalGuitar", 24, 0),
                (b"Finger Bass", "FingerBassYR", 33, 0),
                (b"Acoustic Kit", "MuldjordKit", 0, 128)]
    for title, prefix, _, bank in programs:
        path, = directory.rglob(prefix + "*.sf2")
        voices, data = source(path)
        spans = []
        # Thin melodic sampling to one root per half-octave.
        probes = DRUM_KEYS.items() if bank else ((key,key) for key in range(30,103,6))
        for key, upstream in probes:
            row = next((r for r in voices if r[0] <= upstream <= r[1]), None)
            if row:
                spans.append((key, row))
        if not spans:
            raise ValueError(f"No playable zones: {path}")
        inst.append((title, len(ibags)))
        cached = {}
        for i, (key, (_, _, z, sh)) in enumerate(spans):
            _, start, end, _, _, rate, orig, correction, _, _ = sh
            root = 60 if bank else z.get(58, orig if orig <= 127 else key)
            if (start, root) not in cached:
                frames = data[start:min(end, start + 3*rate)].astype(float)
                stride = max(1, round(rate/22050))
                if stride > 1:
                    x = np.arange(-24, 25)
                    kernel = np.sinc(x/stride) * np.hamming(len(x))
                    frames = np.convolve(frames, kernel/kernel.sum(), "same")[::stride]
                fade = min(len(frames), max(1, round(.04*rate/stride)))
                frames[-fade:] *= np.linspace(1, 0, fade)
                pos = len(pcm)//2
                pcm.extend(np.clip(frames,-32768,32767).astype("<i2").tobytes())
                cached[start,root] = len(headers)
                headers.append((title, pos, pos+len(frames), pos, pos, round(rate/stride), root, correction, 0, 1))
                pcm.extend(bytes(92))
            low = key if bank else (0 if not i else (spans[i-1][0]+key)//2+1)
            high = key if bank else (127 if i+1 == len(spans) else (spans[i+1][0]+key)//2)
            ibags.append((len(igens),0))
            if bank:
                igens.append((56,0))
            igens.extend([(43,low+256*high),(53,cached[start,root])])
        print(title.decode(), len(cached), "samples,", len(spans), "zones")
    def block(tag, fmt, rows):
        return chunk(tag, b"".join(struct.pack("<"+fmt,*r) for r in rows))
    ph = [(n,p,b,i,0,0,0) for i,(n,_,p,b) in enumerate(programs)]
    pd = b"".join([block(b"phdr","20sHHHIII",ph+[(b"EOP",0,0,4,0,0,0)]),
        block(b"pbag","HH",[(i,0) for i in range(5)]),chunk(b"pmod",bytes(10)),
        block(b"pgen","HH",[(41,i) for i in range(4)]+[(0,0)]),
        block(b"inst","20sH",inst+[(b"EOI",len(ibags))]),
        block(b"ibag","HH",ibags+[(len(igens),0)]),chunk(b"imod",bytes(10)),
        block(b"igen","HH",igens+[(0,0)]),
        block(b"shdr","20sIIIIIBbHH",headers+[(b"EOS",0,0,0,0,0,0,0,0,0)])])
    info = chunk(b"ifil",struct.pack("<HH",2,1))+chunk(b"INAM",b"Reidom Starter\0")
    return chunk(b"RIFF",b"sfbk"+chunk(b"LIST",b"INFO"+info)+chunk(b"LIST",b"sdta"+chunk(b"smpl",pcm))+chunk(b"LIST",b"pdta"+pd))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("sources",type=Path)
    parser.add_argument("output",type=Path)
    args = parser.parse_args()
    args.output.write_bytes(build(args.sources))
