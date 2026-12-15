"""In-process delivery only. The adapter never receives the stored intent."""
from copy import deepcopy
from dataclasses import dataclass
from typing import Callable


@dataclass(frozen=True, slots=True)
class Feedback:
    acknowledge: Callable
    readback: Callable
    uncertain: Callable


class Gateway:
    def __init__(self, receive):
        self.receive = receive

    def dispatch(self, intent, clock, adapter, delayed):
        command = deepcopy(intent['command'])
        feedback = Feedback(
            lambda ack: self.receive(intent, 'ack', ack),
            lambda reading: self.receive(intent, 'reading', reading),
            lambda: self.receive(intent, 'uncertain', None))
        if clock() >= command['deadline']:
            return feedback.uncertain()
        try:
            if delayed is not None:
                return delayed.dispatch(command, feedback)
            ack, reading = adapter.execute(command, clock)
        except Exception:
            return self.receive(intent, 'delivery_error', None)
        if ack is None:
            return feedback.uncertain()
        feedback.acknowledge(ack)
        if reading is not None:
            feedback.readback(reading)
