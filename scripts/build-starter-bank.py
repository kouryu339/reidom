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
            voices.append((kr & 255, kr >> 8, vr & 255, vr >> 8, z, voice))
    return voices, samples, np.frombuffer(parts[b"sdta"][b"smpl"], dtype="<i2")


def regions(voices, drums):
    if drums:
        for key, upstream in DRUM_KEYS.items():
            for low, high, probe in [(1, 49, 35), (50, 79, 65), (80, 104, 93), (105, 127, 119)]:
                zone, voice = next((z, sh) for lo, hi, v0, v1, z, sh in voices
                                   if lo <= upstream <= hi and v0 <= probe <= v1)
                yield key, key, low, high, zone, voice
    else:
        first, last = min(r[0] for r in voices), max(r[1] for r in voices)
        for lo, hi, v0, v1, z, sh in voices:
            if sh[-1] != 2:  # fold the linked right channel into its left below
                yield 0 if lo == first else lo, 127 if hi == last else hi, v0, v1, z, sh


def build(directory):
    pcm, headers, ibags, igens, inst = bytearray(), [], [], [], []
    programs = [(b"Upright Piano", "UprightPianoKW", 0, 0),
                (b"Nylon Guitar", "SpanishClassicalGuitar", 24, 0),
                (b"Finger Bass", "FingerBassYR", 33, 0),
                (b"Acoustic Kit", "MuldjordKit", 0, 128)]
    for title, prefix, _, bank in programs:
        path, = directory.rglob(prefix + "*.sf2")
        voices, samples, data = source(path)
        inst.append((title, len(ibags)))
        cached = {}
        coverage = np.zeros((128, 128), dtype=int)
        for low, high, v0, v1, z, sh in regions(voices, bank):
            _, start, end, ls, le, rate, orig, correction, link, kind = sh
            root = 60 if bank else z.get(58, orig if orig <= 127 else low)
            loop = z.get(54, 0) == 1
            if (start, root) not in cached:
                count = end-start if loop else min(end-start, 5*rate)
                frames = data[start:start+count].astype(float)
                if kind in (2, 4):
                    other = samples[link]
                    assert other[2]-other[1] == end-start and other[5] == rate
                    frames = (frames + data[other[1]:other[1]+count]) / 2
                # Retain full bandwidth for cymbals. Decimate melodic PCM only,
                # keeping both loop points on the same sample grid.
                stride = 1 if bank else 2
                if stride == 2:
                    kernel = np.sinc(np.arange(-32, 33)/2) * np.hamming(65)
                    frames = np.convolve(frames, kernel/kernel.sum(), "same")[::2]
                    rate //= 2
                    count = len(frames)
                if not loop:
                    fade = min(count, rate//20)
                    frames[-fade:] *= np.linspace(1, 0, fade)
                pos = len(pcm)//2
                pcm.extend(np.rint(frames).clip(-32768,32767).astype("<i2").tobytes())
                cached[start,root] = len(headers)
                headers.append((title, pos, pos+count, pos+(ls-start)//stride if loop else pos+8,
                                pos+(le-start)//stride if loop else pos+count-8, rate, root, correction, 0, 1))
                pcm.extend(bytes(92))
            coverage[low:high+1, v0:v1+1] += 1
            ibags.append((len(igens),0))
            igens.extend([(43,low+256*high),(44,v0+256*v1)])
            if bank:
                igens.append((56,0))
            if loop:
                igens.append((54,1))
            igens.append((53,cached[start,root]))
        assert np.all(coverage[list(DRUM_KEYS) if bank else slice(None), 1:] == 1), prefix
        print(title.decode(), len(cached), "samples")
    # OaF's GM 75 clave is absent from MuldjordKit. Short wooden resonator.
    t = np.arange(8820) / 44100
    wave = np.exp(-42*t)*(np.sin(2*np.pi*2480*t)+.32*np.sin(2*np.pi*3740*t))
    pos = len(pcm)//2
    pcm.extend((wave*18000).astype("<i2").tobytes()+bytes(92))
    ibags.append((len(igens),0))
    igens.extend([(43,75*257),(53,len(headers))])
    headers.append((b"Clave",pos,pos+len(t),pos+8,pos+len(t)-8,44100,75,0,0,1))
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
