import json, sys, threading, unittest, urllib.error, urllib.request
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent.parent / 'companion')); import server

class Server(unittest.TestCase):
    @classmethod
    def setUpClass(c): c.s = server.serve(0); c.p = c.s.server_address[1]; threading.Thread(target=c.s.serve_forever, daemon=True).start()
    @classmethod
    def tearDownClass(c): c.s.shutdown(); c.s.server_close()
    def get(self, path, data=None, **h):
        try:
            with urllib.request.urlopen(urllib.request.Request(f'http://127.0.0.1:{self.p}{path}', data, h)) as r: return r.status, r.read(), r.headers
        except urllib.error.HTTPError as e: return e.code, e.read(), e.headers
    def test_serves_the_app(self):
        c, b, h = self.get('/'); self.assertEqual(c, 200); self.assertIn('Étude'.encode(), b); self.assertIn('javascript', self.get('/js/app.js')[2]['Content-Type'])
    def test_health(self): self.assertEqual(json.loads(self.get('/api/health')[1])['name'], 'etude')
    def test_stays_inside_web(self):
        for p in ('/../companion/server.py', '/%2e%2e/companion/server.py', '/js/../../README.md'): self.assertEqual(self.get(p)[0], 404, p)
    def test_refuses_other_sites(self):
        self.assertEqual(self.get('/api/song', b'x')[0], 403); self.assertEqual(self.get('/api/health', Host='evil.example')[0], 403)
    def test_a_bad_file_is_an_answer_not_a_crash(self):
        import time; j = json.loads(self.get('/api/song', b'not audio', **{'X-Etude': '1'})[1])['job']
        for _ in range(100):
            s = json.loads(self.get('/api/job/' + j)[1])
            if 'error' in s: return
            time.sleep(.1)
        self.fail('no error reported')
if __name__ == '__main__': unittest.main()
