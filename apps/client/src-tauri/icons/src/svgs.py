import geo, json, os
CLAY="#de8a6a"; RING="#87837a"
def glyph(scale, cx, cy, crescent=CLAY, ring=RING, ring_op=0.35, ring_w=6):
    s=scale
    return (f'<circle cx="{cx}" cy="{cy}" r="{162*s:.2f}" fill="none" stroke="{ring}" stroke-opacity="{ring_op}" stroke-width="{ring_w*s:.2f}"/>'
            f'<path d="{geo.crescent(s, tx=cx, ty=cy)}" fill="{crescent}"/>')
GRAD='<linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#2b2a26"/><stop offset="1" stop-color="#121110"/></linearGradient>'
def svg(size, body, defs=GRAD):
    return f'<svg xmlns="http://www.w3.org/2000/svg" width="{size}" height="{size}" viewBox="0 0 {size} {size}"><defs>{defs}</defs>{body}</svg>'
out={}
# iOS 18: light, dark, tinted (full-bleed squares; iOS rounds the corners)
out['ios-light']=svg(1024, '<rect width="1024" height="1024" fill="url(#bg)"/>'+glyph(2,512,512))
out['ios-dark']=svg(1024, glyph(2,512,512, ring_op=0.5))
out['ios-tinted']=svg(1024, '<rect width="1024" height="1024" fill="#000"/>'+glyph(2,512,512, crescent="#ffffff", ring="#ffffff", ring_op=0.3))
# Android legacy launcher PNGs (API 24/25): rounded square and circle
out['android-legacy']=svg(512, '<rect width="512" height="512" rx="116" fill="url(#bg)"/>'+glyph(1,256,256))
out['android-legacy-round']=svg(512, '<circle cx="256" cy="256" r="256" fill="url(#bg)"/>'+glyph(1,256,256))
# macOS (Big Sur grid): 824 body on a 1024 canvas, soft shadow; used for the .icns fallback
mac_defs=GRAD+'<filter id="sh" x="-20%" y="-20%" width="140%" height="140%"><feDropShadow dx="0" dy="10" stdDeviation="14" flood-color="#000" flood-opacity="0.35"/></filter>'
k=824/512
out['macos']=svg(1024, f'<rect x="100" y="100" width="824" height="824" rx="185" fill="url(#bg)" filter="url(#sh)"/>'+glyph(k,512,512), mac_defs)
# Icon Composer layers (macOS 26 Liquid Glass): 1024 canvas, system draws the shape
out['icon-crescent']=f'<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024"><path d="{geo.crescent(2, tx=512, ty=512)}" fill="{CLAY}"/></svg>'
out['icon-ring']=f'<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024"><circle cx="512" cy="512" r="324" fill="none" stroke="{RING}" stroke-opacity="0.45" stroke-width="12"/></svg>'
os.makedirs('svg', exist_ok=True)
for k_,v in out.items(): open(f'svg/{k_}.svg','w').write(v)

# Android adaptive icon vectors (108dp canvas, glyph inside the 66dp safe zone)
s=23/162
def vec(paths, extra_ns=False):
    ns=' xmlns:aapt="http://schemas.android.com/aapt"' if extra_ns else ''
    return ('<?xml version="1.0" encoding="utf-8"?>\n<vector xmlns:android="http://schemas.android.com/apk/res/android"'+ns+'\n    android:width="108dp"\n    android:height="108dp"\n    android:viewportWidth="108"\n    android:viewportHeight="108">\n'+paths+'</vector>\n')
cres=geo.crescent(s, tx=54, ty=54)
ring_d=f"M54,{54-23} a23,23 0 1,1 0,46 a23,23 0 1,1 0,-46"
fg=vec(f'''    <path
        android:pathData="{ring_d}"
        android:strokeColor="#87837A"
        android:strokeAlpha="0.35"
        android:strokeWidth="{6*s:.2f}" />
    <path
        android:pathData="{cres}"
        android:fillColor="#DE8A6A" />
''')
mono=vec(f'''    <path
        android:pathData="{ring_d}"
        android:strokeColor="#FFFFFFFF"
        android:strokeAlpha="0.4"
        android:strokeWidth="{6*s*1.4:.2f}" />
    <path
        android:pathData="{cres}"
        android:fillColor="#FFFFFFFF" />
''')
bg=vec('''    <path android:pathData="M0,0h108v108h-108z">
        <aapt:attr name="android:fillColor">
            <gradient
                android:type="linear"
                android:startX="0"
                android:startY="0"
                android:endX="108"
                android:endY="108">
                <item android:offset="0" android:color="#FF2B2A26" />
                <item android:offset="1" android:color="#FF121110" />
            </gradient>
        </aapt:attr>
    </path>
''', extra_ns=True)
adaptive='''<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@drawable/ic_launcher_background" />
    <foreground android:drawable="@drawable/ic_launcher_foreground" />
    <monochrome android:drawable="@drawable/ic_launcher_monochrome" />
</adaptive-icon>
'''
os.makedirs('android', exist_ok=True)
for name,txt in {'ic_launcher_foreground.xml':fg,'ic_launcher_monochrome.xml':mono,'ic_launcher_background.xml':bg,'adaptive.xml':adaptive}.items():
    open(f'android/{name}','w').write(txt)
print('ok')
