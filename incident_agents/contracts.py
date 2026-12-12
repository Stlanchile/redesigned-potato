"""Inputs shared by the four agents and their future caller."""

from dataclasses import dataclass, field
from datetime import datetime
import re
from typing import Any, Callable, Mapping, Protocol
from uuid import uuid4

from roadwatch_spatial.geometry import timestamp


SOURCES = ('photo', 'lidar', 'iot', 'electricity', 'water', 'gis', 'external', 'environment')
ROLES = ('operator', 'sense', 'analysis', 'handle', 'summarize', 'rag')
SEVERITIES = ('unassessed', 'low', 'medium', 'high')
Json = dict[str, Any]


class ContractError(ValueError):
    """An invalid input or model response. The failed turn produces no message."""


def instant(value: str) -> datetime:
    try:
        time = datetime.fromisoformat(value.replace('Z', '+00:00'))
    except (ValueError, AttributeError) as exc:
        raise ContractError('Expected an ISO 8601 timestamp') from exc
    if time.utcoffset() is None:
        raise ContractError('Expected a timestamp with a UTC offset')
    return time


def sensor_key(tool, data):
    """Canonical query identity, including rejected windows kept in the journal."""
    start, end = data.get('start'), data.get('end')
    try:
        start, end = timestamp(start), timestamp(end)
    except (ValueError, OverflowError):
        pass
    return tool, data.get('selector', data.get('question')), start, end


@dataclass(frozen=True)
class Image:
    mime_type: str
    data: bytes = field(repr=False)

    def __post_init__(self):
        if self.mime_type not in ('image/jpeg', 'image/png', 'image/webp') or not self.data:
            raise ContractError('Expected a nonempty JPEG, PNG, or WebP attachment')


@dataclass(frozen=True)
class Observation:
    id: str
    source: str
    source_ref: str
    location: str | None
    observed_at: str | None
    text: str
    fixture: bool
    status: str = 'available'
    image: Image | None = None

    metadata: Json = field(default_factory=dict)

    def __post_init__(self):
        if self.source not in SOURCES or self.status not in ('available', 'stale', 'conflicting', 'invalid'):
            raise ContractError('Invalid observation source or status')
        if not all(isinstance(v, str) and v.strip() for v in (self.id, self.source_ref, self.text)):
            raise ContractError('Observation ID, source reference, and text are required')
        if type(self.fixture) is not bool or (self.image is not None and self.source != 'photo'):
            raise ContractError('Invalid observation provenance or image attachment')
        if self.observed_at is not None:
            instant(self.observed_at)

    def record(self) -> Json:
        return {
            'id': self.id, 'source': self.source, 'source_ref': self.source_ref,
            'location': self.location, 'observed_at': self.observed_at, 'text': self.text,
            'fixture': self.fixture, 'status': self.status,
            **({'metadata': self.metadata} if self.metadata else {}),
        }


@dataclass(frozen=True)
class EvidenceQuery:
    source: str
    location: str
    start: str
    end: str
    question: str

    def __post_init__(self):
        if self.source not in SOURCES or not self.location.strip() or not self.question.strip():
            raise ContractError('Evidence request needs a supported source, location, and question')
        start, end = self._window(self.start, self.end)
        if start >= end:
            raise ContractError('Evidence request needs an increasing time window')

    def _window(self, *values):
        if self.source not in ('photo', 'gis', 'lidar') and all(
                isinstance(v, str) and v.endswith('Z') for v in values):
            try:
                return tuple(timestamp(v) for v in values)
            except (ValueError, OverflowError) as exc:
                raise ContractError('Expected UTC sensor timestamps') from exc
        return tuple(instant(v) for v in values)

    def contains(self, observed_at):
        start, at, end = self._window(self.start, observed_at, self.end)
        return start <= at <= end

    def sensor_selector(self):
        if not re.fullmatch(r'(?:\*|[a-z][a-z0-9_]{0,31})(?:@[A-Za-z0-9_-]{1,64})?', self.question):
            raise ContractError('Invalid sensor selector')
        metric, _, asset = self.question.partition('@')
        return metric, asset


class EvidenceUnavailable(Exception):
    """The source adapter could not read this feed."""


EvidenceReader = Callable[[EvidenceQuery], tuple[Observation, ...]]


class Model(Protocol):
    def __call__(
        self, instructions: str, inputs: Mapping[str, Any], schema: Json,
        images: Mapping[str, Image],
    ) -> Json:
        """Return decoded structured output. Image keys match observation IDs."""
        ...


@dataclass(frozen=True)
class Message:
    incident_id: str
    id: str
    sender: str
    recipient: str
    kind: str
    text: str
    payload: Json = field(default_factory=dict)
    reply_to: str | None = None

    def __post_init__(self):
        if self.sender not in ROLES or self.recipient not in ROLES:
            raise ContractError('Invalid message sender or recipient')
        if not all(isinstance(v, str) and v.strip()
                   for v in (self.incident_id, self.id, self.kind, self.text)):
            raise ContractError('Message needs incident ID, message ID, kind, and text')


@dataclass(frozen=True)
class IncidentContext:
    incident_id: str
    evidence_id: str
    location: str | None
    initial_evidence: tuple[Observation, ...] = ()
    history: tuple[Message, ...] = ()
    max_followups: int = 3
    capabilities: tuple[Json, ...] = ()
    operational_results: tuple[Json, ...] = ()
    remaining_budgets: Json = field(default_factory=dict)
    sensor_fusion: Json = field(default_factory=dict)
    sensor_pin: Json = field(default_factory=dict, repr=False)

    governed: bool = False

    def __post_init__(self):
        if not self.incident_id.strip() or not self.evidence_id.strip():
            raise ContractError('Incident and reported evidence IDs are required')
        if type(self.max_followups) is not int or self.max_followups < 0:
            raise ContractError('Invalid evidence follow-up limit')
        if any(m.incident_id != self.incident_id for m in self.history):
            raise ContractError('History contains a different incident')
        if len({m.id for m in self.history}) != len(self.history):
            raise ContractError('History contains duplicate message IDs')

    def messages(self, incoming: Message) -> tuple[Message, ...]:
        for message in self.history:
            if message.id == incoming.id:
                if message != incoming:
                    raise ContractError('Incoming message conflicts with history')
                return self.history
        return (*self.history, incoming)

    def check(self, incoming: Message, recipient: str, *allowed: tuple[str, str]) -> None:
        if (incoming.incident_id != self.incident_id or incoming.recipient != recipient
                or (incoming.sender, incoming.kind) not in allowed):
            raise ContractError(f'Unexpected message for {recipient}')
        self.messages(incoming)


def reply(incoming: Message, recipient: str, kind: str, text: str, payload: Json) -> Message:
    return Message(incoming.incident_id, uuid4().hex, incoming.recipient,
                   recipient, kind, text, payload, incoming.id)


def object_schema(**fields: Json) -> Json:
    return {'type': 'object', 'properties': fields, 'required': list(fields),
            'additionalProperties': False}


STRING = {'type': 'string'}
BOOLEAN = {'type': 'boolean'}


def choices(*values: str) -> Json:
    return {'type': 'string', 'enum': list(values)}


def array(items: Json) -> Json:
    return {'type': 'array', 'items': items}


def validate(schema: Json, value: Any, field_name: str = 'output') -> None:
    """Check the JSON Schema subset used by these contracts, including nonblank text."""
    if 'anyOf' in schema:
        for alternative in schema['anyOf']:
            try:
                validate(alternative, value, field_name)
            except ContractError:
                continue
            return
        raise ContractError(f'{field_name} does not match an allowed shape')
    kind = schema['type']
    if (kind == 'null' and value is None) or (kind == 'integer' and type(value) is int):
        return
    if kind == 'object' and isinstance(value, dict) and schema.get('additionalProperties') is True:
        return
    if kind == 'object' and isinstance(value, dict) and value.keys() == schema['properties'].keys():
        for name, part in schema['properties'].items():
            validate(part, value[name], f'{field_name}.{name}')
        return
    if kind == 'array' and isinstance(value, list):
        for index, item in enumerate(value):
            validate(schema['items'], item, f'{field_name}[{index}]')
        return
    if kind == 'string' and isinstance(value, str) and (value.strip() or schema.get('allowEmpty')):
        if 'enum' not in schema or value in schema['enum']:
            return
    if kind == 'boolean' and type(value) is bool:
        return
    raise ContractError(f'{field_name} does not match its contract')


def check_refs(refs: list[str], available: set[str], *, required: bool = False) -> None:
    if ((required and not refs) or len(set(refs)) != len(refs) or set(refs) - available):
        raise ContractError('Expected distinct references to supplied records')
