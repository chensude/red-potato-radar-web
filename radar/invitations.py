"""Recoverable invitation links for administrators; no plaintext tokens in SQL."""
import os
import time
from cryptography.fernet import Fernet,InvalidToken


def cipher(data):
    path=data/'secrets'/'invitations.key';path.parent.mkdir(parents=True,exist_ok=True)
    try:fd=os.open(path,os.O_WRONLY|os.O_CREAT|os.O_EXCL,0o600)
    except FileExistsError:pass
    else:
        with os.fdopen(fd,'wb') as output:output.write(Fernet.generate_key())
    for _ in range(10):
        key=path.read_bytes()
        if len(key)==44:return Fernet(key)
        time.sleep(.05)
    raise ValueError('邀请密钥未就绪，请重试')


def seal(data,code):return cipher(data).encrypt(code.encode()).decode()


def unseal(data,value):
    # Never create a new key when the original backup key is missing.
    if not (data/'secrets'/'invitations.key').is_file():raise ValueError('邀请密钥缺失，请换新链接')
    try:return cipher(data).decrypt(value.encode()).decode()
    except (InvalidToken,ValueError):raise ValueError('原邀请链接无法读取，请换新链接') from None
