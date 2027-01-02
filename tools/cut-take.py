# python3 tools/cut-take.py take-name url first last "a,b a,b ..."
import json, subprocess, sys
name, url, first, last, pauses = sys.argv[1], sys.argv[2], float(sys.argv[3]), float(sys.argv[4]), sys.argv[5]
p = [tuple(map(float, x.split(","))) for x in pauses.split()]
voice, *names = subprocess.run(["node", "tools/take-names.mjs", name], capture_output=True, text=True, check=True).stdout.split()
starts = [first] + [b for _, b in p]
ends = [a for a, _ in p] + [last]
spans = list(zip(starts, ends))
assert len(spans) == len(names), (len(spans), len(names))
src = f"/tmp/vox/{name}.mp3"
subprocess.run(["curl", "-sS", "-o", src, url], check=True)
json.dump(spans, open(f"/tmp/vox/{name}.spans.json", "w"))
subprocess.run(["python3", "tools/cut-radio.py", src, f"/tmp/vox/{name}.spans.json", f"public/radio/{voice}", *names], check=True)
