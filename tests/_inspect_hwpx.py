#!/usr/bin/env python3
"""HWPX(zip) 안에 글자와 그림이 들어 있는지 본다 — E2E 검사용.

    python3 tests/_inspect_hwpx.py <파일.hwpx> <찾을 글자>

출력: {"ok": true, "png": true, "text": true, "bins": [...]} (JSON)
"""
import json
import sys
import zipfile

PNG = bytes([137, 80, 78, 71, 13, 10, 26, 10])


def main():
    path = sys.argv[1]
    needle = sys.argv[2] if len(sys.argv) > 2 else ''
    with zipfile.ZipFile(path) as archive:
        names = archive.namelist()
        text = ''
        for name in names:
            if name.startswith('Contents/') and name.endswith('.xml'):
                text += archive.read(name).decode('utf-8', 'ignore')
        bins = [name for name in names if name.startswith('BinData/')]
        png = False
        for name in bins:
            try:
                if archive.read(name)[:8] == PNG:
                    png = True
                    break
            except Exception:
                continue
    print(json.dumps({
        'ok': True,
        'png': png,
        'text': (needle in text) if needle else None,
        'bins': bins,
        'entries': len(names),
    }, ensure_ascii=False))


if __name__ == '__main__':
    main()
