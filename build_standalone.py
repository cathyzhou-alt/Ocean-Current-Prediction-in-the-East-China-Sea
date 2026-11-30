# -*- coding: utf-8 -*-
"""把 lantu-seaflow 的多文件站点打包成单文件 HTML（CSS/JS/数据全部内联）。"""
import io
import os
import re

BASE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "lantu-seaflow")
SRC = os.path.join(BASE, "index.html")
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "澜图-海流预报平台-单文件版.html")


def read(rel):
    with io.open(os.path.join(BASE, rel), "r", encoding="utf-8") as f:
        return f.read()


html = read("index.html")

# 1) 内联 CSS
css = read("assets/style.css")
html = re.sub(
    r'<link rel="stylesheet" href="assets/style\.css" />',
    "<style>\n" + css + "\n</style>",
    html,
)

# 2) 移除对单文件无效的外链（PWA 清单 / touch 图标）
html = re.sub(r'\n<link rel="manifest"[^>]*>', "", html)
html = re.sub(r'\n<link rel="apple-touch-icon"[^>]*>', "", html)

# 3) 内联所有脚本
def inline_script(m):
    src = m.group(1)
    code = read(src)
    return '<script data-src="%s">\n%s\n</script>' % (src, code)

html = re.sub(r'<script src="(assets/[^"]+)"></script>', inline_script, html)

# 4) 单文件不注册 Service Worker
html = re.sub(
    r"<script>\s*// 以 http\(s\) 打开时注册离线缓存.*?</script>",
    "<!-- 单文件版：不注册 Service Worker -->",
    html,
    flags=re.S,
)

with io.open(OUT, "w", encoding="utf-8") as f:
    f.write(html)

print("written:", OUT)
print("size: %.1f KB" % (os.path.getsize(OUT) / 1024.0))
print("remaining external refs:", re.findall(r'(?:src|href)="(?!data:)[^"]+"', html))
