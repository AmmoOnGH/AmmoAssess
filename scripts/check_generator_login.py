#!/usr/bin/env python3
"""Check that the generator login in .env.local works. Reads only; changes nothing."""
import json, pathlib, re, subprocess, sys

root = pathlib.Path(__file__).resolve().parent.parent
app = (root / "src/App.jsx").read_text(encoding="utf-8")
url = re.search(r'const SB_URL = "([^"]+)"', app).group(1)
key = re.search(r'const SB_KEY = "([^"]+)"', app).group(1)

env = root / ".env.local"
if not env.exists():
    sys.exit("No .env.local file. Run the password command first.")
password = next((l.split("=", 1)[1] for l in env.read_text(encoding="utf-8").splitlines()
                 if l.startswith("GEN_PASSWORD=")), "")
if not password:
    sys.exit("GEN_PASSWORD is empty. Run the password command again.")


def call(path, token=None, body=None):
    cmd = ["curl", "-sS", "-w", "\n%{http_code}", url + path, "-H", "apikey: " + key]
    if token:
        cmd += ["-H", "Authorization: Bearer " + token]
    if body is not None:  # sent on stdin so the password is not in the process list
        cmd += ["-H", "Content-Type: application/json", "--data-binary", "@-"]
    out = subprocess.run(cmd, input=json.dumps(body) if body is not None else None,
                         capture_output=True, text=True)
    if out.returncode:
        sys.exit("Could not reach Supabase: " + out.stderr.strip())
    text, code = out.stdout.rsplit("\n", 1)
    return int(code), json.loads(text or "null")


code, res = call("/auth/v1/token?grant_type=password",
                 body={"email": "generator@ammo-assess.local", "password": password})
if code != 200:
    sys.exit("Login failed: " + str(res.get("msg") or res.get("error_description") or code))

code, rows = call("/rest/v1/profiles?select=role&id=eq." + res["user"]["id"], token=res["access_token"])
role = rows[0]["role"] if code == 200 and rows else "unknown"
if role != "generator":
    sys.exit(f"Password works, but the role is '{role}'. Run the role update in the SQL editor.")

code, _ = call("/rest/v1/qbank_los?select=id&limit=1", token=res["access_token"])
print("Login works and the role is generator." + ("" if code == 200 else f" Reading objectives failed ({code})."))
