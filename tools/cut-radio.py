# Cut one take into atom clips: python3 cut-radio.py take.mp3 spans.json outdir name1 name2 ...
import json, re, subprocess, sys, os
src, spans, out = sys.argv[1], json.load(open(sys.argv[2])), sys.argv[3]
names = sys.argv[4:]
assert len(names) == len(spans), (len(names), len(spans))
os.makedirs(out, exist_ok=True)

def speech_end(a, b):
    """End of the speech in [a, b]: drop a long silence and any blip after it."""
    r = subprocess.run(["ffmpeg", "-hide_banner", "-ss", str(a), "-to", str(b), "-i", src, "-af", "silencedetect=n=-36dB:d=0.22", "-f", "null", "-"], capture_output=True, text=True).stderr
    starts = [float(x) for x in re.findall(r"silence_start: ([\d.]+)", r)]
    ends = [float(x) for x in re.findall(r"silence_end: ([\d.]+)", r)]
    # Only a silence near the end counts: what follows it is a blip, not words.
    for i in range(len(starts) - 1, -1, -1):
        s, e = starts[i], ends[i] if i < len(ends) else (b - a)
        if s > 0.2 and (b - a) - e < 0.3:
            return a + s + 0.06
        break
    return b

for (a, b), name in zip(spans, names):
    dst = os.path.join(out, name + ".mp3")
    a0 = max(0, a - 0.06)
    b1 = speech_end(a0, b + 0.05)
    af = "silenceremove=start_periods=1:start_threshold=-36dB:start_silence=0.02,afade=t=in:d=0.01,afade=t=out:st=%.3f:d=0.04" % max(0, b1 - a0 - 0.06)
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-ss", str(a0), "-to", str(b1), "-i", src, "-af", af, "-ac", "1", "-ar", "24000", "-b:a", "40k", dst], check=True)
    d = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", dst], capture_output=True, text=True).stdout.strip()
    print(name, d)
