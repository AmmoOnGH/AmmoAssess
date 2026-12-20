#!/usr/bin/env python3
"""Qbank generation steps. Only `upload` touches the network.

  pick N            choose N objectives with the fewest questions
  blind DRAFT       shuffle options; write DRAFT.shuffled.json and DRAFT.blind.json
  finalize DRAFT V  keep questions the blind checker (verdicts file V) passed
  upload [--dry-run] send everything in curriculum/outbox to the qbank
"""
import collections, json, pathlib, random, re, subprocess, sys, time

ROOT = pathlib.Path(__file__).resolve().parent.parent
CUR = ROOT / "curriculum"
OUTBOX, SENT = CUR / "outbox", CUR / "sent"
LETTERS = "ABCDE"


def read(p):
    return json.loads(pathlib.Path(p).read_text(encoding="utf-8"))


def write(p, value):
    pathlib.Path(p).write_text(json.dumps(value, indent=1, ensure_ascii=False), encoding="utf-8")


def is_core(lo):
    return lo["domain"] == "knowledge" and lo["year"] != "5"


def problems(q, los):
    out = []
    d = q.get("data", {})
    if q.get("lo_id") not in los:
        out.append("unknown lo_id")
    if sorted(d.get("options", {})) != list(LETTERS) or not all(d.get("options", {}).values()):
        out.append("needs options A-E")
    if d.get("answer") not in LETTERS:
        out.append("bad answer")
    for field in ("stem", "explanation", "system"):
        if not d.get(field):
            out.append("missing " + field)
    if re.search(r"\b(option|answer)\s+[A-E]\b", d.get("explanation", ""), re.I):
        out.append("explanation refers to an option letter, which shuffling would break")
    if d.get("kind") in ("management", "investigation") and not d.get("sources"):
        out.append("management/investigation question without a source")
    return out


def queued_counts():
    counts = collections.Counter()
    if (CUR / "coverage.json").exists():
        counts.update(read(CUR / "coverage.json"))
    for f in OUTBOX.glob("*.json"):
        counts.update(q["lo_id"] for q in read(f))
    return counts


# GP, Medicine and Surgery are finished before anything else.
UNIT_ORDER = ["General Practice", "Medicine", "Surgery",
              "Obstetrics & Gynaecology", "Paediatrics", "Psychiatry", "Ophthalmology"]
PER_LO = 3
# GP starts at its first clinical topic; the general objectives before it come last of all.
FIRST_LO = "GP-053"


def pick(n):
    """The next n objectives, in order, that have fewer than PER_LO questions."""
    counts = queued_counts()

    def order(lo):
        deferred = lo["unit"] == "General Practice" and lo["id"] < FIRST_LO
        return (deferred, UNIT_ORDER.index(lo["unit"]), lo["id"])

    los = sorted(read(CUR / "los.json"), key=order)
    for lo in [lo for lo in los if counts[lo["id"]] < PER_LO][:n]:
        print(f'{lo["id"]} | {lo["unit"]} | {lo["topic"]} | {lo["domain"]} {lo["year"]} | '
              f'write {PER_LO - counts[lo["id"]]} | {lo["title"][:700]}')


def blind(draft):
    los = {lo["id"] for lo in read(CUR / "los.json")}
    qs = read(draft)
    for i, q in enumerate(qs, 1):
        bad = problems(q, los)
        if bad:
            sys.exit(f"question {i}: {'; '.join(bad)}")
        d = q["data"]
        order = random.sample(LETTERS, len(LETTERS))
        options = {new: d["options"][old] for new, old in zip(LETTERS, order)}
        d["answer"] = LETTERS[order.index(d["answer"])]
        d["options"] = options
    write(draft.replace(".json", ".shuffled.json"), qs)
    write(draft.replace(".json", ".blind.json"),
          [{"n": i, "stem": q["data"]["stem"], "options": q["data"]["options"]} for i, q in enumerate(qs, 1)])
    print(len(qs), "questions ready for the blind check")


def finalize(draft, verdicts):
    qs = read(draft.replace(".json", ".shuffled.json"))
    marks = {v["n"]: v for v in read(verdicts)}
    kept, dropped = [], []
    for i, q in enumerate(qs, 1):
        v = marks.get(i)
        ok = v and v["answer"] == q["data"]["answer"] and v["only_one_defensible"] and not v.get("error")
        ok = ok and v.get("steps", 0) >= 2 and v.get("est_pct", 100) <= 75
        (kept if ok else dropped).append(q)
        if not ok:
            print(f"rejected {i} ({q['lo_id']}): key {q['data']['answer']}, checker {v}")
    OUTBOX.mkdir(exist_ok=True)
    out = OUTBOX / time.strftime("%Y%m%d-%H%M%S.json")
    write(out, kept)
    print(f"passed {len(kept)}/{len(qs)} -> {out.relative_to(ROOT)}")


def upload(dry_run):
    los = {lo["id"] for lo in read(CUR / "los.json")}
    files = sorted(OUTBOX.glob("*.json"))
    if not files:
        sys.exit("Nothing waiting in curriculum/outbox.")
    batches = [(f, read(f)) for f in files]
    for f, qs in batches:
        for i, q in enumerate(qs, 1):
            bad = problems(q, los)
            if bad:
                sys.exit(f"{f.name} question {i}: {'; '.join(bad)}")
    total = sum(len(qs) for _, qs in batches)
    if dry_run:
        print(f"Dry run: {total} questions in {len(files)} file(s) are valid. Nothing was sent.")
        return

    app = (ROOT / "src/App.jsx").read_text(encoding="utf-8")
    url = re.search(r'const SB_URL = "([^"]+)"', app).group(1)
    key = re.search(r'const SB_KEY = "([^"]+)"', app).group(1)
    password = next((l.split("=", 1)[1] for l in (ROOT / ".env.local").read_text(encoding="utf-8").splitlines()
                     if l.startswith("GEN_PASSWORD=")), "")

    def call(path, token=None, body=None):
        cmd = ["curl", "-sS", "-w", "\n%{http_code}", url + path, "-H", "apikey: " + key]
        if token:
            cmd += ["-H", "Authorization: Bearer " + token]
        if body is not None:
            cmd += ["-H", "Content-Type: application/json", "-H", "Prefer: return=minimal", "--data-binary", "@-"]
        r = subprocess.run(cmd, input=None if body is None else json.dumps(body), capture_output=True, text=True)
        if r.returncode:
            sys.exit("Could not reach Supabase: " + r.stderr.strip())
        text, code = r.stdout.rsplit("\n", 1)
        if int(code) >= 300:
            sys.exit(f"Supabase refused ({code}): {text[:300]}")
        return json.loads(text) if text else None

    token = call("/auth/v1/token?grant_type=password",
                 body={"email": "generator@ammo-assess.local", "password": password})["access_token"]

    def existing():
        rows = []
        while True:
            page = call(f"/rest/v1/qbank_questions?select=lo_id,retired,stem:data->>stem&order=id&limit=1000&offset={len(rows)}", token)
            rows += page
            if len(page) < 1000:
                return rows

    stems = {r["stem"] for r in existing()}
    SENT.mkdir(exist_ok=True)
    added = 0
    for f, qs in batches:
        new = [{"lo_id": q["lo_id"], "data": q["data"]} for q in qs if q["data"]["stem"] not in stems]
        if new:
            call("/rest/v1/qbank_questions", token, new)
        stems.update(q["data"]["stem"] for q in new)
        added += len(new)
        f.rename(SENT / f.name)
    rows = existing()
    write(CUR / "coverage.json", collections.Counter(r["lo_id"] for r in rows if not r["retired"]))
    print(f"Added {added} questions ({total - added} already there). The qbank now holds {len(rows)}.")


if __name__ == "__main__":
    a = sys.argv[1:]
    if a[:1] == ["pick"]:
        pick(int(a[1]))
    elif a[:1] == ["blind"]:
        blind(a[1])
    elif a[:1] == ["finalize"]:
        finalize(a[1], a[2])
    elif a[:1] == ["upload"]:
        upload("--dry-run" in a)
    else:
        sys.exit(__doc__)
