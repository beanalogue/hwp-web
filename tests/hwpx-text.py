#!/usr/bin/env python3
"""HWPX(zip) 안의 본문 글자를 뽑는다 — E2E 검사용.

    python3 tests/hwpx-text.py <파일.hwpx>
"""
import json
import re
import sys
import zipfile


def main() -> None:
    with zipfile.ZipFile(sys.argv[1]) as archive:
        texts = []
        for name in sorted(archive.namelist()):
            if name.startswith('Contents/') and name.endswith('.xml'):
                xml = archive.read(name).decode('utf-8', 'ignore')
                runs = re.findall(r'<[A-Za-z0-9]+:t(?:\s[^>]*)?>(.*?)</[A-Za-z0-9]+:t>', xml, re.S)
                if runs:
                    texts.append(''.join(runs))
        print(json.dumps({'text': '\n'.join(texts)}, ensure_ascii=False))


if __name__ == '__main__':
    main()
