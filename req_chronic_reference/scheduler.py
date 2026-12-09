"""Run a single due-task pass; invoke using the host's authorized scheduler."""
import os
import json
from pathlib import Path
from core import init,tick
from backup import Vault,key_from_env

def main():
    root=Path(os.environ.get("CDC_REFERENCE_HOME","./reference-work")).resolve()
    root.mkdir(parents=True,exist_ok=True)
    path=root/"data.sqlite"
    init(path)
    print(json.dumps({"imports":tick(path)},ensure_ascii=False))
    if os.environ.get("CDC_BACKUP_KEY"):
        print(json.dumps({"backups":Vault(root/"vault",key_from_env()).tick(path)},ensure_ascii=False))

if __name__=="__main__":
    main()
