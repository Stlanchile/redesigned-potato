"""The HTTP center and the native workspace compete for the same real interrupts."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
import json
import sqlite3
from threading import Barrier, Event
import unittest
from unittest.mock import patch
from uuid import uuid4

from http_support import running
from robot_gateway import RobotConfig
from server import RoadWatchServer
import test_agent_team as team
import test_api_errors as errors
import test_incident_closed_loop as joint
import test_knowledge_runtime as knowledge
import test_swarm_runtime as ordinary
from test_work_orders import Client, DRAFT, LOOKUP, new


class Dual(Client):
    def setUp(self):
        self.j = team.Journey()
        self.addCleanup(self.j.doCleanups)
        self.j.setUp()
        self.app, self.headers = self.j.app, self.j.headers

    def start(self):
        self.j.create()
        self.j.stable('waiting_human')
        self.oid = 'WO-' + self.j.event
        self.path = 'work-orders/' + self.oid
        self.native = self.j.path_for('/actions')

    def command(self, action, **extra):
        p = self.j.stable('waiting_human')['pending_action']
        self.assertIn(action, p.pop('actions'))
        return dict(p, action=action, action_id=uuid4().hex, note='核对处理依据', **extra)

    def send(self, action, state='waiting_human', **extra):
        body = self.command(action, **extra)
        self.fetch(self.path + '/actions', body, 202)
        self.j.stable(state)
        return self.fetch(self.path)

    def test_t04_locate_supplement_and_delayed_session(self):
        j = self.j
        j.report()
        path = 'work-orders?incident_id=' + j.event
        for _ in range(2):
            self.assertEqual(self.fetch(path)['locator']['state'], 'not_started')
        self.assertEqual(j.rt.list_sessions(), [])
        with patch.object(j.rt, 'schedule'):
            j.rt.sensors.import_bytes(joint.sample(j.record))
            j.sid = self.fetch('swarm/sessions',dict(incident_id=j.event),201)['session_id']
            found = self.fetch(path)
            self.assertEqual((found['total'], found['locator']['state']), (0, 'queued'))
        j.rt.schedule(j.sid)
        j.stable('waiting_human')
        oid = 'WO-' + j.event
        first = self.fetch(path)
        self.assertEqual(first['locator']['order_id'], oid)
        self.assertEqual(first['total'], 1)
        before = j.rt.get_session(j.sid)
        self.fetch('work-orders', new(incident_id=j.event),400)
        self.fetch('work-orders', new(related_incident_id=j.event),400)
        self.fetch('work-orders', new(relation='supplement',related_incident_id=j.event),400)
        self.fetch('work-orders', new(relation='supplement',related_incident_id=None,
                                      related_order_id=oid,reason='无效关联'),400)
        self.fetch('work-orders', new(relation='supplement',related_order_id=oid,reason='协作',target_id='P01'),400)
        other = self.draft(relation='supplement',related_incident_id=j.event,reason='整理文字说明')
        more = self.draft(relation='supplement',related_order_id=oid,reason='核查相机')
        self.assertEqual(set(self.fetch('work-orders/' + oid)['supplements']), {other,more})
        self.assertEqual(self.fetch('work-orders?related_incident_id=' + j.event)['total'], 2)
        self.assertEqual(self.fetch('work-orders?related_order_id=' + oid)['total'], 1)
        self.assertEqual(self.fetch('work-orders?mission_id=' + j.mid)['total'], 3)
        self.assertEqual(self.fetch('work-orders/' + other)['incident_id'], None)
        for i,action in enumerate(('approve','acknowledge','feedback','accept'),1):
            self.act(other, action, i)
        self.assertEqual(self.fetch(path)['locator'], first['locator'])
        self.assertEqual(j.rt.get_session(j.sid), before)
        self.assertEqual(self.fetch(j.path[:-1])['hazard_verification'], 'unverified')
        self.assertEqual(j.counts(), (0,0))

    def test_t05_unmanaged_event_and_free_text(self):
        j = self.j
        self.start()
        j.rt.models = ordinary.model
        store = j.rt.evidence
        event, _ = store.report(ordinary.capture(store), dict(ordinary.META, mission_id=j.mid))
        sid = self.fetch('swarm/sessions', dict(incident_id=event['id']), 201)['session_id']
        ordinary.wait(j.rt, sid, 'waiting_human')
        item = self.fetch('work-orders/WO-' + event['id'])
        self.assertIsNone(item['mission_id'])
        self.assertIsNone(item['mission_binding'])
        self.assertEqual(item['session_id'], sid)
        self.assertEqual(self.fetch('work-orders?mission_id=' + j.mid)['total'], 1)
        self.fetch('work-orders?incident_id=EVT-26002',status=400)
        self.fetch('work-orders?incident_id=EVT-API-FFFFFFFFFFFF',status=404)
        self.fetch('work-orders', new(mission_id=j.mid, target_id='P03'),400)
        self.fetch('work-orders', new(relation='supplement',reason='演练',related_incident_id=event['id'],
                                      mission_id=j.mid),400)
        self.assertEqual(self.fetch('work-orders')['total'], 2)

    def test_t05_manual_evidence_reference_never_consumes_feedback(self):
        self.start()
        j = self.j
        other = self.draft(mission_id=j.mid,target_id=joint.POINT)
        self.act(other,'approve',1)
        self.act(other,'acknowledge',2)
        self.send('approve')
        self.send('acknowledge')
        photo = j.photo(1)
        self.act(other,'feedback',3,400,'INVALID_EVIDENCE',evidence_refs=[photo])
        self.act(other,'feedback',3,400,'INVALID_EVIDENCE',evidence_refs=[ordinary.capture(j.rt.evidence)])
        self.act(other,'feedback',3,evidence_refs=[j.record['evidence_id']])
        self.assertEqual(j.rt.evidence.related_ids(j.event), [])
        self.send('feedback', evidence_refs=[photo])
        self.assertEqual(j.rt.evidence.related_ids(j.event), [photo])
        self.assertEqual(self.fetch('work-orders/' + other)['receipts'][-1]['evidence_refs'], [j.record['evidence_id']])

    def test_t08_competing_interrupt(self):
        self.start()
        gate = Barrier(2)
        requests = [(self.path+'/actions', self.command('approve')), (self.native, self.command('reject'))]
        def post(args):
            gate.wait(timeout=4)
            return self.call(*args)
        with ThreadPoolExecutor(2) as pool:
            responses = list(pool.map(post, requests))
        self.assertEqual(sorted((r[0] for r in responses)), [202,409])
        self.assertEqual(next(r[1][errors.CODE] for r in responses if r[0]==409), 'STALE_ACTION_CONTEXT')
        self.j.stable('waiting_human' if responses[0][0]==202 else 'needs_review')
        self.assertEqual(self.fetch(self.path)['version'], 2)
        self.assertEqual(self.fetch('notifications?type=work_order')['total'], 2)
        self.assertEqual(self.fetch(self.path+'/timeline')['total'], 3)
        with self.j.rt.db() as db:
            self.assertEqual(db.execute('SELECT count(*) FROM actions').fetchone()[0], 1)

    def test_t09_exact_replay_both_directions(self):
        self.start()
        url = self.path + '/actions'
        body = self.command('approve')
        self.fetch(self.native,body,202)
        self.j.stable('waiting_human')
        self.assertEqual(self.fetch(url,body,202)['work_order_version'], 2)
        for changed in (dict(body, evidence_refs=[]), dict(body, session_id=self.j.sid), dict(body, note='异文'),
                        dict(body, expected_version=True), dict(body, expected_version=1.0)):
            self.fetch(url,changed,409,'ACTION_ID_CONFLICT')
            self.fetch(self.native,changed,409,'ACTION_ID_CONFLICT')
        second = self.command('acknowledge',session_id=self.j.sid,evidence_refs=[])
        self.fetch(url,second,202)
        self.j.stable('waiting_human')
        self.assertEqual(self.fetch(self.native,second,202)['work_order_version'],3)
        self.fetch(self.native, {k:v for k,v in second.items() if k!='evidence_refs'},409,'ACTION_ID_CONFLICT')
        self.fetch(url,dict(second,session_id='SWARM-'+'0'*32),400,'INVALID_REQUEST')
        self.fetch(url,dict(second,work_order_id='WO-EVT-API-000000000000'),400,'INVALID_REQUEST')
        self.fetch('work-orders/WO-EVT-API-000000000000/actions',second,404)
        self.fetch(url,dict(body,action_id='stale'),409,'STALE_ACTION_CONTEXT')
        self.fetch(url,dict(body,unknown=True),400)
        self.assertEqual(self.fetch('notifications')['total'],3)
        self.assertEqual(self.fetch(self.path+'/timeline')['total'],5)
        self.assertEqual(self.j.counts(),(0,0))

    def test_t10_delayed_failed_and_restarted(self):
        self.start()
        j = self.j
        body = self.command('approve')
        with patch.object(j.rt, 'schedule'):
            receipt = self.fetch(self.path+'/actions', body, 202)
            self.assertEqual(receipt['status'], 'queued')
            detail = self.fetch(self.path)
            self.assertEqual((detail['version'],detail['allowed_actions'],detail['accepted']), (1,[],False))
            self.assertEqual(detail['registration']['action_id'], body['action_id'])
            self.assertEqual(self.fetch('notifications')['pending_count'],0)
        with patch.object(j.rt, 'run', side_effect=RuntimeError('injected')):
            j.rt.schedule(j.sid)
            j.stable('failed')
        self.assertEqual(self.fetch(self.path)['version'], 1)
        self.assertEqual(self.fetch('notifications')['total'], 1)
        j.restart()
        self.fetch(j.path_for('/retry'), {},202)
        j.stable('waiting_human')
        self.assertEqual(self.fetch(self.path)['version'], 2)
        self.assertEqual(self.fetch(self.native,body,202)['work_order_version'],2)
        self.fetch(j.path_for('/cancel'), {},202)
        self.assertEqual(self.fetch(self.path)['allowed_actions'], [])
        self.assertEqual(self.fetch('notifications')['pending_count'],0)

    def test_t11_real_truncated_registration(self):
        self.start()
        body = self.command('approve')
        after = int(self.fetch(self.path)['last_sequence'])
        self.post = lambda data,path: self.call(path.removeprefix('/api/'),data)
        errors.Decisions.cut_response(self, '/api/'+self.path+'/actions', body, 202)
        self.j.stable('waiting_human')
        raw = self.j.rt.events(self.j.sid,after)
        self.assertEqual([r['sequence'] for r in raw],list(range(after+1,after+1+len(raw))))
        receipts = [e['payload'] for e in raw if e['type']=='approval.received']
        self.assertEqual([(r['client_action_id'],r['action'],r['update']['action']) for r in receipts],
                         [(body['action_id'],'approve','approve')])
        self.fetch(LOOKUP,dict(scope='create_order',action_id=body['action_id']),404)
        self.assertEqual(self.fetch('notifications')['total'],2)

    def test_t12_rejection_review_is_not_acceptance(self):
        for prior, action in (((), 'reject'), ((), 'request_review'), (('approve',),'request_review'),
                              (('approve','acknowledge'),'request_review')):
            self.start()
            for move in prior:
                self.send(move)
            detail = self.send(action, 'needs_review')
            self.assertFalse(detail['accepted'] or detail['allowed_actions'])
            self.assertEqual(detail['pending_action']['actions'], ['record_review'])
            with self.subTest(action=action,prior=prior):
                todo = self.fetch('notifications?pending=true')['items']
                self.assertEqual([i['type'] for i in todo], ['review'])
                self.assertEqual(todo[0]['session_id'], self.j.sid)
                self.j.act('record_review')
                self.j.stable('completed')
                self.assertFalse(self.fetch(self.path)['accepted'])
                self.assertEqual(self.fetch('notifications')['pending_count'],0)

    def test_t12_evidence_no_action_and_reassess(self):
        j = self.j
        j.rt.models = lambda *_: lambda *_: joint.model_output('evidence_request', dict(
            source='photo', question='补拍', location=joint.POINT,start=joint.START,end=joint.PHOTO_TIME))
        j.create()
        j.stable('waiting_evidence')
        locator = 'work-orders?incident_id='+j.event
        self.assertEqual(self.fetch(locator)['locator']['state'], 'waiting_evidence')
        first = self.fetch('notifications?type=evidence')['items'][0]
        self.assertTrue(first['pending'])
        with j.rt.db(True) as db:
            j.rt.emit(db,j.sid,'approval.required',j.rt.get_session(j.sid)['pending_action'])
        self.assertEqual(self.fetch('notifications')['total'],1)
        j.rt.models = joint.model
        j.act('supply_photo',[j.photo(1)])
        j.stable('waiting_human')
        self.assertEqual(self.fetch(locator)['total'],1)
        self.assertFalse(self.fetch('notifications/'+first['notification_id'])['pending'])
        self.send_for_review(j)
        j.report()
        j.rt.models = lambda name,state: lambda *_: joint.model_output(
            'no_action',dict(severity='low',evidence_refs=[state['evidence_id']],gaps=[]))
        j.sid = self.fetch('swarm/sessions',dict(incident_id=j.event),201)['session_id']
        j.stable('needs_review')
        found = self.fetch('work-orders?incident_id='+j.event)
        self.assertEqual((found['total'],found['locator']['state']),(0,'no_action'))
        j.act('reassess')
        j.stable('needs_review')
        self.assertEqual(self.fetch('notifications?type=review&pending=true')['total'],1)
        j.act('record_review')
        j.stable('completed')
        self.assertEqual(self.fetch('work-orders')['total'],1)

    @staticmethod
    def send_for_review(j):
        j.act('request_review')
        j.stable('needs_review')
        j.act('record_review')
        j.stable('completed')

    def test_t13_feedback_original_provenance_and_dedup(self):
        self.start()
        j = self.j
        self.send('approve')
        self.send('acknowledge')
        photo = j.photo(1)
        body = self.command('feedback',evidence_refs=[photo])
        url = self.path+'/actions'
        for refs in ([], [j.record['evidence_id']], ['SN-A1'], [j.photo(0)], [photo,photo]):
            self.fetch(url,dict(body,evidence_refs=refs),400,'INVALID_EVIDENCE')
        record = j.rt.evidence.get(photo)
        for key,value in [('inspection_point_id','P01'),('mission_id','another'),('robot_id','another')]:
            with j.rt.evidence._db(write=True) as db:
                db.execute(f'UPDATE evidence SET {key}=? WHERE evidence_id=?',(value,photo))
            self.fetch(url,body,400,'INVALID_EVIDENCE')
            with j.rt.evidence._db(write=True) as db:
                db.execute(f'UPDATE evidence SET {key}=? WHERE evidence_id=?',(record[key],photo))
        image = j.rt.evidence._path(record['file_path'])
        content = image.read_bytes()
        image.rename(image.with_suffix('.backup'))
        self.fetch(url,body,409,'EVIDENCE_CONFLICT')
        image.write_bytes(b'invalid')
        self.fetch(url,body,409,'EVIDENCE_CONFLICT')
        image.write_bytes(content)
        self.assertEqual(j.rt.evidence.related_ids(j.event),[])
        self.fetch(url,body,202)
        j.stable('waiting_human')
        self.send('return_for_followup')
        for ref in (photo,j.photo(1)):
            self.fetch(url,self.command('feedback',evidence_refs=[ref]),400,'INVALID_EVIDENCE')
        self.send('feedback',evidence_refs=[j.photo(2)])
        self.assertEqual(self.fetch(self.path)['version'],6)
        self.assertEqual(j.counts(),(0,0))

    def test_t14_conflict_sensor_revision_and_production(self):
        j = self.j
        j.create(True)
        j.stable('needs_review')
        data = self.fetch('work-orders?incident_id='+j.event)
        self.assertEqual((data['total'],data['locator']['state']),(0,'needs_review'))
        self.assertEqual(self.fetch('notifications?pending=true')['items'][0]['type'],'review')
        self.start()
        data = self.command('approve')
        with patch.object(j.rt.settings,'profile','production'):
            self.fetch(self.path+'/actions',data,409,'AUTHORIZATION_INVALID')
        j.rt.sensors.import_bytes(joint.sample(j.record,revision=2))
        native = self.fetch(self.native,data,409,'AUTHORIZATION_INVALID')
        self.assertEqual(self.fetch(self.path+'/actions',data,409,'AUTHORIZATION_INVALID'), native)
        self.assertEqual(self.fetch(self.path)['version'],1)
        self.assertEqual(j.counts(),(0,0))

    def test_t15_close_before_feedback_and_acceptance(self):
        self.start()
        j = self.j
        self.send('approve')
        self.send('acknowledge')
        closed = j.send('actions',action='close')
        original = self.fetch(j.path+'report')
        self.assertEqual(original['sha256'],closed['report_sha256'])
        before = self.fetch('missions/follow-ups')
        self.send('feedback',evidence_refs=[j.photo(1)])
        final = self.send('accept','completed')
        self.assertTrue(final['accepted'] and final['report_id'] and final['lesson_id'])
        self.assertEqual(self.fetch(j.path+'report'),original)
        self.assertEqual(self.fetch('missions/follow-ups'),before)
        self.assertTrue(self.fetch(j.path[:-1])['incidents'][0]['order']['accepted'])
        self.assertEqual(self.fetch(j.path[:-1])['hazard_verification'],'unverified')
        self.assertEqual(len(self.fetch('knowledge/lessons')['lessons']),1)
        self.assertEqual(j.counts(),(0,0))

    def test_t16_t17_read_rebuild_replay_both_entries(self):
        self.start()
        first = self.fetch('notifications')['items'][0]
        self.fetch('notifications/read',dict(action_id='read',notification_ids=[first['notification_id']]))
        self.assertTrue(self.fetch('notifications/'+first['notification_id'])['pending'])
        body = self.command('approve')
        self.fetch(self.native, body,202)
        self.j.stable('waiting_human')
        self.fetch(self.path+'/actions',body,202)
        self.send('acknowledge')
        prior = self.fetch('notifications')
        self.assertEqual([prior[k] for k in ('total','unread_count','pending_count')],[3,2,1])
        self.j.restart()
        self.assertEqual(self.fetch('notifications'), prior)
        self.assertEqual(self.fetch('notifications?order_id='+self.oid)['items'],prior['items'])
        self.assertFalse(self.fetch('notifications/'+first['notification_id'])['pending'])

    def test_t19_cross_source_version_replacement_and_64_bit(self):
        self.start()
        with self.j.rt.db(True) as db:
            db.execute("INSERT INTO events VALUES(?,?,?,'graph.updated','{}')",
                       (self.j.sid, 2**53+1, '2026-12-23T00:00:00.000Z'))
        self.assertEqual(self.fetch(self.path)['last_sequence'],str(2**53+1))
        created_at = self.fetch(self.path)['created_at']
        self.app.dispatch_store.clock = lambda: created_at
        self.draft()
        self.draft()
        first = self.fetch('work-orders?limit=1')
        initial = self.fetch('notifications?limit=1')
        self.send('approve')
        self.draft()
        for name,page in (('work-orders',first),('notifications',initial)):
            rows = list(page['items'])
            while page['next_cursor']:
                page = self.fetch(name+'?limit=1&cursor='+page['next_cursor'])
                rows.extend(page['items'])
            self.assertEqual(len(rows),3)
            self.assertEqual(set(i['version'] for i in rows),{1})
            self.assertEqual(len(set(i['order_id'] for i in rows)),3)
        self.assertEqual(self.fetch('work-orders')['total'],4)
        self.assertEqual(self.fetch('notifications')['total'],5)

    def test_t20_missing_registration_degrades_all_views(self):
        self.start()
        self.send('approve')
        self.draft()
        with self.j.rt.db(True) as db:
            db.execute('DELETE FROM actions WHERE sid=?', (self.j.sid,))
        self.fetch(self.path,status=409,code='STATE_CONFLICT')
        for name in ('work-orders', 'notifications'):
            mixed = self.fetch(name)
            self.assertEqual(mixed['sources']['swarm'], 'STATE_CONFLICT')
            self.assertTrue(mixed['partial'])
            self.assertEqual(mixed['count_scope'], ['manual'])
            self.assertEqual(mixed['total'], 1)
            self.fetch(name+'?source=swarm',status=409,code='STATE_CONFLICT')

    def test_t20_orphan_cannot_be_reported_as_no_session(self):
        self.start()
        self.draft()
        with self.j.rt.db(True) as db:
            db.execute('DELETE FROM sessions WHERE id=?', (self.j.sid,))
        self.fetch(self.path, status=409, code='STATE_CONFLICT')
        located = self.fetch('work-orders?incident_id='+self.j.event)
        self.assertEqual(located['locator']['state'], 'unavailable')
        for name in ('work-orders', 'notifications'):
            mixed = self.fetch(name)
            self.assertEqual(mixed['sources']['swarm'], 'STATE_CONFLICT')
            self.assertTrue(mixed['partial'])
            self.assertEqual(mixed['count_scope'], ['manual'])
            self.assertEqual(mixed['total'], 1)
        self.assertEqual(self.fetch('work-orders?source=manual')['total'], 1)

    def test_t18_office_announcement_survives_unavailable_target(self):
        self.start()
        publish = dict(action_id='hint', order_id=self.oid, title='交接', content='安排复查')
        key = self.fetch('notifications',publish,201)['notification_id']
        with self.j.rt.db() as db:
            db.execute('BEGIN EXCLUSIVE')
            item = self.fetch('notifications/'+key)
            self.assertEqual(item['content'], publish['content'])
            self.assertEqual(item['reason'],'STORAGE_BUSY')
            self.assertIsNone(item['current_status'])
        self.assertEqual(self.fetch('notifications/'+key)['current_status'],'draft')

    def test_t20_t22_release_ownership_before_registration(self):
        self.start()
        rt = self.j.rt
        body = self.command('approve')
        before = rt.events(self.j.sid,0)
        reached, proceed = Event(), Event()
        original = rt.resume_session

        def pause(*args):
            reached.set()
            self.assertTrue(proceed.wait(5))
            return original(*args)

        with patch.object(rt,'resume_session',pause), ThreadPoolExecutor(1) as pool:
            task = pool.submit(self.fetch,self.path+'/actions',body,503,'SERVICE_UNAVAILABLE')
            self.assertTrue(reached.wait(5))
            rt.close()
            proceed.set()
            task.result(timeout=5)
        self.fetch(self.native,body,503,'SERVICE_UNAVAILABLE')
        self.assertEqual(rt.events(self.j.sid,0),before)
        with rt.db() as db:
            self.assertEqual(db.execute('SELECT count(*) FROM actions').fetchone()[0],0)

    def test_t22_lookup_precedes_write_and_reads_are_passive(self):
        self.start()
        relations = self.app.dispatch.swarm.relations
        mission = relations.mission
        store = self.app.dispatch_store
        self.draft()

        def check_unlocked(mid, point):
            with closing(sqlite3.connect(store.path, timeout=0)) as other:
                other.execute('BEGIN IMMEDIATE')
                other.rollback()
            return mission(mid, point)

        body = new(mission_id=self.j.mid)
        with patch.object(relations, 'mission', side_effect=check_unlocked) as lookup:
            created = self.fetch('work-orders', body, 201)
            lookup.assert_called_once_with(self.j.mid, None)
        j = self.j
        events, devices = j.rt.events(j.sid,0), j.counts()
        inbox = self.fetch('notifications')
        with closing(sqlite3.connect(store.path)) as db:
            before = db.execute('PRAGMA data_version').fetchone()
            for _ in range(3):
                self.fetch('work-orders')
                self.fetch(self.path)
                self.fetch(self.path+'/timeline')
                self.fetch('notifications/'+inbox['items'][0]['notification_id'])
                self.assertEqual(self.fetch('notifications'),inbox)
                self.assertEqual(self.fetch(LOOKUP,dict(scope='create_order',action_id=body['action_id'])),created)
            self.assertEqual(db.execute('PRAGMA data_version').fetchone(),before)
        self.assertEqual(j.rt.events(j.sid,0),events)
        self.assertEqual(j.counts(),devices)

    def test_t20_consistency_and_runtime_closed(self):
        self.start()
        dbpath = self.j.rt.path
        self.draft()
        with closing(sqlite3.connect(dbpath)) as db:
            db.execute('UPDATE orders SET version=7')
            db.commit()
            self.fetch(self.path,status=409,code='STATE_CONFLICT')
            self.fetch(self.path+'/actions',self.command_from_raw(),409,'STATE_CONFLICT')
            self.assertTrue(self.fetch('work-orders')['partial'])
            db.execute('UPDATE orders SET version=1')
            db.commit()
        self.assertFalse(self.fetch('work-orders')['partial'])
        body = self.command('approve')
        self.j.rt.close()
        detail = self.fetch(self.path)
        self.assertEqual(detail['unavailable_reason'],'RUNTIME_CLOSED')
        self.assertFalse(detail['allowed_actions'])
        self.fetch(self.path+'/actions',body,503,'SERVICE_UNAVAILABLE')
        self.j.restart()
        self.assertEqual(self.fetch(self.path)['version'],1)

    def command_from_raw(self):
        p = self.j.rt.get_session(self.j.sid)['pending_action']
        return {k:v for k,v in p.items() if k!='actions'} | dict(note='check',action='approve',action_id='x')


class Governed(Client):
    def test_t10_t14_withdrawal_before_and_after_registration(self):
        for queued in (False, True):
            k = knowledge.Operational()
            self.addCleanup(k.doCleanups)
            k.setUp()
            self.assertEqual(k.start()['status'],'waiting_human')
            server = RoadWatchServer(('127.0.0.1',0),RobotConfig(),k.evidence.root,k.store,k.settings)
            self.app = self.enterContext(running(server))
            self.app.swarm = k.rt
            self.headers = dict(Origin='http://127.0.0.1:' + str(server.server_port))
            path = 'work-orders/WO-' + k.event
            if queued:
                with patch.object(k.rt,'schedule'):
                    self.fetch(path+'/actions',k.command('approve'),202)
            k.store.transition(k.key,'withdraw','admin','test')
            if queued:
                k.rt.schedule(k.sid)
                self.assertEqual(knowledge.stopped(k.rt,k.sid)['status'],'needs_review')
                self.assertEqual(self.fetch('notifications?pending=true')['items'][0]['type'],'review')
            else:
                self.fetch(path+'/actions',k.command('approve'),409,'AUTHORIZATION_INVALID')
            self.assertEqual(self.fetch(path)['status'],'draft')
            self.assertFalse(self.fetch(path)['accepted'])
