"""Serve only named dashboard assets and Swarm's production build or classic fallback."""
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SWARM_DIST = ROOT / 'frontend' / 'dist'
SWARM_ASSET = re.compile(r'/swarm-assets/([A-Za-z0-9_-]+\.(?:js|css))')
MIME = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.jpg': 'image/jpeg',
    '.png': 'image/png',
}


def assets(files, photos):
    return {
        **{'/assets/' + name: ROOT / 'assets' / name for name in files},
        **{'/assets/demo-evidence/' + name: ROOT / 'assets/demo-evidence' / name for name in photos},
    }


SHARED = assets((
    'swarm.js', 'swarm.css', 'swarm-replay.js', 'robot-camera.js', 'robot-camera.css',
    'inspection-evidence.js', 'inspection-evidence.css',
), (
    'cabinet-before.jpg', 'cabinet-after.jpg', 'patrol-jk-launch.jpg',
))
SHARED['/assets/demo-evidence/spatial-grate.jpg'] = ROOT / 'roadwatch_evaluation' / 'fixtures' / 'grate.jpg'

# Never discover files by glob: new demo photos do not become public automatically.
DASHBOARD = assets((
    'mission-player.js', 'mission-player.css', 'dispatch-studio.js', 'dispatch-studio.css',
    'patrol-photos.js', 'patrol-film.js', 'knowledge-rag.js', 'knowledge-rag.css',
    'inspection-missions.js', 'inspection-missions.css',
), (
    'construction-views.png', 'construction-portal.jpg', 'construction-seep.jpg', 'construction-gas.jpg',
    'construction-oxygen.jpg', 'construction-inrush.jpg', 'construction-collapse.jpg',
    'construction-ventilation.jpg', 'construction-access.jpg',
    'jikeng-views.png', 'jikeng-standby.jpg', 'jikeng-ignition.jpg', 'jikeng-closure.jpg',
    'jikeng-smoke.jpg', 'jikeng-passage.jpg', 'jikeng-guidance.jpg', 'jikeng-inspection.jpg',
    'jikeng-reopen.jpg', 'lighting-a04-fault.jpg', 'crack-after.jpg', 'crack-before.jpg',
    'water-after.jpg', 'water-before.jpg', 'patrol-jk-cabinet.jpg', 'patrol-jk-cargo.jpg',
    'patrol-jk-hardware.jpg', 'patrol-jk-receiver.jpg', 'patrol-jk-smokeline.jpg',
    'patrol-jk-soot.jpg', 'patrol-jk-valve.jpg', 'patrol-of-ir.jpg', 'patrol-of-lidar.jpg',
    'patrol-of-ramp.jpg', 'patrol-of-sample.jpg', 'patrol-of-thermal.jpg', 'patrol-of-upload.jpg',
))
DASHBOARD['/'] = DASHBOARD['/index.html'] = ROOT / 'index.html'


class StaticRoutes:
    def serve_static(self, url):
        path = url.path
        settings = self.server.settings
        if path == '/swarm.html':
            if not url.query and settings['swarm.default_mode'] == 'live':
                self.send_response(302)
                self.send_header('Location', '/swarm.html?mode=live')
                self.send_header('Cache-Control', 'no-store')
                self.end_headers()
                return
            return self.serve_file(SWARM_DIST / 'swarm.html', fallback=ROOT / 'swarm.html')
        if asset := SWARM_ASSET.fullmatch(path):
            return self.serve_file(SWARM_DIST / 'swarm-assets' / asset[1])
        file = SHARED.get(path)
        if file is None and settings['server.dashboard_mode'] == 'bundled':
            file = DASHBOARD.get(path)
        if file is None:
            return self.send_json(404, {'error': 'not found'}, 'NOT_FOUND')
        return self.serve_file(file)

    def serve_file(self, file, *, fallback=None):
        try:
            # A build link must not turn a public asset name into a private file.
            if file.resolve(strict=True) != file or not file.is_file():
                raise OSError
            content = file.read_bytes()
        except (OSError, RuntimeError) as error:
            if fallback is not None and isinstance(error, FileNotFoundError):
                return self.serve_file(fallback)
            return self.send_json(404, {'error': 'asset not found'}, 'NOT_FOUND')
        self.send_bytes(200, content, MIME[file.suffix])
