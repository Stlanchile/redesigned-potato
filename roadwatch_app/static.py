# Allowlisted dashboard assets and production React fallback.
import re
from pathlib import Path

INDEX = Path(__file__).resolve().parents[1] / 'index.html'
SWARM_DIST = INDEX.parent / 'frontend' / 'dist'
SWARM_ASSET = re.compile(r'/swarm-assets/([A-Za-z0-9_-]+\.(js|css))\Z')
EVIDENCE_DIR = INDEX.parent / 'assets' / 'demo-evidence'
EVIDENCE_ROUTES = {
    f'/assets/demo-evidence/{name}': (EVIDENCE_DIR / name, mime)
    for name, mime in (
        ('construction-views.png', 'image/png'),
        ('construction-portal.jpg', 'image/jpeg'),
        ('construction-seep.jpg', 'image/jpeg'),
        ('construction-gas.jpg', 'image/jpeg'),
        ('construction-oxygen.jpg', 'image/jpeg'),
        ('construction-inrush.jpg', 'image/jpeg'),
        ('construction-collapse.jpg', 'image/jpeg'),
        ('construction-ventilation.jpg', 'image/jpeg'),
        ('construction-access.jpg', 'image/jpeg'),
        ('jikeng-views.png', 'image/png'),
        ('jikeng-standby.jpg', 'image/jpeg'),
        ('jikeng-ignition.jpg', 'image/jpeg'),
        ('jikeng-closure.jpg', 'image/jpeg'),
        ('jikeng-smoke.jpg', 'image/jpeg'),
        ('jikeng-passage.jpg', 'image/jpeg'),
        ('jikeng-guidance.jpg', 'image/jpeg'),
        ('jikeng-inspection.jpg', 'image/jpeg'),
        ('jikeng-reopen.jpg', 'image/jpeg'),
        ('lighting-a04-fault.jpg', 'image/jpeg'),
        ('cabinet-before.jpg', 'image/jpeg'),
        ('cabinet-after.jpg', 'image/jpeg'),
    )
}
EVIDENCE_ROUTES['/assets/demo-evidence/spatial-grate.jpg'] = (
    INDEX.parent / 'roadwatch_evaluation' / 'fixtures' / 'grate.jpg', 'image/jpeg'
)
ASSET_DIR = INDEX.parent / 'assets'
for name in ('mission-player.js', 'dispatch-studio.js', 'patrol-photos.js', 'patrol-film.js',
             'mission-player.css', 'dispatch-studio.css', 'robot-camera.js', 'robot-camera.css',
             'inspection-evidence.js', 'inspection-evidence.css', 'knowledge-rag.js', 'knowledge-rag.css',
             'inspection-missions.js', 'inspection-missions.css', 'swarm.js', 'swarm-replay.js', 'swarm.css'):
    mime = 'text/css' if name.endswith('.css') else 'text/javascript'
    EVIDENCE_ROUTES['/assets/' + name] = (ASSET_DIR / name, mime + '; charset=utf-8')
for photo in EVIDENCE_DIR.glob('*.jpg'):
    EVIDENCE_ROUTES['/assets/demo-evidence/' + photo.name] = (photo, 'image/jpeg')


class StaticRoutes:
    def serve_static(self, url):
        path = url.path
        if path in ('/', '/index.html'):
            self.send_bytes(200, INDEX.read_bytes(), 'text/html; charset=utf-8')
        elif path == '/swarm.html':
            if not url.query and self.server.settings['swarm.default_mode'] == 'live':
                self.send_response(302)
                self.send_header('Location', '/swarm.html?mode=live')
                self.send_header('Cache-Control', 'no-store')
                self.end_headers()
                return
            try:
                page = (SWARM_DIST / 'swarm.html').read_bytes()
            except FileNotFoundError:
                page = INDEX.with_name('swarm.html').read_bytes()
            self.send_bytes(200, page, 'text/html; charset=utf-8')
        elif asset := SWARM_ASSET.fullmatch(path):
            file = SWARM_DIST / 'swarm-assets' / asset[1]
            mime = 'text/css' if asset[2] == 'css' else 'text/javascript'
            try:
                content = file.read_bytes()
            except FileNotFoundError:
                self.send_json(404, {'error': 'asset not found'}, 'NOT_FOUND')
            else:
                self.send_bytes(200, content, mime + '; charset=utf-8')
        elif path in EVIDENCE_ROUTES:
            file, mime = EVIDENCE_ROUTES[path]
            try:
                content = file.read_bytes()
            except FileNotFoundError:
                self.send_json(404, {'error': 'asset not found'}, 'NOT_FOUND')
            else:
                self.send_bytes(200, content, mime)
        else:
            self.send_json(404, {'error': 'not found'}, 'NOT_FOUND')
