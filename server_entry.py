"""Container entry point: validated HTTPS configuration without shell interpolation."""
import os
from pathlib import Path
import sys
from urllib.parse import urlparse


def arguments():
    args = [sys.executable, str(Path(__file__).with_name('app.py')),
            '--host', '0.0.0.0', '--port', '8765', '--no-open']
    public = os.environ.get('RADAR_PUBLIC_URL', '').strip().rstrip('/')
    if public:
        parsed = urlparse(public)
        if parsed.scheme != 'https' or not parsed.hostname or parsed.username or parsed.password or parsed.path or parsed.query or parsed.fragment:
            raise ValueError('RADAR_PUBLIC_URL must be a root HTTPS origin')
        args.extend(['--secure-cookie', '--public-url', public])
    return args


if __name__ == '__main__':
    os.execv(sys.executable, arguments())
