"""Only public fields may cross the model, checkpoint or event boundary."""

from dataclasses import dataclass, field
from typing import Callable, Literal, Protocol

from incident_agents.contracts import Message, Observation

Outcome = Literal['success', 'empty', 'unsupported', 'unavailable', 'stale', 'failed',
                  'invalid_arguments', 'denied']


@dataclass(frozen=True)
class Request:
    tool: str
    arguments: dict = field(default_factory=dict)


@dataclass(frozen=True)
class Context:
    state: dict
    node: str
    message: Message
    events: list = field(default_factory=list)


@dataclass(frozen=True)
class Result:
    outcome: Outcome
    summary: str
    data: dict = field(default_factory=dict)
    reason: str = ''
    observations: tuple[Observation, ...] = field(default=(), repr=False)
    answer: Message | None = field(default=None, repr=False)

    def public(self):
        return dict(outcome=self.outcome, summary=self.summary, data=self.data, reason=self.reason)


class Journal(Protocol):
    def start_tool(self, state: dict, payload: dict) -> None: ...
    def remaining_tools(self, state: dict) -> int: ...


@dataclass(frozen=True)
class Capability:
    name: str
    caller: str
    shape: dict
    constraint: str
    adapter: Callable[[Context], Result] | None
    readiness: Callable[[dict], str] = lambda state: ''
