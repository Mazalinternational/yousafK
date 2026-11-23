"""Check نادر خان current salary revisions and simulate totals."""
from __future__ import annotations

import sys
from pathlib import Path

import paramiko

sys.path.insert(0, str(Path(__file__).resolve().parent))
from vps_deploy import load_ssh_pkey

REMOTE = r'''
set -e
cd ~/backend
python3 <<'PY'
from pathlib import Path
import urllib.parse, subprocess, os, re
text = Path('.env').read_text(encoding='utf-8', errors='replace').replace('\r','')
m2 = re.search(r'^DIRECT_DATABASE_URL=(.+)$', text, re.M)
m1 = re.search(r'^DATABASE_URL=(.+)$', text, re.M)
raw = (m2 or m1).group(1).strip().strip('"').strip("'")
u = urllib.parse.urlparse(raw)
db = u.path.lstrip('/')
env = os.environ.copy()
env['PGPASSWORD'] = urllib.parse.unquote(u.password or '')
base = ['psql','-h', u.hostname or '127.0.0.1','-p', str(u.port or 5432),'-U', urllib.parse.unquote(u.username or ''),'-d', db,'-P','pager=off','-c']

def run(q):
    print('---')
    subprocess.check_call(base + [q], env=env)

run("SELECT id, name, monthly_salary, join_date FROM employees WHERE id=18;")
run("SELECT monthly_salary, effective_date FROM employee_salary_revisions WHERE employee_id=18 ORDER BY effective_date, id;")
run("SELECT SUM(amount)::text FROM employee_ledger_entries WHERE employee_id=18 AND entry_type='salary_payment';")
# confirm deployed fix marker
print('FIX_MARKER', open('dist/modules/employee/employee-salary-history.js', encoding='utf-8').read().count('replaceSalaryRevisionTimeline'))
PY
'''


def main() -> None:
    client = paramiko.SSHClient()
    client.set_missing_host_key_policy(paramiko.AutoAddPolicy())
    client.connect(
        "server1.shahhost.net",
        username="yousu687",
        pkey=load_ssh_pkey(),
        timeout=45,
        look_for_keys=False,
        allow_agent=False,
    )
    _, stdout, stderr = client.exec_command(REMOTE, timeout=60)
    print(stdout.read().decode("utf-8", errors="replace"))
    err = stderr.read().decode("utf-8", errors="replace")
    if err.strip():
        print("STDERR:", err[-2000:])
    client.close()


if __name__ == "__main__":
    main()
