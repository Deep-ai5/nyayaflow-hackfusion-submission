"""Optional stills of synthetic workflows. No change to the normal test run."""
import os
from pathlib import Path


def capture_demo(page, name, anchor=None):
    if folder := os.environ.get('SMOKE_SCREENSHOTS'):
        if anchor is not None:
            anchor.evaluate('element => element.scrollIntoView({block:"center", behavior:"instant"})')
        page.evaluate('async () => { await document.fonts.ready; await new Promise(requestAnimationFrame) }')
        page.screenshot(path=Path(folder) / f'{name}.png', animations='disabled', caret='hide')
