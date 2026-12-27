#!/usr/bin/env python3
"""Serves Étude on http://localhost:8765 and runs the heavy models for it.

Only the Python standard library is needed to start; engine.py uses whatever models are
installed. The server listens on this computer only and answers only its own page: requests
that change anything must carry the X-Etude header, which other websites cannot send.
"""
import argparse, collections, json, mimetypes, os, sys, threading, time, traceback, urllib.request, uuid, webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

HERE = Path(__file__).resolve().parent; WEB = HERE.parent / 'web'; sys.path.insert(0, str(HERE))
OLLAMA = os.environ.get('OLLAMA_HOST', 'http://127.0.0.1:11434'); OLLAMA = OLLAMA if OLLAMA.startswith('http') else 'http://' + OLLAMA
MAX = 400 * 1024 * 1024
JOBS, LOCK = collections.OrderedDict(), threading.Lock(); STATE = dict(model=os.environ.get('ETUDE_LLM'))
mimetypes.add_type('text/javascript', '.js'); mimetypes.add_type('font/woff2', '.woff2'); mimetypes.add_type('application/xml', '.xml')
PREFER = ('qwen3', 'gemma3', 'llama3', 'mistral', 'phi4', 'deepseek-r1')

def engine():
    import engine as e; return e

def llm():
    try:
        with urllib.request.urlopen(OLLAMA + '/api/tags', timeout=1.5) as r: names = [m['name'] for m in json.load(r).get('models', []) if 'embed' not in m['name']]
    except Exception: return dict(models=[], model=None)
    if STATE['model'] not in names: STATE['model'] = next((n for p in PREFER for n in names if n.startswith(p)), names[0] if names else None)
    return dict(models=names, model=STATE['model'])

def run(job, data, kind):
    try:
        e = engine()
        def tell(p, m): job.update(progress=p, message=m)
        with e._lock: r, stems = e.analyse(data, kind, tell)
        job['stems'] = stems; job.update(progress=1, message='Done', result=r)
    except Exception as x: traceback.print_exc(); job['error'] = str(x) or type(x).__name__

class H(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'
    def log_message(self, *a): pass
    def send(self, body, type='application/json', code=200, extra=()):
        b = body if isinstance(body, bytes) else json.dumps(body).encode(); self.send_response(code); self.send_header('Content-Type', type); self.send_header('Content-Length', str(len(b))); self.send_header('X-Content-Type-Options', 'nosniff')
        for k, v in extra: self.send_header(k, v)
        self.end_headers(); self.command != 'HEAD' and self.wfile.write(b)
    def local(self):  # stops DNS rebinding: the page must have been opened by one of our own names
        host = (self.headers.get('Host') or '').rsplit(':', 1)[0].strip('[]'); return host in self.server.names
    def do_HEAD(self): self.do_GET()
    def do_GET(self):
        if not self.local(): return self.send({'error': 'wrong host'}, code=403)
        p = unquote(urlparse(self.path).path)
        if p == '/api/health': return self.send(dict(name='etude', **engine().status(), llm=llm()))
        if p.startswith('/api/job/'):
            j = JOBS.get(p[9:]); return self.send({k: j[k] for k in ('progress', 'message', 'result', 'error') if k in j}) if j else self.send({'error': 'That job is gone. Start again.'}, code=404)
        if p.startswith('/api/stem/'):
            _, _, _, jid, name = (p.split('/', 4) + [''])[:5]; j = JOBS.get(jid); s = j and j.get('stems')
            if not s or name.lstrip('-') not in s: return self.send({'error': 'no such part'}, code=404)
            b = j['wav'].get(name) or j['wav'].setdefault(name, engine().isolate(s, name)); rg = self.headers.get('Range')
            if rg and rg.startswith('bytes='):
                a, _, z = rg[6:].partition('-')
                try: a = int(a or 0); z = min(int(z), len(b) - 1) if z else len(b) - 1
                except ValueError: a, z = 0, len(b) - 1
                return self.send(b[a:z + 1], 'audio/wav', 206, [('Content-Range', f'bytes {a}-{z}/{len(b)}'), ('Accept-Ranges', 'bytes')])
            return self.send(b, 'audio/wav', extra=[('Accept-Ranges', 'bytes')])
        f = (WEB / (p.lstrip('/') or 'index.html')).resolve()
        if WEB not in f.parents or not f.is_file(): return self.send({'error': 'not found'}, code=404)
        self.send(f.read_bytes(), mimetypes.guess_type(f.name)[0] or 'application/octet-stream', extra=[('Cache-Control', 'no-cache')])
    def do_POST(self):
        n = int(self.headers.get('Content-Length') or 0); u = urlparse(self.path)
        if not self.local() or self.headers.get('X-Etude') != '1': self.close_connection = True; return self.send({'error': 'refused'}, code=403)
        if n > MAX: self.close_connection = True; return self.send({'error': 'That file is over 400 MB.'}, code=413)
        data = self.rfile.read(n)
        try:
            if u.path == '/api/song':
                kind = parse_qs(u.query).get('kind', ['auto'])[0]; job = dict(progress=0, message='Waiting for the models', wav={}); jid = uuid.uuid4().hex[:12]
                with LOCK:
                    JOBS[jid] = job
                    while len(JOBS) > 4: JOBS.popitem(last=False)
                threading.Thread(target=run, args=(job, data, kind if kind in ('auto', 'piano', 'mix', 'solo') else 'auto'), daemon=True).start(); return self.send({'job': jid})
            if u.path == '/api/take':
                e = engine()
                with e._lock: return self.send({'notes': e.piano_notes(e.decode(data))})
            if u.path == '/api/model': STATE['model'] = data.decode()[:120]; return self.send({'model': STATE['model']})
            if u.path == '/api/chat':
                q = json.loads(data); m = q.get('model') or STATE['model'] or llm()['model']
                if not m: return self.send({'error': 'Ollama has no model yet. Try: ollama pull qwen3:8b'}, code=503)
                body = dict(model=m, messages=q['messages'], stream=True, options=dict(temperature=.4, num_ctx=8192)); r = None
                for think in (False, None):  # models that can reason answer faster without it; others reject the flag
                    b = dict(body) if think is None else dict(body, think=think)
                    try: r = urllib.request.urlopen(urllib.request.Request(OLLAMA + '/api/chat', json.dumps(b).encode(), {'Content-Type': 'application/json'}), timeout=180); break
                    except urllib.error.HTTPError as x:
                        if think is None: return self.send({'error': f'Ollama: {x.read().decode(errors="ignore")[:200]}'}, code=502)
                self.send_response(200); self.send_header('Content-Type', 'application/x-ndjson'); self.send_header('Connection', 'close'); self.end_headers(); self.close_connection = True
                with r:
                    for line in r: self.wfile.write(line); self.wfile.flush()
                return
            self.send({'error': 'not found'}, code=404)
        except (BrokenPipeError, ConnectionResetError): pass
        except Exception as x: traceback.print_exc(); self.send({'error': str(x) or type(x).__name__}, code=500)

def serve(port=8765, host='127.0.0.1'):
    s = ThreadingHTTPServer((host, port), H); s.daemon_threads = True; s.names = {'localhost', '127.0.0.1', '::1'} | ({host} if host != '0.0.0.0' else set()); return s

if __name__ == '__main__':
    a = argparse.ArgumentParser(); a.add_argument('--port', type=int, default=8765); a.add_argument('--no-browser', action='store_true'); o = a.parse_args(); s = serve(o.port); url = f'http://localhost:{o.port}'
    st = engine().status(); print(f'\n  Étude is open at {url}\n'); [print(f'    {k:11s} {v or "not installed"}') for k, v in st.items()]; L = llm(); print(f'    coach       {L["model"] or "no Ollama model found (the app still works)"}\n\n  Close this window to stop.\n')
    o.no_browser or threading.Timer(.6, webbrowser.open, [url]).start()
    try: s.serve_forever()
    except KeyboardInterrupt: pass
