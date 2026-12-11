"""OpenAI-compatible text embeddings and provider-specific index identities."""

import json
import math
from roadwatch_config import load
from dataclasses import dataclass, field
from typing import Protocol, Sequence
from urllib.error import URLError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener


OPENAI_URL = 'https://api.openai.com/v1'
DEFAULT_MODEL = 'text-embedding-3-small'


class RagError(RuntimeError):
    """A RAG operation could not complete."""


class EmbeddingError(RagError):
    """The configured embedding endpoint was unavailable or returned invalid data."""


class Embedder(Protocol):
    @property
    def profile(self) -> str:
        """Identify the endpoint and model. Exclude credentials."""
        ...

    def embed(self, texts: Sequence[str]) -> list[list[float]]:
        ...


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


@dataclass(frozen=True)
class ApiEmbedder:
    base_url: str
    model: str
    api_key: str = field(default='', repr=False)
    timeout: float = 15

    def __post_init__(self):
        base_url = self.base_url.strip().rstrip('/')
        url = urlsplit(base_url)
        if (url.scheme not in ('http', 'https') or not url.hostname or url.username is not None
                or url.query or url.fragment or not self.model.strip()):
            raise ValueError('Configure an HTTP(S) embedding base URL and a model name')
        object.__setattr__(self, 'base_url', base_url)
        object.__setattr__(self, 'model', self.model.strip())

    @classmethod
    def from_env(cls, settings=None):
        settings = settings or load()
        base_url = settings['rag.embedding_base_url']
        hosted = base_url.strip().rstrip('/') == OPENAI_URL
        default_model = DEFAULT_MODEL if hosted else ''
        key = settings['rag.embedding_api_key']
        if hosted and not key:
            key = settings['rag.openai_key']
        return cls(base_url, (settings['rag.embedding_model'] or default_model), key)

    @property
    def profile(self) -> str:
        return json.dumps([self.base_url, self.model], separators=(',', ':'))

    def embed(self, texts: Sequence[str]) -> list[list[float]]:
        if not texts:
            return []
        if self.base_url == OPENAI_URL and not self.api_key:
            raise EmbeddingError('Set RAG_EMBEDDING_API_KEY or OPENAI_API_KEY for OpenAI embeddings')
        headers = {'Content-Type': 'application/json'}
        if self.api_key:
            headers['Authorization'] = 'Bearer ' + self.api_key
        data = json.dumps({'model': self.model, 'input': list(texts),
                           'encoding_format': 'float'}).encode('utf-8')
        request = Request(self.base_url + '/embeddings', data=data, headers=headers, method='POST')
        try:
            with build_opener(NoRedirect()).open(request, timeout=self.timeout) as response:
                payload = json.load(response)
        except (URLError, OSError, ValueError) as exc:
            raise EmbeddingError('Embedding endpoint request failed') from exc
        try:
            items = payload['data']
            if not isinstance(items, list) or len(items) != len(texts):
                raise ValueError('Incorrect number of vectors')
            vectors = {}
            for item in items:
                index = item['index']
                if type(index) is not int or index in vectors or not 0 <= index < len(texts):
                    raise ValueError('Invalid embedding index')
                vectors[index] = item['embedding']
            return [vectors[index] for index in range(len(texts))]
        except (KeyError, TypeError, ValueError) as exc:
            raise EmbeddingError('Invalid embedding response') from exc


def unit_vectors(embedder: Embedder, texts: Sequence[str]) -> list[list[float]]:
    vectors = embedder.embed(texts)
    if not isinstance(vectors, list) or len(vectors) != len(texts):
        raise EmbeddingError('Embedding provider returned the wrong number of vectors')
    result = []
    for vector in vectors:
        if not isinstance(vector, list) or not vector:
            raise EmbeddingError('Invalid embedding vector')
        try:
            if not all(type(value) in (int, float) and math.isfinite(value) for value in vector):
                raise ValueError('Invalid embedding component')
            norm = math.hypot(*vector)
        except (ValueError, OverflowError) as exc:
            raise EmbeddingError('Invalid embedding component') from exc
        if not math.isfinite(norm) or not norm:
            raise EmbeddingError('Invalid embedding norm')
        if result and len(vector) != len(result[0]):
            raise EmbeddingError('Inconsistent embedding dimensions')
        result.append([value / norm for value in vector])
    return result
