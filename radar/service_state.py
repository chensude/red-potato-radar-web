"""Private readiness/stop files for a launcher and its own child processes."""
import json
import os
from pathlib import Path


def ready(variable, **details):
    value=os.environ.get(variable)
    if not value:return
    path=Path(value);path.parent.mkdir(parents=True,exist_ok=True)
    pending=path.with_suffix('.tmp')
    pending.write_text(json.dumps({'pid':os.getpid(),**details}),encoding='utf-8')
    os.replace(pending,path)


def stop_requested():
    value=os.environ.get('RADAR_SERVICE_STOP_FILE')
    return bool(value and Path(value).is_file())
