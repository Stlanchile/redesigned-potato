"""Shared server-side provider policy and sanitized transport classifications."""

from urllib.error import HTTPError
from urllib.request import HTTPRedirectHandler


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def allowed(settings, service):
    endpoint = settings['model.base_url' if service == 'model' else 'rag.embedding_base_url'].rstrip('/')
    trusted = settings[service + '.trusted_base_url'].rstrip('/')
    flag = (
        'privacy.allow_external_evidence_upload'
        if service == 'model'
        else 'privacy.allow_external_embedding_upload'
    )
    return bool(endpoint and endpoint == trusted) or settings[flag]


def transport_error(exc):
    if isinstance(exc, HTTPError):
        code = exc.code
        if code in (401, 403):
            return 'authentication_error'
        if code == 404:
            return 'model_not_found'
        if code == 429:
            return 'rate_limit'
        if code == 408:
            return 'request_timeout'
        if code >= 500:
            return 'provider_unavailable'
        return 'request_rejected'
    if isinstance(exc, TimeoutError) or isinstance(getattr(exc, 'reason', None), TimeoutError):
        return 'request_timeout'
    return 'connection_error'
