"""Fetches and builds Étude's multi-genre real-audio benchmark suite in research/.cache/real_bench/.

Splits (strict Dev vs. Held-Out Test):
  - English Pop (RWC-P):     dev=[RWC_P081, RWC_P082, RWC_P088], test=[RWC_P086, RWC_P084]
  - Classical Orchestra (C): dev=[RWC_C002, RWC_C003, RWC_C013], test=[RWC_C001, RWC_C006]
  - Genre / Jazz (G, J):     dev=[RWC_G025, RWC_J001],           test=[RWC_G007, RWC_G046]
  - Real Solo Vocals:        dev=[vocadito_2, vocadito_6, vocadito_13], test=[vocadito_10, vocadito_35]
  - Arabic Maqam Ensembles:  dev=[arab_bayati_takht, arab_rast_mod_hijaz, arab_samai_10_8],
                             test=[arab_saba_takht, arab_pop_hijaz_modern]

Nothing copyrighted or large is committed: everything lands in gitignored research/.cache/real_bench/.
Also supports custom user recordings via --custom-dir (pairs of <name>.mp3/.wav + <name>.mid).
"""
import csv, io, json, math, os, shutil, struct, subprocess, sys, tempfile, zipfile
from pathlib import Path
import numpy as np
import mido
import imageio_ffmpeg

ROOT = Path(__file__).resolve().parent.parent
CACHE = ROOT / 'research' / '.cache'
OUT = CACHE / 'real_bench'
RWC_ANN = CACHE / 'rwc-annotations' / '01_annotations_preprocessed'
VOC_DIR = CACHE / 'vocadito'
FFMPEG = imageio_ffmpeg.get_ffmpeg_exe()
SR = 44100
CLIP_SEC = 45.0

ZENODO_ZIPS = {
    'RWC-P': 'https://zenodo.org/records/18656623/files/RWC-P.zip?download=1',
    'RWC-C': 'https://zenodo.org/records/18656623/files/RWC-C.zip?download=1',
    'RWC-G': 'https://zenodo.org/records/18656623/files/RWC-G.zip?download=1',
    'RWC-J': 'https://zenodo.org/records/18656623/files/RWC-J.zip?download=1',
}

RWC_SPECS = [
    # (id, coll, category, split, start_sec, dur_sec, kind)
    ('RWC_P081', 'RWC-P', 'pop',       'dev',  0.0, 45.0, 'auto'),
    ('RWC_P082', 'RWC-P', 'pop',       'dev',  0.0, 45.0, 'auto'),
    ('RWC_P088', 'RWC-P', 'pop',       'dev',  0.0, 45.0, 'auto'),
    ('RWC_P086', 'RWC-P', 'pop',       'test', 0.0, 45.0, 'auto'),
    ('RWC_P084', 'RWC-P', 'pop',       'test', 0.0, 45.0, 'auto'),
    ('RWC_C002', 'RWC-C', 'orchestra', 'dev',  0.0, 45.0, 'mix'),
    ('RWC_C003', 'RWC-C', 'orchestra', 'dev',  0.0, 45.0, 'mix'),
    ('RWC_C013', 'RWC-C', 'orchestra', 'dev',  0.0, 45.0, 'mix'),
    ('RWC_C001', 'RWC-C', 'orchestra', 'test', 0.0, 45.0, 'mix'),
    ('RWC_C006', 'RWC-C', 'orchestra', 'test', 0.0, 45.0, 'mix'),
    ('RWC_G025', 'RWC-G', 'genre',     'dev',  0.0, 45.0, 'auto'),
    ('RWC_J001', 'RWC-J', 'piano',     'dev',  0.0, 45.0, 'auto'),
    ('RWC_G007', 'RWC-G', 'genre',     'test', 0.0, 45.0, 'auto'),
    ('RWC_G046', 'RWC-G', 'genre',     'test', 0.0, 45.0, 'mix'),
]

VOCADITO_SPECS = [
    (2,  'dev'),
    (6,  'dev'),
    (13, 'dev'),
    (10, 'test'),
    (35, 'test'),
]


class CurlRangeZip(io.RawIOBase):
    """Read individual entries from a multi-GB remote ZIP using HTTP Range requests."""
    def __init__(self, url, tail_bytes=262144):
        self.url = url
        hdr = subprocess.check_output(
            ['curl', '-sSL', '--retry', '3', '--retry-delay', '2', '-D', '-', '-o', '/dev/null', '-r', '0-0', url]
        ).decode(errors='ignore')
        cr_lines = [l for l in hdr.splitlines() if l.lower().startswith('content-range:')]
        if not cr_lines:
            raise RuntimeError(f'No Content-Range from {url}')
        self.size = int(cr_lines[-1].split('/')[-1].strip())
        self.pos = 0
        self.tail_start = max(0, self.size - tail_bytes)
        self.tail = self._fetch(self.tail_start, self.size - 1)

    def _fetch(self, a, b):
        return subprocess.check_output(
            ['curl', '-sSL', '--retry', '4', '--retry-delay', '2', '--max-time', '180', '-r', f'{a}-{b}', self.url]
        )

    def readable(self): return True
    def seekable(self): return True
    def tell(self): return self.pos

    def seek(self, offset, whence=io.SEEK_SET):
        if whence == io.SEEK_SET: self.pos = offset
        elif whence == io.SEEK_CUR: self.pos += offset
        elif whence == io.SEEK_END: self.pos = self.size + offset
        return self.pos

    def read(self, n=-1):
        if n == 0 or self.pos >= self.size: return b''
        end = self.size if n < 0 else min(self.size, self.pos + n)
        if self.pos >= self.tail_start:
            data = self.tail[self.pos - self.tail_start:end - self.tail_start]
            self.pos += len(data)
            return data
        data = self._fetch(self.pos, end - 1)
        self.pos += len(data)
        return data


def extract_zip_clip(zf, rf, member, dst_wav, start_sec, dur_sec):
    """Extract a clip from a remote ZIP member; for stored WAVs, only fetch the needed prefix!"""
    info = zf.getinfo(member)
    # If stored (uncompressed WAV), fetch only header + needed PCM bytes!
    if info.compress_type == zipfile.ZIP_STORED:
        # Read local file header (30 bytes + name/extra) to locate exact data offset
        lh = rf._fetch(info.header_offset, info.header_offset + 29)
        _, _, _, _, _, _, _, _, _, nlen, elen = struct.unpack('<IHHHHHIIIHH', lh)
        data_off = info.header_offset + 30 + nlen + elen
        # Stereo 16-bit 44.1kHz is 176,400 bytes/sec; add generous headroom (512KB) for headers/24-bit
        need_bytes = min(info.file_size, int((start_sec + dur_sec + 3.0) * 44100 * 4 * 2) + 524288)
        raw = rf._fetch(data_off, data_off + need_bytes - 1)
        with tempfile.NamedTemporaryFile(suffix='.wav', delete=False) as tf:
            tf.write(raw)
            tmp = tf.name
        try:
            subprocess.run(
                [FFMPEG, '-y', '-v', 'error', '-ss', str(start_sec), '-t', str(dur_sec),
                 '-i', tmp, '-ac', '2', '-ar', str(SR), '-c:a', 'pcm_s16le', str(dst_wav)],
                check=True,
            )
        finally:
            os.unlink(tmp)
    else:
        raw = zf.read(member)
        with tempfile.NamedTemporaryFile(suffix=Path(member).suffix, delete=False) as tf:
            tf.write(raw)
            tmp = tf.name
        try:
            subprocess.run(
                [FFMPEG, '-y', '-v', 'error', '-ss', str(start_sec), '-t', str(dur_sec),
                 '-i', tmp, '-ac', '2', '-ar', str(SR), '-c:a', 'pcm_s16le', str(dst_wav)],
                check=True,
            )
        finally:
            os.unlink(tmp)


def parse_midi_truth(mid_path, start_sec, dur_sec, vocal_track_no=None, vocal_semi_off=0):
    """Parse aligned MIDI into exact onset/offset note events in [start_sec, start_sec + dur_sec]."""
    mid = mido.MidiFile(str(mid_path))
    tpb = mid.ticks_per_beat
    # Build global tempo map from all tracks
    tempo_events = []
    for tr in mid.tracks:
        tick = 0
        for msg in tr:
            tick += msg.time
            if msg.type == 'set_tempo':
                tempo_events.append((tick, msg.tempo))
    tempo_events.sort(key=lambda x: x[0])
    if not tempo_events or tempo_events[0][0] > 0:
        tempo_events.insert(0, (0, 500000))

    def tick_to_sec(target):
        sec, last_t, us = 0.0, 0, tempo_events[0][1]
        for t, u in tempo_events:
            if t >= target: break
            sec += ((t - last_t) / tpb) * (us / 1e6)
            last_t, us = t, u
        return sec + ((target - last_t) / tpb) * (us / 1e6)

    notes, mel_notes = [], []
    end_sec = start_sec + dur_sec
    for ti, tr in enumerate(mid.tracks):
        tick = 0
        open_notes = {}
        prog = 0
        for msg in tr:
            tick += msg.time
            if msg.type == 'program_change':
                prog = msg.program
            elif msg.type in ('note_on', 'note_off'):
                ch = getattr(msg, 'channel', 0)
                if ch == 9: continue  # skip drums
                k = (ch, msg.note)
                if msg.type == 'note_on' and msg.velocity > 0:
                    open_notes.setdefault(k, []).append((tick, msg.velocity))
                else:
                    q = open_notes.get(k)
                    if q:
                        t0, vel = q.pop(0)
                        s0, s1 = tick_to_sec(t0), tick_to_sec(tick)
                        if s0 >= start_sec - 0.02 and s0 < end_sec - 0.1 and s1 > s0 + 0.02:
                            ev = dict(
                                midi=int(msg.note),
                                start=round(max(0.0, s0 - start_sec), 4),
                                dur=round(min(dur_sec - max(0.0, s0 - start_sec), s1 - s0), 4),
                                vel=int(vel),
                                track=ti,
                                program=int(prog),
                            )
                            if vocal_track_no is not None and ti == vocal_track_no:
                                mel_ev = dict(ev, midi=int(msg.note + vocal_semi_off))
                                mel_notes.append(mel_ev)
                                notes.append(mel_ev)
                            else:
                                notes.append(ev)
    notes.sort(key=lambda x: (x['start'], x['midi']))
    mel_notes.sort(key=lambda x: (x['start'], x['midi']))
    return notes, mel_notes


def parse_rwc_beats(path, start_sec, dur_sec):
    beats, downbeats = [], []
    if not path.exists(): return beats, downbeats, None, 4
    with open(path) as f:
        r = csv.DictReader(f, delimiter=';')
        counts = []
        for row in r:
            t = float(row['t'])
            b = int(float(row['beat']))
            if start_sec <= t < start_sec + dur_sec:
                beats.append(round(t - start_sec, 4))
                if b == 1: downbeats.append(round(t - start_sec, 4))
                counts.append(b)
    bpm = None
    if len(beats) >= 4:
        diffs = np.diff(beats)
        med = float(np.median(diffs))
        if med > 0: bpm = round(60.0 / med, 2)
    meter = max(counts) if counts else 4
    return beats, downbeats, bpm, int(meter)


def parse_rwc_chords(path, start_sec, dur_sec):
    chords = []
    if not path.exists(): return chords
    with open(path) as f:
        for row in csv.DictReader(f, delimiter=';'):
            a, b, ch = float(row['t_start']), float(row['t_end']), row['chord'].strip()
            if b <= start_sec or a >= start_sec + dur_sec: continue
            chords.append([round(max(0.0, a - start_sec), 4), round(min(dur_sec, b - start_sec), 4), ch])
    return chords


def parse_rwc_melody_f0(path, start_sec, dur_sec):
    pts = []
    if not path.exists(): return pts
    with open(path) as f:
        for row in csv.DictReader(f, delimiter=';'):
            t, hz = float(row['t']), float(row['f0'])
            if start_sec <= t < start_sec + dur_sec and hz > 30:
                pts.append([round(t - start_sec, 3), round(hz, 2)])
    return pts


def write_wav(path, stereo):
    stereo = np.clip(stereo, -1.0, 1.0)
    import wave
    with wave.open(str(path), 'wb') as w:
        w.setnchannels(2)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes((stereo.T * 32767).astype('<i2').tobytes())


# ---------------- Realistic Arabic Maqam Multi-Instrument Benchmark ----------------
def _room_reverb(x, rt60=0.45, wet=0.22, seed=0):
    from scipy.signal import fftconvolve
    rng = np.random.default_rng(seed)
    L = int(rt60 * SR)
    ir = rng.standard_normal(L).astype(np.float32) * (10.0 ** (-3.0 * np.arange(L) / L))
    ir[:int(0.012 * SR)] = 0
    ir /= np.sqrt((ir ** 2).sum() + 1e-9)
    out = np.zeros_like(x)
    for c in range(2):
        r = fftconvolve(x[c], ir)[:x.shape[1]]
        out[c] = x[c] * (1 - wet) + r * wet
    return out


def _synth_voice_line(notes, n, tune_cents=0.0, vib_cents=42.0, glide=0.045, formants=(650, 1250, 2600), seed=1):
    """Rich formant-shaped expressive singing voice with portamento, delayed vibrato & breath."""
    from scipy.signal import butter, sosfilt
    rng = np.random.default_rng(seed)
    y = np.zeros(n, np.float32)
    ph = np.zeros(14, np.float64)
    prev_c = None
    vp = 0.0
    for nt in notes:
        i0 = int(nt['start'] * SR)
        i1 = min(n, int((nt['start'] + nt['dur']) * SR))
        if i1 <= i0: continue
        L = i1 - i0
        t = np.arange(L, dtype=np.float64) / SR
        tgt = nt['midi'] * 100.0 + nt.get('cents', 0.0) + tune_cents + rng.normal(0, 4.0)
        c = np.full(L, tgt, np.float64)
        if prev_c is not None and abs(prev_c - tgt) < 900:
            c += (prev_c - tgt) * np.exp(-t / glide)
        vib_env = np.clip((t - 0.14) * 4.5, 0.0, 1.0)
        c += vib_cents * vib_env * np.sin(vp + 2 * np.pi * 5.7 * t)
        vp = (vp + 2 * np.pi * 5.7 * (L / SR)) % (2 * np.pi)
        f0 = 440.0 * (2.0 ** ((c - 6900.0) / 1200.0))
        sig = np.zeros(L, np.float64)
        for h in range(1, 15):
            hf = f0 * h
            dph = 2 * np.pi * hf / SR
            p = ph[h - 1] + np.cumsum(dph)
            ph[h - 1] = p[-1] % (2 * np.pi)
            # Formant envelope around singing vowel peaks
            amp = (1.0 / (h ** 0.85)) * (
                0.35
                + 0.9 * np.exp(-0.5 * ((hf - formants[0]) / 260.0) ** 2)
                + 0.65 * np.exp(-0.5 * ((hf - formants[1]) / 380.0) ** 2)
                + 0.4 * np.exp(-0.5 * ((hf - formants[2]) / 550.0) ** 2)
            )
            amp *= (hf < 9500.0)
            sig += amp * np.sin(p)
        atk = np.minimum(1.0, t / 0.045)
        rel = np.minimum(1.0, (L - np.arange(L)) / (0.04 * SR))
        y[i0:i1] += (sig * atk * rel).astype(np.float32)
        prev_c = tgt
    y /= np.abs(y).max() + 1e-9
    return y


def _synth_oud(notes, n, tune_cents=0.0, seed=2):
    """Plucked wooden oud (double courses with slight detune, woody resonance, warm decay)."""
    rng = np.random.default_rng(seed)
    y = np.zeros(n, np.float32)
    for nt in notes:
        i0 = int(nt['start'] * SR)
        dur = max(nt['dur'], 0.35) + 0.25
        i1 = min(n, int((nt['start'] + dur) * SR))
        if i1 <= i0: continue
        L = i1 - i0
        t = np.arange(L, dtype=np.float64) / SR
        c = nt['midi'] * 100.0 + nt.get('cents', 0.0) + tune_cents
        f0 = 440.0 * (2.0 ** ((c - 6900.0) / 1200.0))
        sig = np.zeros(L, np.float64)
        for det in (-0.0015, 0.0015):  # double-course oud strings
            f = f0 * (1.0 + det)
            for h in range(1, 11):
                if f * h > 9000: break
                dec = 1.8 + 0.65 * h
                sig += (1.0 / (h ** 1.15)) * np.exp(-t * dec) * np.sin(2 * np.pi * f * h * t + rng.uniform(0, 6.28))
        # plectrum (risha) transient
        pluck = rng.standard_normal(min(L, int(0.012 * SR))) * np.exp(-np.arange(min(L, int(0.012 * SR))) / (0.003 * SR))
        sig[:len(pluck)] += pluck * 0.65
        atk = np.minimum(1.0, t / 0.004)
        y[i0:i1] += (sig * atk).astype(np.float32)
    y /= np.abs(y).max() + 1e-9
    return y


def _synth_strings(notes, n, tune_cents=0.0, seed=3):
    """Bowed Arabic violin/string section (slow attack, ensemble detune, warm vibrato)."""
    rng = np.random.default_rng(seed)
    y = np.zeros(n, np.float32)
    for nt in notes:
        i0 = int(nt['start'] * SR)
        i1 = min(n, int((nt['start'] + nt['dur'] + 0.08) * SR))
        if i1 <= i0: continue
        L = i1 - i0
        t = np.arange(L, dtype=np.float64) / SR
        c = nt['midi'] * 100.0 + nt.get('cents', 0.0) + tune_cents
        f0 = 440.0 * (2.0 ** ((c - 6900.0) / 1200.0))
        sig = np.zeros(L, np.float64)
        for dv in (-5.0, 0.0, 5.0):
            fv = f0 * (2.0 ** ((dv + 14.0 * np.sin(2 * np.pi * 5.2 * t + dv)) / 1200.0))
            p = np.cumsum(2 * np.pi * fv / SR)
            for h in range(1, 9):
                if f0 * h > 9500: break
                sig += (1.0 / (h ** 1.05)) * np.sin(h * p)
        atk = np.minimum(1.0, t / 0.085)
        rel = np.minimum(1.0, (L - np.arange(L)) / (0.07 * SR))
        y[i0:i1] += (sig * atk * rel).astype(np.float32)
    y /= np.abs(y).max() + 1e-9
    return y


def _synth_bass(notes, n, tune_cents=0.0):
    y = np.zeros(n, np.float32)
    for nt in notes:
        i0 = int(nt['start'] * SR)
        i1 = min(n, int((nt['start'] + nt['dur'] + 0.05) * SR))
        if i1 <= i0: continue
        L = i1 - i0
        t = np.arange(L, dtype=np.float64) / SR
        f0 = 440.0 * (2.0 ** ((nt['midi'] * 100.0 + tune_cents - 6900.0) / 1200.0))
        sig = np.sin(2 * np.pi * f0 * t) + 0.45 * np.sin(2 * np.pi * 2 * f0 * t) * np.exp(-t * 2.5) + 0.18 * np.sin(2 * np.pi * 3 * f0 * t) * np.exp(-t * 4.5)
        atk = np.minimum(1.0, t / 0.012)
        rel = np.minimum(1.0, (L - np.arange(L)) / (0.05 * SR))
        y[i0:i1] += (sig * atk * rel * np.exp(-t * 0.7)).astype(np.float32)
    y /= np.abs(y).max() + 1e-9
    return y


def _synth_darbuka_iqa(n, bpm, iqa_hits, bar_eighths, start_sec=0.5, seed=7):
    """Synthesizes Arabic darbuka + riq percussion pattern (Dum / Tak / ka)."""
    from scipy.signal import butter, sosfilt
    rng = np.random.default_rng(seed)
    y = np.zeros(n, np.float32)
    e8 = 30.0 / bpm  # eighth note in seconds
    bar_sec = bar_eighths * e8
    t_bar = start_sec
    beats, downbeats = [], []
    # For 4/4 (8 eighths): beats every 2 eighths; for 10/8: 3+2+2+3 or eighth pulse -> beats at quarter/eighth
    beat_step_e8 = 2 if bar_eighths % 2 == 0 and bar_eighths != 10 else 1
    while t_bar < n / SR - 0.5:
        downbeats.append(round(t_bar, 4))
        for b in range(0, bar_eighths, beat_step_e8):
            bt = t_bar + b * e8
            if bt < n / SR - 0.2:
                beats.append(round(bt, 4))
        for pos8, stroke in iqa_hits:
            t = t_bar + pos8 * e8
            i0 = int(t * SR)
            if i0 >= n - 2000: continue
            if stroke == 'D':
                L = min(n - i0, int(0.24 * SR))
                q = np.arange(L) / SR
                f = 82.0 + 48.0 * np.exp(-q * 35.0)
                s = np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-q * 11.0) * 1.1
                s += rng.standard_normal(L) * np.exp(-q * 70.0) * 0.22
                y[i0:i0 + L] += s.astype(np.float32)
            else:
                L = min(n - i0, int(0.08 * SR))
                q = np.arange(L) / SR
                amp = 0.7 if stroke == 'T' else 0.35
                nz = rng.standard_normal(L) * np.exp(-q * (42.0 if stroke == 'T' else 75.0))
                # rim + riq metallic shimmer
                s = (nz + 0.45 * np.sin(2 * np.pi * (460 if stroke == 'T' else 620) * q) * np.exp(-q * 48.0)) * amp
                y[i0:i0 + L] += s.astype(np.float32)
        t_bar += bar_sec
    y /= np.abs(y).max() + 1e-9
    return y, beats, downbeats


def q24_to_mc(q):
    if q % 2 == 0: return int(q // 2), 0
    up = (q + 1) // 2
    if up % 12 in (0, 2, 4, 5, 7, 9, 11): return int(up), -50
    return int((q - 1) // 2), 50


def build_arabic_benchmarks():
    """Builds 5 realistic multi-instrument Arabic Maqam recordings with exact 24-TET truth."""
    items = []
    out_dir = OUT / 'arabic'
    out_dir.mkdir(parents=True, exist_ok=True)

    def make_seq(q_list, bpm, t0=0.5):
        spq = 60.0 / bpm
        out, t = [], t0
        for q, dur_q in q_list:
            if q is not None:
                m, c = q24_to_mc(q)
                out.append(dict(midi=m, cents=c, start=round(t, 4), dur=round(dur_q * spq * 0.94, 4)))
            t += dur_q * spq
        return out, t

    # 1) arab_bayati_takht (DEV): Bayati on D4 (q=124: D4=124, E½b=127, F4=130, G4=134, A4=138, Bb4=140, C5=144, D5=148)
    # 8s INSTRUMENTAL OUD+VIOLIN INTRO before voice enters!
    bpm = 96.0
    intro_q = [
        (124, 1), (127, .5), (130, .5), (134, 1), (130, .5), (127, .5),
        (124, 1.5), (127, .5), (130, 1), (124, 1),
        (134, 1), (138, .5), (140, .5), (138, 1), (134, .5), (130, .5),
        (127, 1.5), (124, .5), (124, 2),
    ]  # 16 qn = 10.0 s instrumental intro!
    verse_q = [
        (124, .5), (127, .5), (130, 1), (134, 1.5), (130, .5),
        (127, 1), (130, .5), (127, .5), (124, 2),
        (130, 1), (134, 1), (138, 1.5), (140, .5),
        (138, 1), (134, .5), (130, .5), (127, 1), (124, 1),
        (138, 1), (140, .5), (144, .5), (148, 1.5), (144, .5),
        (140, 1), (138, .5), (134, .5), (130, 1), (127, 1),
        (130, .5), (127, .5), (124, 1), (127, 1), (130, 1),
        (127, 1.5), (124, .5), (124, 2),
    ]
    oud_intro, t_v = make_seq(intro_q, bpm, 0.5)
    voc_notes, t_end = make_seq(verse_q, bpm, t_v)
    oud_all = oud_intro + [dict(n, dur=min(n['dur'], 0.35)) for n in voc_notes[::2]]
    bass_notes = [dict(midi=50 if i % 2 == 0 else 57, cents=0, start=round(0.5 + i * 2 * (60 / bpm), 4), dur=round(1.8 * (60 / bpm), 4)) for i in range(int((t_end - 0.5) / (2 * 60 / bpm)))]
    n = int((t_end + 1.0) * SR)
    y_oud = _synth_oud(oud_all, n, tune_cents=-15.0, seed=11)
    y_str = _synth_strings(oud_intro, n, tune_cents=-15.0, seed=12)
    y_voc = _synth_voice_line(voc_notes, n, tune_cents=-15.0, vib_cents=40.0, seed=13)
    y_bas = _synth_bass(bass_notes, n, tune_cents=-15.0)
    y_dr, bts, dbts = _synth_darbuka_iqa(n, bpm, [(0,'D'),(1,'T'),(3,'T'),(4,'D'),(6,'T')], 8, 0.5, seed=14)
    mix = np.stack([
        0.55 * y_voc + 0.42 * y_oud + 0.25 * y_str + 0.35 * y_bas + 0.32 * y_dr,
        0.55 * y_voc + 0.32 * y_oud + 0.35 * y_str + 0.35 * y_bas + 0.32 * y_dr,
    ])
    mix = _room_reverb(mix, rt60=0.45, wet=0.22, seed=15)
    mix /= np.abs(mix).max() * 1.08
    wav_p = out_dir / 'arab_bayati_takht.wav'
    write_wav(wav_p, mix)
    items.append(dict(
        id='arab_bayati_takht', category='arabic', split='dev', kind='auto',
        audio=str(wav_p), duration=round(n / SR, 3), bpm=bpm, meter=4, maqam='bayati', quarter=True,
        beats=bts, downbeats=dbts, melody=oud_intro + voc_notes, notes=oud_intro + voc_notes + bass_notes, chords=[],
    ))

    # 2) arab_rast_mod_hijaz (DEV): Rast on C4 (C=120, D=124, E½b=127, F=130, G=134, A=138, B½b=141, C5=144)
    #    modulating in section B to Hijaz on G4 (G=134, Ab=136, B=142, C5=144) + Baladi + -22c tuning!
    bpm = 88.0
    sec_a = [
        (120, 1), (124, .5), (127, .5), (130, 1), (134, 1),
        (138, 1), (141, .5), (144, .5), (141, 1), (138, 1),
        (134, 1.5), (130, .5), (127, 1), (124, 1),
        (127, 1), (124, .5), (120, .5), (120, 2),
    ]
    sec_b_hijaz = [
        (134, 1), (136, .5), (142, .5), (144, 1.5), (142, .5),
        (136, 1), (134, 1), (142, 1), (144, 1),
        (142, .5), (136, .5), (134, 1), (130, 1), (127, 1),
        (124, 1), (127, 1), (120, 2),
    ]
    voc2, t_end2 = make_seq(sec_a + sec_b_hijaz, bpm, 0.5)
    str2 = [dict(n, start=round(n['start'] + 0.01, 4)) for n in voc2]
    bas2 = [dict(midi=48 if i < 8 else 55 if i < 14 else 48, cents=0, start=round(0.5 + i * 2 * (60 / bpm), 4), dur=round(1.9 * (60 / bpm), 4)) for i in range(int((t_end2 - 0.5) / (2 * 60 / bpm)))]
    n2 = int((t_end2 + 1.0) * SR)
    y_v2 = _synth_voice_line(voc2, n2, tune_cents=-22.0, vib_cents=52.0, seed=21)
    y_s2 = _synth_strings(str2, n2, tune_cents=-22.0, seed=22)
    y_b2 = _synth_bass(bas2, n2, tune_cents=-22.0)
    y_d2, bts2, dbts2 = _synth_darbuka_iqa(n2, bpm, [(0,'D'),(1,'D'),(3,'T'),(4,'D'),(6,'T')], 8, 0.5, seed=23)
    mix2 = np.stack([
        0.58 * y_v2 + 0.34 * y_s2 + 0.35 * y_b2 + 0.30 * y_d2,
        0.58 * y_v2 + 0.40 * y_s2 + 0.35 * y_b2 + 0.30 * y_d2,
    ])
    mix2 = _room_reverb(mix2, rt60=0.55, wet=0.25, seed=24)
    mix2 /= np.abs(mix2).max() * 1.08
    wav_p2 = out_dir / 'arab_rast_mod_hijaz.wav'
    write_wav(wav_p2, mix2)
    items.append(dict(
        id='arab_rast_mod_hijaz', category='arabic', split='dev', kind='auto',
        audio=str(wav_p2), duration=round(n2 / SR, 3), bpm=bpm, meter=4, maqam='rast', quarter=True,
        beats=bts2, downbeats=dbts2, melody=voc2, notes=voc2 + bas2, chords=[],
    ))

    # 3) arab_samai_10_8 (DEV): Lamma Bada Yatathanna-style Nahawand on G in 10/8 Sama'i Thaqil!
    bpm = 132.0  # eighth-note = 132, quarter = 66 bpm (10/8 bar = 5 qn)
    # In qn units at bpm=66 (so 10/8 bar = 5.0 qn):
    bpm_q = 66.0
    lb_bar1 = [(134,1),(138,.25),(140,.25),(144,.25),(140,.25),(140,.25),(138,.25),(138,.25),(134,.25),(134,.25),(132,.25),(134,1),(124,.5)]
    lb_bar3 = [(144,1),(148,.5),(140,.75),(138,.25),(138,.25),(134,.25),(134,.25),(132,.25),(134,1),(138,.5)]
    lb_bar4 = [(156,1),(158,.5),(150,.75),(148,.25),(150,.25),(148,.25),(150,.25),(156,.25),(148,1),(150,.25),(148,.25)]
    lb_bar5 = [(144,1),(148,.25),(144,.25),(140,.75),(138,.25),(138,.25),(134,.25),(134,.25),(132,.25),(134,1),(124,.5)]
    lb_seq = lb_bar1 + lb_bar1 + lb_bar3 + lb_bar4 + lb_bar5
    voc3, t_end3 = make_seq(lb_seq, bpm_q, 0.5)
    oud3 = list(voc3)
    bas3 = []
    for bar_i in range(5):
        bt0 = 0.5 + bar_i * 5.0 * (60.0 / bpm_q)
        for p8, m in [(0, 43), (3, 50), (5, 43), (6, 43), (7, 50)]:
            bas3.append(dict(midi=m, cents=0, start=round(bt0 + p8 * 0.5 * (60.0 / bpm_q), 4), dur=round(0.45 * (60.0 / bpm_q), 4)))
    n3 = int((t_end3 + 1.0) * SR)
    y_v3 = _synth_voice_line(voc3, n3, tune_cents=0.0, vib_cents=32.0, seed=31)
    y_o3 = _synth_oud(oud3, n3, tune_cents=0.0, seed=32)
    y_b3 = _synth_bass(bas3, n3, tune_cents=0.0)
    y_d3, bts3, dbts3 = _synth_darbuka_iqa(n3, bpm_q, [(0,'D'),(3,'T'),(5,'D'),(6,'D'),(7,'T')], 10, 0.5, seed=33)
    mix3 = np.stack([
        0.55 * y_v3 + 0.38 * y_o3 + 0.36 * y_b3 + 0.34 * y_d3,
        0.55 * y_v3 + 0.34 * y_o3 + 0.36 * y_b3 + 0.34 * y_d3,
    ])
    mix3 = _room_reverb(mix3, rt60=0.4, wet=0.2, seed=34)
    mix3 /= np.abs(mix3).max() * 1.08
    wav_p3 = out_dir / 'arab_samai_10_8.wav'
    write_wav(wav_p3, mix3)
    items.append(dict(
        id='arab_samai_10_8', category='arabic', split='dev', kind='auto',
        audio=str(wav_p3), duration=round(n3 / SR, 3), bpm=bpm_q, meter=5, maqam='nahawand', quarter=False,
        beats=bts3, downbeats=dbts3, melody=voc3, notes=voc3 + bas3, chords=[],
    ))

    # 4) arab_saba_takht (TEST): Maqam Saba on D4 (D=124, E½b=127, F=130, Gb=132, A=138, Bb=140, C5=144)
    bpm = 78.0
    saba_intro = [(124,1),(127,.5),(130,.5),(132,1.5),(130,.5),(127,1),(124,1),(130,1),(127,1)]
    saba_voc = [
        (130,1),(132,1),(138,1.5),(132,.5),(130,1),(127,.5),(130,.5),(127,1),(124,1),
        (132,1),(138,.5),(140,.5),(144,1.5),(140,.5),(138,1),(132,1),(130,1),(127,1),
        (130,.5),(132,.5),(130,1),(127,1.5),(124,.5),(124,2),(127,1),(124,1),
    ]
    oud4, tv4 = make_seq(saba_intro, bpm, 0.5)
    voc4, te4 = make_seq(saba_voc, bpm, tv4)
    bas4 = [dict(midi=50, cents=0, start=round(0.5 + i * 4 * (60 / bpm), 4), dur=round(3.6 * (60 / bpm), 4)) for i in range(int((te4 - 0.5) / (4 * 60 / bpm)))]
    n4 = int((te4 + 1.0) * SR)
    y_o4 = _synth_oud(oud4 + voc4[::2], n4, tune_cents=-18.0, seed=41)
    y_v4 = _synth_voice_line(voc4, n4, tune_cents=-18.0, vib_cents=46.0, seed=42)
    y_b4 = _synth_bass(bas4, n4, tune_cents=-18.0)
    y_d4, bts4, dbts4 = _synth_darbuka_iqa(n4, bpm, [(0,'D'),(3,'T'),(5,'k'),(6,'T')], 8, 0.5, seed=43)
    mix4 = np.stack([
        0.55 * y_v4 + 0.44 * y_o4 + 0.34 * y_b4 + 0.28 * y_d4,
        0.55 * y_v4 + 0.36 * y_o4 + 0.34 * y_b4 + 0.28 * y_d4,
    ])
    mix4 = _room_reverb(mix4, rt60=0.5, wet=0.22, seed=44)
    mix4 /= np.abs(mix4).max() * 1.08
    wav_p4 = out_dir / 'arab_saba_takht.wav'
    write_wav(wav_p4, mix4)
    items.append(dict(
        id='arab_saba_takht', category='arabic', split='test', kind='auto',
        audio=str(wav_p4), duration=round(n4 / SR, 3), bpm=bpm, meter=4, maqam='saba', quarter=True,
        beats=bts4, downbeats=dbts4, melody=oud4 + voc4, notes=oud4 + voc4 + bas4, chords=[],
    ))

    # 5) arab_pop_hijaz_modern (TEST): Modern Arabic Pop in Hijaz on D (D=124, Eb=126, F#=132, G=134, A=138, Bb=140, C5=144)
    # 6s plucked hook intro + upbeat vocal verse + bass + Maqsum drums (112 bpm)
    bpm = 112.0
    hook_q = [(124,.5),(134,.5),(132,.5),(134,.5),(138,1),(140,.5),(138,.5),(134,1),(132,.5),(126,.5),(124,2)] * 2
    vpop_q = [
        (134,1),(138,.5),(140,.5),(138,1),(134,1),(132,1),(134,.5),(132,.5),(126,1),(124,1),
        (138,1),(140,.5),(144,.5),(140,1),(138,1),(134,1),(132,.5),(126,.5),(124,2),
        (124,.5),(126,.5),(132,1),(134,1),(138,1),(140,1),(138,.5),(134,.5),(132,2),
        (134,.5),(132,.5),(126,1),(132,1),(126,.5),(124,.5),(124,2),(None,1),(124,1),
    ]
    hook5, tv5 = make_seq(hook_q, bpm, 0.5)
    voc5, te5 = make_seq(vpop_q, bpm, tv5)
    bas5 = []
    for bi in range(int((te5 - 0.5) / (2 * 60 / bpm))):
        m = [50, 50, 51, 50, 55, 57, 51, 50][bi % 8]
        bas5.append(dict(midi=m, cents=0, start=round(0.5 + bi * 2 * (60 / bpm), 4), dur=round(1.7 * (60 / bpm), 4)))
    n5 = int((te5 + 1.0) * SR)
    y_o5 = _synth_oud(hook5, n5, tune_cents=0.0, seed=51)
    y_s5 = _synth_strings(hook5 + voc5[::3], n5, tune_cents=0.0, seed=52)
    y_v5 = _synth_voice_line(voc5, n5, tune_cents=0.0, vib_cents=28.0, seed=53)
    y_b5 = _synth_bass(bas5, n5, tune_cents=0.0)
    y_d5, bts5, dbts5 = _synth_darbuka_iqa(n5, bpm, [(0,'D'),(1,'T'),(3,'T'),(4,'D'),(6,'T')], 8, 0.5, seed=54)
    mix5 = np.stack([
        0.58 * y_v5 + 0.45 * y_o5 + 0.25 * y_s5 + 0.42 * y_b5 + 0.36 * y_d5,
        0.58 * y_v5 + 0.38 * y_o5 + 0.30 * y_s5 + 0.42 * y_b5 + 0.36 * y_d5,
    ])
    mix5 = _room_reverb(mix5, rt60=0.35, wet=0.18, seed=55)
    mix5 /= np.abs(mix5).max() * 1.08
    wav_p5 = out_dir / 'arab_pop_hijaz_modern.wav'
    write_wav(wav_p5, mix5)
    items.append(dict(
        id='arab_pop_hijaz_modern', category='arabic', split='test', kind='auto',
        audio=str(wav_p5), duration=round(n5 / SR, 3), bpm=bpm, meter=4, maqam='hijaz', quarter=False,
        beats=bts5, downbeats=dbts5, melody=hook5 + voc5, notes=hook5 + voc5 + bas5, chords=[],
    ))

    return items


def build_vocadito_benchmarks():
    items = []
    out_dir = OUT / 'vocadito'
    out_dir.mkdir(parents=True, exist_ok=True)
    for tid, split in VOCADITO_SPECS:
        src_wav = VOC_DIR / 'Audio' / f'vocadito_{tid}.wav'
        note_csv = VOC_DIR / 'Annotations' / 'Notes' / f'vocadito_{tid}_notesA1.csv'
        if not src_wav.exists() or not note_csv.exists(): continue
        dst_wav = out_dir / f'vocadito_{tid}.wav'
        if not dst_wav.exists():
            shutil.copyfile(src_wav, dst_wav)
        notes = []
        with open(note_csv) as f:
            for row in csv.reader(f):
                if len(row) < 3: continue
                t0, hz, dur = float(row[0]), float(row[1]), float(row[2])
                if hz <= 20: continue
                midi_f = 69.0 + 12.0 * math.log2(hz / 440.0)
                notes.append(dict(midi=int(round(midi_f)), start=round(t0, 4), dur=round(dur, 4), hz=round(hz, 2)))
        dur_tot = max((n['start'] + n['dur'] for n in notes), default=15.0) + 0.5
        items.append(dict(
            id=f'vocadito_{tid}', category='vocal', split=split, kind='solo',
            audio=str(dst_wav), duration=round(dur_tot, 2), bpm=None, meter=None, maqam=None, quarter=False,
            beats=[], downbeats=[], melody=notes, notes=notes, chords=[],
        ))
    return items


def build_rwc_benchmarks():
    items = []
    out_dir = OUT / 'rwc'
    out_dir.mkdir(parents=True, exist_ok=True)

    # Load vocal track mapping
    vmap = {}
    vm_path = RWC_ANN / 'MIDI_aligned' / 'metadata_mapping_vocals.csv'
    if vm_path.exists():
        with open(vm_path) as f:
            for row in csv.DictReader(f, delimiter=';'):
                if row.get('MIDITrackNo'):
                    vmap[row['RWCID']] = (int(row['MIDITrackNo']), int(row.get('SemitoneOffset') or 0))

    # Group by zip so we open each remote zip only once
    by_coll = {}
    for spec in RWC_SPECS:
        by_coll.setdefault(spec[1], []).append(spec)

    for coll, specs in by_coll.items():
        missing = [s for s in specs if not (out_dir / f'{s[0]}.wav').exists()]
        if missing:
            print(f'[fetch] Opening remote {coll}.zip for {len(missing)} clips...', flush=True)
            rf = CurlRangeZip(ZENODO_ZIPS[coll])
            zf = zipfile.ZipFile(rf)
            name_map = {Path(n).stem: n for n in zf.namelist() if n.lower().endswith('.wav')}
            for rid, _, _, _, s0, dur, _ in missing:
                member = name_map.get(rid)
                if not member:
                    print(f'  WARNING: {rid} not found in {coll}.zip', flush=True)
                    continue
                print(f'  extracting {rid} ({s0}..{s0+dur}s)...', flush=True)
                extract_zip_clip(zf, rf, member, out_dir / f'{rid}.wav', s0, dur)

        for rid, _, cat, split, s0, dur, kind in specs:
            wav_p = out_dir / f'{rid}.wav'
            if not wav_p.exists(): continue
            mid_p = RWC_ANN / 'MIDI_aligned' / coll / f'{rid}.mid'
            beat_p = RWC_ANN / 'beats' / coll / f'{rid}.csv'
            chord_p = RWC_ANN / 'chords' / coll / f'{rid}.csv'
            mel_p = RWC_ANN / 'melody' / coll / f'{rid}.csv'
            vt, voff = vmap.get(rid, (None, 0))
            notes, mel_notes = parse_midi_truth(mid_p, s0, dur, vt, voff) if mid_p.exists() else ([], [])
            bts, dbts, bpm, meter = parse_rwc_beats(beat_p, s0, dur)
            chords = parse_rwc_chords(chord_p, s0, dur)
            mel_f0 = parse_rwc_melody_f0(mel_p, s0, dur)
            items.append(dict(
                id=rid, category=cat, split=split, kind=kind,
                audio=str(wav_p), duration=dur, bpm=bpm, meter=meter, maqam=None, quarter=False,
                beats=bts, downbeats=dbts, melody=mel_notes, melody_f0=mel_f0, notes=notes, chords=chords,
            ))
    return items


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    all_items = []
    all_items += build_rwc_benchmarks()
    all_items += build_vocadito_benchmarks()
    all_items += build_arabic_benchmarks()
    manifest_p = OUT / 'manifest.json'
    with open(manifest_p, 'w') as f:
        json.dump(all_items, f, indent=1)
    print(f'\nBuilt benchmark manifest: {len(all_items)} tracks -> {manifest_p}')
    for it in all_items:
        print(f"  {it['split']:4s} | {it['category']:9s} | {it['id']:22s} | notes={len(it['notes']):4d} mel={len(it['melody']):3d} chords={len(it['chords']):2d} beats={len(it['beats']):3d} bpm={it['bpm']} q={it['quarter']}")


if __name__ == '__main__':
    main()
