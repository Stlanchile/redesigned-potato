"""One acquisition loop per enabled listener. GET only projects the cache."""
from datetime import datetime, timezone
import sqlite3
from threading import Lock, Thread
from time import monotonic

from .client import Client, Failed
from .queries import Queries
from .reviews import Reviews
from .snapshot import current, normalize, utc
from .store import Store


def now_utc():
    return datetime.now(timezone.utc)


class Telemetry:
    def __init__(self, settings, evidence, clock=now_utc):
        self.settings, self.clock = settings, clock
        self.enabled = settings['telemetry.enabled']
        self.source = {k: settings['telemetry.' + k] or None for k in (
            'source_id', 'generation', 'origin', 'purpose', 'robot_id', 'mission_id', 'target_id')}
        self.store = Store(evidence.root / 'telemetry.sqlite3', self.source, settings)
        self.client = Client(settings)
        self.queries = Queries(self.store, self.enabled, clock)
        self.reviews = Reviews(self.store, evidence, self.enabled, clock)
        self.lock = Lock()
        self.thread = None
        self.cache = dict(link='waiting' if self.enabled else 'disabled', last_poll=None, last_success=None,
                          **normalize({}, clock(), settings))

    def start(self):
        if self.thread is not None:
            return
        try:
            if self.enabled:
                self.store.start()
            else:
                self.store.open_archive()
        except (OSError, ValueError, sqlite3.Error):
            # A locked or unreadable auxiliary database must not take down
            # the original routes. An enabled listener retries with backoff.
            self.cache['link'] = 'storage_error'
        if self.enabled:
            self.thread = Thread(target=self._run, name='telemetry-' + self.source['source_id'], daemon=True)
            self.thread.start()

    def close(self):
        self.client.stop()
        if self.thread and self.thread.ident is not None:
            self.thread.join()
        self.store.close()

    def _run(self):
        interval = self.settings['telemetry.interval_seconds']
        delay = interval
        while not self.client.stopped.is_set():
            started = monotonic()
            observation = self.store.observer.begin(self.clock()) if self.store.observer else None
            try:
                if self.store.assignment is None:
                    self.store.start()
                payload, link = self.client.fetch(), 'connected'
            except Failed as exc:
                payload, link = {}, str(exc)
            except (OSError, ValueError, sqlite3.Error):
                payload, link = {}, 'storage_error'
            if self.client.stopped.is_set():
                break
            now = self.clock()
            data = normalize(payload, now, self.settings)
            try:
                if link != 'storage_error':
                    if observation is None:
                        self.store.record(data, link, now)
                    else:
                        self.store.observer.feedback(observation, payload)
                        self.store.record(data, link, now, observation=observation)
            except (sqlite3.Error, OSError, ValueError, LookupError, TypeError, OverflowError, RecursionError):
                data, link = normalize({}, now, self.settings), 'storage_error'
            # A standby may have waited for a healthy writer. Only report
            # failed observations from the period we actually held the lock.
            if link == 'storage_error' and self.store.assignment is not None and self.store.interruption is None:
                self.store.interruption = now, data
            with self.lock:
                success = utc(now) if link == 'connected' else self.cache['last_success']
                self.cache = dict(link=link, last_poll=utc(now), last_success=success, **data)
            if link == 'connected':
                delay = interval
                self.client.stopped.wait(max(0, started + interval - monotonic()))
            else:
                self.client.stopped.wait(delay)
                delay = min(max(30, interval), delay * 2)

    def latest(self):
        with self.lock:
            data = self.cache
        now = self.clock()
        return dict(data, as_of=utc(now), enabled=self.enabled,
                    source=self.store.public_source if self.enabled or self.store.archive else None,
                    provider=self.settings['telemetry.provider'] if self.enabled else None,
                    channels={k: current(row, now) for k, row in data['channels'].items()})
