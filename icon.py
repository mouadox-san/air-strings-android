# Renders the launcher icon: three strings of light, one being plucked.
from playwright.sync_api import sync_playwright
def svg(size, bg, k):
    glow=''.join(f'<g stroke="{c}"><path d="{d}" stroke-width="7" opacity=".22"/><path d="{d}" stroke-width="3.6" opacity=".55"/></g><path d="{d}" stroke="#fff" stroke-width="1.5"/>'
      + ''.join(f'<circle cx="{x}" cy="{y}" r="2.6" fill="#fff" stroke="{c}" stroke-width="1.4"/>' for x,y in e)
      for d,c,e in [("M31 40 L77 36","#aa78ff",[(31,40),(77,36)]),("M27 55 Q48 71 81 53","#ff5aa0",[(27,55),(81,53)]),("M31 73 L77 71","#ff8c46",[(31,73),(77,71)])])
    return f'<body style="margin:0;background:transparent"><svg xmlns="http://www.w3.org/2000/svg" width="{size}" height="{size}" viewBox="0 0 108 108" fill="none" stroke-linecap="round">{bg}<g transform="translate(54 54) scale({k}) translate(-54 -54)">{glow}</g></svg>'
with sync_playwright() as p:
    b=p.chromium.launch()
    for path,size,bg,k in [('res/drawable-xxxhdpi/ic_foreground.png',432,'',1),('res/mipmap-xxxhdpi/ic_launcher.png',192,'<rect width="108" height="108" rx="26" fill="#05060a"/>',1.45)]:
        g=b.new_page(viewport={'width':size,'height':size}); g.set_content(svg(size,bg,k)); g.screenshot(path=path,omit_background=True)
    b.close()
