# Polish, vocal check: what Demucs called "the voice", measured. Run by scripts/admin/server.mjs (polishVocals) with the
# mastering tool's Python:   voice.py <vocals.wav> <no_vocals.wav> <vocals at 16 kHz mono.wav>   → one line of JSON
#
#   level     the voice track against the whole mix, dB
#   start     where its loudest minute starts, seconds (for the word check)
#   dark      % of its sounding time that is dark, pure tone: energy above 1 kHz more than 10 dB under what is below
#   sounding  share of the song it sounds in (within 30 dB of its loud moments)
#   score     dark − 40 × (sounding − 0.5): high = a lead instrument, low = a voice
#
# Why not words: Whisper hears next to nothing in isiXhosa, Sesotho and isiZulu vocals (0–7 "words" on clear rap and
# singing, the same as on a sarangi). A voice gives itself away without a dictionary: consonants and bright vowels keep
# breaking up the tone, and a lead vocal is there for most of the song, while an instrument that leaks into the voice
# track is mellow and comes and goes. Measured 2026-12-01: lounge instrumentals that fool Demucs score 53–84,
# vocals −12 to 37 (27 songs, 20 of them Piano Nation in three languages). A saxophone scores like a voice (33) but
# sits about 20 dB under the mix, far below any lead vocal, so the server asks for words only down there. What still
# gets through: a bright lead instrument as loud as a vocal (2 of 43 instrumentals tested).
import json
import sys

import numpy as np
import soundfile as sf


def level_and_start(vocals, rest):
    v, sr = sf.read(vocals, dtype="float32", always_2d=True)
    n, _ = sf.read(rest, dtype="float32", always_2d=True)
    m = v + n
    level = 20 * np.log10(np.sqrt(np.mean(v**2)) / (np.sqrt(np.mean(m**2)) + 1e-12) + 1e-12)
    e = (v**2).sum(axis=1)
    k = len(e) // sr
    if k <= 0:
        return float(level), 0
    s = e[: k * sr].reshape(k, sr).sum(axis=1)
    w = min(60, k)
    c = np.concatenate([[0], np.cumsum(s)])
    return float(level), int(np.argmax(c[w:] - c[:-w]))


def tone(path):
    x, sr = sf.read(path, dtype="float32")
    x = x if x.ndim == 1 else x.mean(axis=1)
    size, hop = int(sr * 0.025), int(sr * 0.010)
    count = 1 + (len(x) - size) // hop
    if count < 100:
        return 0.0, 0.0
    f = np.fft.rfftfreq(512, 1 / sr)
    low, high, win = (f >= 80) & (f < 1000), f >= 1000, np.hanning(size).astype("float32")
    energy, bright = np.empty(count), np.empty(count)
    for o in range(0, count, 20000):  # in pieces, so a 15-minute song stays small in memory
        idx = np.arange(size)[None, :] + hop * np.arange(o, min(count, o + 20000))[:, None]
        p = np.abs(np.fft.rfft(x[idx] * win[None, :], 512, axis=1)) ** 2
        energy[o : o + len(p)] = p.sum(axis=1) + 1e-12
        bright[o : o + len(p)] = 10 * np.log10((p[:, high].sum(axis=1) + 1e-12) / (p[:, low].sum(axis=1) + 1e-12))
    db = 10 * np.log10(energy)
    on = db > np.percentile(db, 95) - 30
    return float(np.mean(bright[on] < -10) * 100), float(on.mean())


if __name__ == "__main__":
    level, start = level_and_start(sys.argv[1], sys.argv[2])
    dark, sounding = tone(sys.argv[3])
    print(json.dumps({"level": round(level, 1), "start": start, "dark": round(dark, 1), "sounding": round(sounding, 2), "score": round(dark - 40 * (sounding - 0.5), 1)}))
