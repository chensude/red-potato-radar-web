"""Only used by test_windows_services; creates no application data or requests."""
import json
from pathlib import Path
import subprocess
import sys
import time

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from radar.windows_services import WindowsJob


if __name__=='__main__':
    report=Path(sys.argv[1]);child_report=report.with_suffix('.child')
    if len(sys.argv)>2:
        child=subprocess.Popen([sys.executable,'-c','import time;time.sleep(60)'])
        child_report.write_text(str(child.pid))
    else:
        job=WindowsJob()
        child=subprocess.Popen([sys.executable,str(Path(__file__)),str(report),'child'])
        job.add(child)
        deadline=time.monotonic()+10
        while not child_report.exists() and time.monotonic()<deadline:time.sleep(.05)
        report.write_text(json.dumps([child.pid,int(child_report.read_text())]))
    time.sleep(60)
