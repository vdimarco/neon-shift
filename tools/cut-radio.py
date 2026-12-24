# Cut one take into atom clips: python3 cut-radio.py take.mp3 spans.json outdir name1 name2 ...
import json, subprocess, sys, os
src, spans, out = sys.argv[1], json.load(open(sys.argv[2])), sys.argv[3]
names = sys.argv[4:]
assert len(names) == len(spans), (len(names), len(spans))
os.makedirs(out, exist_ok=True)
for (a, b), name in zip(spans, names):
    dst = os.path.join(out, name + ".mp3")
    # A little air before, then trim the trailing silence the timestamps include.
    af = "silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.02,areverse,silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.04,areverse,afade=t=in:d=0.01"
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-ss", str(max(0, a - 0.06)), "-to", str(b + 0.05), "-i", src, "-af", af, "-ac", "1", "-ar", "24000", "-b:a", "40k", dst], check=True)
    d = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", dst], capture_output=True, text=True).stdout.strip()
    print(name, d)
