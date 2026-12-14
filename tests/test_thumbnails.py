import unittest, tempfile, threading, uuid, os, io, ast
from pathlib import Path
from types import SimpleNamespace
try:
    from PIL import Image
except ImportError:
    Image=None

@unittest.skipUnless(Image, "requires Pillow")
class PreviewTest(unittest.TestCase):
    def test_first_frame_and_cache(self):
        src=ast.parse((Path(__file__).resolve().parents[1]/"server.py").read_text())
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            ctx=dict(globals(), READY=SimpleNamespace(asset_path=lambda p:root/p),MOBILE_IMAGE_DIR=root,
                     MOBILE_IMAGE_GATE=threading.Semaphore(),MOBILE_IMAGE_LOCKS=[threading.Lock()],THUMB_PROFILE=(800,78))
            src.body=[x for x in src.body if getattr(x,"name","")=="build_mobile_variant"]
            exec(compile(src,"server.py","exec"),ctx)
            build=ctx["build_mobile_variant"]
            key="a"*64+".gif"
            Image.new("RGB",(1200,600),"red").save(root/key,save_all=True,append_images=[Image.new("RGB",(1200,600),"blue")])
            self.assertIsNone(build(key))
            p=build(key,thumbnail=True)
            ts=p.stat().st_mtime_ns
            with Image.open(p) as im:
                self.assertEqual((im.format,im.size,im.n_frames),("WEBP",(800,400),1))
                self.assertGreater(im.getpixel((10,10))[0],230)
            self.assertEqual(build(key,thumbnail=True).stat().st_mtime_ns,ts)
            bad="b"*64+".jpg"
            (root/bad).write_bytes(b"broken")
            self.assertIsNone(build(bad,thumbnail=True))
