# Cut a take of single words by its speech islands: python3 tools/cut-islands.py take-name url
import re, subprocess, sys, json
name, url = sys.argv[1], sys.argv[2]
voice, *names = subprocess.run(["node", "tools/take-names.mjs", name], capture_output=True, text=True, check=True).stdout.split()
src = f"/tmp/vox/{name}.mp3"
subprocess.run(["curl", "-sS", "-o", src, url], check=True)
dur = float(subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", src], capture_output=True, text=True).stdout)
for d in (0.3, 0.25, 0.2, 0.35, 0.4):
    r = subprocess.run(["ffmpeg", "-hide_banner", "-i", src, "-af", f"silencedetect=n=-36dB:d={d}", "-f", "null", "-"], capture_output=True, text=True).stderr
    s = [float(x) for x in re.findall(r"silence_start: ([\d.]+)", r)]
    e = [float(x) for x in re.findall(r"silence_end: ([\d.]+)", r)]
    # Speech islands lie between silences; drop tiny blips.
    edges = [0.0] + [x for pair in zip(s, e) for x in pair] + ([dur] if len(e) == len(s) else [])
    if len(s) > len(e): edges = [0.0] + [x for pair in zip(s, e + [dur]) for x in pair]
    isl = [(edges[i], edges[i + 1]) for i in range(0, len(edges) - 1, 2)]
    isl = [(a, b) for a, b in isl if b - a > 0.12]
    print("d", d, "islands", len(isl), "want", len(names))
    if len(isl) == len(names):
        json.dump(isl, open(f"/tmp/vox/{name}.spans.json", "w"))
        subprocess.run(["python3", "tools/cut-radio.py", src, f"/tmp/vox/{name}.spans.json", f"public/radio/{voice}", *names], check=True)
        break
else:
    sys.exit("no clean split")
