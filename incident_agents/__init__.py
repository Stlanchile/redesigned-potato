"""Single-turn RoadWatch agents.

Start with an operator ``start`` message to Sense. Pass each reply to its
recipient and include preceding messages in chronological order in
``IncidentContext.history``. Fulfill ``knowledge_request`` with a ``rag``
``knowledge_result`` replying to the query ID. Submit work receipts as
``work_update`` messages replying to the latest work-order message.
The caller supplies services, persists messages, and handles operator actions.
"""

from .analysis import analysis_turn
from .handle import handle_turn
from .sense import sense_turn
from .summarize import summarize_turn

__all__ = ['analysis_turn', 'handle_turn', 'sense_turn', 'summarize_turn']
