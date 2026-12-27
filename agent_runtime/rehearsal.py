"""Read-only local consultations. Checkpoints, actions and audit share a transaction.

No provider or dispatch object reaches this graph. The caller resolves an exact,
authorized projection and rechecks its digest on every human continuation.
"""

import json
import sqlite3
from contextlib import closing, contextmanager
from pathlib import Path
from typing import TypedDict

from langgraph.checkpoint.sqlite import SqliteSaver
from langgraph.graph import END, START, StateGraph
from langgraph.types import Command, interrupt
from langsmith import tracing_context

from incident_agents.contracts import Message
from roadwatch_records import (
    SEAT,
    Refusal,
    append,
    canonical,
    check_version,
    current,
    digest,
    ensure,
    fields,
    found,
    identifier,
    initialize,
    integer,
    listing,
    permit,
    require,
    text,
    token,
)
from roadwatch_time import utc_now

from .overview import ROLES
from .tools import Capability, Context, Registry, Request, Result

TOOLS = {
    'original.read': ('sense', '核对上报原件、任务和点位'),
    'risk.read': ('analysis', '按已确认的分项与缺口复核，不推算总分'),
    'citation.read': ('analysis', '对照当前发布版本的适用范围和原文'),
    'order.read': ('handle', '查验现有工单进度，处置动作须另行办理'),
    'verification.read': ('summarize', '核实现场复检与销号依据'),
}


class ConsultRegistry(Registry):
    @staticmethod
    def _authorized(ctx, req):
        msg = ctx.message
        step = ctx.state['steps'][ctx.state['index']]
        return (
            msg.incident_id == ctx.state['incident_id']
            and msg.sender == 'operator'
            and msg.recipient == ctx.node == step['role']
            and msg.kind == 'consult'
            and req.tool == step['tool']
            and req.tool in ctx.state['facts']
            and not req.arguments
        )


def project(ctx):
    state = ctx.state
    tool = state['steps'][state['index']]['tool']
    value = state['facts'][tool]
    return Result('success', TOOLS[tool][1], value)


def registry():
    tools = ConsultRegistry()
    for tool, (role, label) in TOOLS.items():
        tools.register(Capability(tool, role, {'type': 'object', 'properties': {}}, label, project))
    return tools


def template(db, data, aid, version):
    action = data.get('action')
    require(action in ('create', 'revise'))
    fields(data, 'action name steps retries' + (' id reason' if action == 'revise' else ''))
    key = identifier('FLOW') if action == 'create' else token(data['id'])
    if action == 'revise':
        text(data['reason'], 500)
        found(current(db, 'workflows', key))
    steps = data['steps']
    require(isinstance(steps, list) and 1 <= len(steps) <= len(TOOLS))
    seen = set()
    for step in steps:
        fields(step, 'role tool checkpoint')
        tool = token(step['tool'])
        permit(tool in TOOLS and step['role'] in ROLES and TOOLS[tool][0] == step['role'])
        require(tool not in seen and type(step['checkpoint']) is bool)
        seen.add(tool)
    require(any(s['checkpoint'] for s in steps), '至少需要一次人工核对')
    return append(
        db,
        'workflows',
        key,
        version,
        dict(
            data,
            name=text(data['name']),
            retries=integer(data['retries'], 0, 3),
            status='available',
            read_only=True,
        ),
        aid,
    )


class State(TypedDict):
    incident_id: str
    fixture: bool
    steps: list
    facts: dict
    retries: int
    index: int
    records: list
    decisions: list
    status: str


def graph_for(saver):
    tools = registry()

    def consult(state):
        step = state['steps'][state['index']]
        role = step['role']
        msg = Message(state['incident_id'], identifier('MSG'), 'operator', role, 'consult', ROLES[role])
        ctx = Context(state, role, msg)
        for _ in range(1 + state['retries']):
            result = tools.invoke(ctx, Request(step['tool']))
            if result.outcome not in ('failed', 'unavailable'):
                break
        calls = [dict(type=kind, timestamp=utc_now(), payload=call) for kind, call in ctx.events]
        status = 'failed' if result.outcome != 'success' else 'waiting_human' if step['checkpoint'] else 'running'
        return dict(index=state['index'] + 1, records=state['records'] + calls, status=status)

    def approve(state):
        decision = interrupt(dict(step=state['index'], suggestion=state['records'][-1]['payload']['summary']))
        status = 'running' if decision['approved'] else 'rejected'
        return dict(decisions=state['decisions'] + [dict(decision, step=state['index'])], status=status)

    def route(state):
        if state['status'] == 'waiting_human':
            return 'approve'
        if state['status'] != 'running':
            return END
        return 'consult' if state['index'] < len(state['steps']) else 'complete'

    graph = StateGraph(State)
    graph.add_node('consult', consult)
    graph.add_node('approve', approve)
    graph.add_node('complete', lambda state: dict(status='completed'))
    graph.add_edge(START, 'consult')
    for node in ('consult', 'approve'):
        graph.add_conditional_edges(node, route)
    graph.add_edge('complete', END)
    return graph.compile(checkpointer=saver)


class AtomicSaver(SqliteSaver):
    def cursor(self, transaction=True):
        # SqliteSaver serializes background writes with its own lock. Only the
        # outer unit of work may commit, including the receipt on its last line.
        return super().cursor(transaction=False)


class Connection(sqlite3.Connection):
    saver: AtomicSaver


def config(key, checkpoint=None):
    values = {'thread_id': key}
    if checkpoint:
        values['checkpoint_id'] = checkpoint
    return dict(configurable=values, recursion_limit=24)


class Consultations:
    def __init__(self, root, projection, stopped):
        self.path = Path(root) / 'consultations.sqlite3'
        self.projection, self.stopped = projection, stopped
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with self.db(write=True) as db:
            initialize(db)
            db.execute("""CREATE TABLE IF NOT EXISTS next_run_events(
                run_id TEXT, seq INTEGER, body TEXT NOT NULL, PRIMARY KEY(run_id,seq))""")

    @contextmanager
    def db(self, *, write=False):
        with closing(sqlite3.connect(self.path, check_same_thread=False, factory=Connection)) as db, db:
            db.row_factory = sqlite3.Row
            if write:
                db.saver = AtomicSaver(db)
                db.saver.setup()
            db.execute('BEGIN IMMEDIATE' if write else 'BEGIN')
            yield db

    def read(self, name, query):
        with self.db() as db:
            result = listing(db, name, query, 'mission_id status incident_id workflow_id')
        if name == 'workflows':
            result['catalog'] = [
                dict(role=role, name=ROLES[role], tool=key, description=label)
                for key, (role, label) in TOOLS.items()
            ]
        return result

    def poll_events(self, sid, after, *, follow=True):
        if self.stopped.is_set():
            return None
        with self.db() as db:
            run = found(current(db, 'runs', token(sid)))
            events = [
                json.loads(row[0])
                for row in db.execute(
                    'SELECT body FROM next_run_events WHERE run_id=? AND seq>? ORDER BY seq', (sid, after)
                )
            ]
        return events or ([] if follow and run['status'] == 'waiting_human' else None)

    def subscribe(self, query, last):
        fields(query, 'id', 'after follow')
        require(query.get('follow', 'false') in ('true', 'false'))
        try:
            cursor = int(last or query.get('after', '0'))
            if not 0 <= cursor < 2**63:
                raise ValueError
        except ValueError as error:
            raise Refusal(400, 'INVALID_CURSOR', '事件游标无效') from error
        key = token(query['id'])
        events = self.poll_events(key, cursor, follow=query.get('follow') == 'true')
        return self if query.get('follow') == 'true' else Replay(), key, cursor, events

    def mutate(self, db, name, data, aid, version):
        if name == 'workflows':
            return template(db, data, aid, version)
        with tracing_context(enabled=False):
            return self.run(db, data, aid, version)

    def run(self, db, data, aid, version):
        action = data.get('action')
        require(action in ('start', 'approve', 'reject', 'fork'))
        graph = graph_for(db.saver)
        key = identifier('RUN')
        parent, decision = None, None
        offset = 0
        if action == 'start':
            fields(data, 'action workflow_id workflow_version assessment_id', 'citation_id order_id')
            flow = found(
                current(db, 'workflows', token(data['workflow_id']), integer(data['workflow_version'], 1))
            )
            refs = {k: token(data[k]) for k in ('assessment_id', 'citation_id', 'order_id') if k in data}
        else:
            fork = action == 'fork'
            fields(data, 'action id reason checkpoint_id' + (' from_version' if fork else ''))
            reason = text(data['reason'], 500)
            prior = found(
                current(db, 'runs', token(data['id']), integer(data['from_version'], 1) if fork else None)
            )
            if not fork:
                key = prior['id']
                check_version(prior, version)
                offset = len(prior['calls'])
            ensure(
                prior['status'] == 'waiting_human' and data['checkpoint_id'] == prior['checkpoint_id'],
                '请重新核对当前人工检查点',
                'REVISION_CONFLICT',
            )
            flow, refs = prior['template'], prior['references']
        allowed = {s['tool'] for s in flow['steps']}
        facts, mid, incident = self.projection(refs, allowed)
        fingerprint = digest(facts)
        if action == 'start':
            entry = State(
                incident_id=incident,
                fixture=True,
                steps=flow['steps'],
                facts=facts,
                index=0,
                retries=flow['retries'],
                records=[],
                decisions=[],
                status='running',
            )
        else:
            ensure(prior['source_digest'] == fingerprint, '引用已变化，需重新发起', 'EVIDENCE_CONFLICT')
            source = config(prior['id'], prior['checkpoint_id'])
            saved = graph.get_state(source)
            ensure(
                saved.next == ('approve',) and digest(saved.values.get('facts')) == fingerprint,
                '检查点与所核对的事实不符',
                'EVIDENCE_CONFLICT',
            )
            if action == 'fork':
                parent = dict(
                    id=prior['id'], version=prior['version'], checkpoint_id=prior['checkpoint_id'], reason=reason
                )
                # A new thread copies only committed state, never pending resume writes.
                graph.update_state(config(key), saved.values, as_node='consult')
                entry = None
            else:
                parent = prior['parent']
                decision = dict(
                    approved=action == 'approve', reason=reason, actor=SEAT, at=utc_now(), action_id=aid
                )
                entry = Command(resume=decision)
        check_version(current(db, 'runs', key), version)
        graph.invoke(entry, config(key), durability='sync')
        state = graph.get_state(config(key))
        values = state.values
        ensure(
            values['status'] != 'running' and (values['status'] != 'waiting_human' or state.interrupts),
            '图未抵达安全检查点',
        )
        checkpoint = state.config['configurable']['checkpoint_id']
        calls = values['records']
        events = []
        if not version:
            events.append(('session.created', dict(parent=parent, workflow_id=flow['id'])))
        if decision:
            events.append(('approval.received', decision))
        if not parent or version:
            events.extend((r['type'], r['payload']) for r in calls[offset:])
        events.append(
            (
                'approval.required' if state.interrupts else 'session.' + values['status'],
                dict(checkpoint_id=checkpoint, step=values['index']),
            )
        )
        seq = db.execute('SELECT count(*) FROM next_run_events WHERE run_id=?', (key,)).fetchone()[0]
        for kind, payload in events:
            seq += 1
            event = dict(
                schema_version=1,
                provenance=dict(execution='local_read_only', evidence='mock_robot'),
                session_id=key,
                incident_id=incident,
                sequence=seq,
                event_id=f'{key}/{seq}',
                timestamp=utc_now(),
                type=kind,
                payload=payload,
            )
            db.execute('INSERT INTO next_run_events VALUES (?,?,?)', (key, seq, canonical(event)))
        return append(
            db,
            'runs',
            key,
            version,
            dict(
                mission_id=mid,
                incident_id=incident,
                action=action,
                workflow_id=flow['id'],
                template=flow,
                references=refs,
                source_digest=fingerprint,
                calls=calls,
                decisions=values['decisions'],
                parent=parent,
                checkpoint_id=checkpoint,
                status=values['status'],
                sequence=seq,
                read_only=True,
                model_calls=0,
            ),
            aid,
        )


class Replay:
    @staticmethod
    def poll_events(sid, after):
        return None
