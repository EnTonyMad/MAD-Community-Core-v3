#!/usr/bin/env python3
"""Protocol D2 local SQLite emulator runner. Synthetic-only; no network access."""
from __future__ import annotations
import argparse, csv, hashlib, heapq, importlib.util, json, os, platform, random, resource, sqlite3, sys, time, statistics, signal, re
from datetime import datetime, timezone
from pathlib import Path

HERE=Path(__file__).resolve().parent
spec=importlib.util.spec_from_file_location('mad213_harness', HERE/'harness.py')
h=importlib.util.module_from_spec(spec); spec.loader.exec_module(h)


def utc(): return datetime.now(timezone.utc).isoformat()
def digest(value): return h.sha(h.canonical_bytes(value))


def d2_semantics(adapter, events, conflict_event):
    adapter.db.execute('CREATE TABLE IF NOT EXISTS d2_idempotency (key TEXT PRIMARY KEY, body_sha TEXT NOT NULL)')
    adapter.db.commit()
    def deliver(event):
        key=event['idempotency_key']; body_sha=digest(event)
        with adapter.lock:
            row=adapter.db.execute('SELECT body_sha FROM d2_idempotency WHERE key=?',(key,)).fetchone()
            if row:
                if row[0] == body_sha: return 'duplicate'
                adapter.record_conflict('d2-'+key, {**event, 'outcome':'quarantined'})
                return 'conflict'
            adapter.statement_count += 2
            adapter.db.execute('INSERT INTO d2_idempotency VALUES (?,?)',(key,body_sha))
            adapter.db.execute('INSERT INTO records VALUES (?,?)',(f"{event['_collection']}/{event['id']}",json.dumps(event,sort_keys=True)))
            adapter.db.commit()
            return 'inserted'
    def permission(role):
        grants=adapter.get_authority(role)
        if role=='public': return bool(grants and grants['read_public'] and not grants['read_internal'] and not grants['write'])
        if role=='internal': return bool(grants and grants['read_internal'] and not grants['write'])
        if role=='moderator': return bool(grants and grants['write']=='moderation_only')
        if role=='technical': return bool(grants and grants['write']=='technical_only')
        if role=='revoked': return bool(grants and not grants['read_internal'] and not grants['write'] and not grants['active_session'])
        return False
    return deliver, permission


def planned_fault_retry_offsets():
    offsets=[]
    for target in range(95,100):
        first=3*target
        offsets.extend(first+delay for delay in retries_for_target(target))
    return sorted(x for x in offsets if 300 <= x < 360)


def retries_for_target(target):
    """Exactly the plan-selected five events receive two additional attempts."""
    return (5,30) if target in range(95,100) else ()


def preflight(out):
    """Functional semantics gate only; intentionally has no elapsed protocol window."""
    events, conflict_event, manifest=h.build_d2_trace(1)
    common_manifest={k:v for k,v in manifest.items() if k!='repetition'}
    for repetition in (1,2,3):
        _, _, generated=h.build_d2_trace(repetition)
        path=HERE/f'evidence/d2-s-trace-manifest-r{repetition}.json'
        if not path.is_file() or json.loads(path.read_bytes())!=generated:
            raise RuntimeError(f'D2 repetition {repetition} manifest does not match deterministic generator')
        if {k:v for k,v in generated.items() if k!='repetition'}!=common_manifest:
            raise RuntimeError('D2 repetitions differ in required protocol parameters')
    if manifest['deliveries'] != {'unique':100,'duplicates':10,'conflicts':1,'additional_retries':10,'total':121}:
        raise RuntimeError('D2 manifest count gate failed')
    if len(events)!=100 or len(manifest['read_actions'])!=100 or len(manifest['permission_actions'])!=20:
        raise RuntimeError('D2 manifest action count gate failed')
    if any('target' not in x for x in manifest['unique_actions']+manifest['duplicate_actions']+manifest['conflict_actions']+manifest['read_actions']):
        raise RuntimeError('D2 target action shape gate failed')
    if any('role' not in x or 'target' in x for x in manifest['permission_actions']):
        raise RuntimeError('D2 permission action shape gate failed')
    retry_schedule={i:retries_for_target(i) for i in range(100) if retries_for_target(i)}
    if retry_schedule!={i:(5,30) for i in range(95,100)} or sum(map(len,retry_schedule.values()))!=10 or planned_fault_retry_offsets()!=[302,315,318,321,324,327]:
        raise RuntimeError('D2 selected-retry schedule gate failed')
    expected=[{**e} for e in events]
    work=Path(out)/'d2-preflight.sqlite'; work.parent.mkdir(parents=True,exist_ok=True)
    try: work.unlink()
    except FileNotFoundError: pass
    a=h.SQLiteAdapter(str(work))
    try:
        a.load(h.flattened_fixture(h.build_fixture('S')))
        for role,grants in h.authority_rules().items(): a.set_authority(role,grants)
        deliver,permission=d2_semantics(a,events,conflict_event)
        assert deliver(events[0])=='inserted'
        assert deliver(events[0])=='duplicate'
        assert deliver(conflict_event)=='conflict'
        assert len([r for r in a.canonical_state() if r.get('_collection')=='d2-events'])==1
        assert all(permission(role) for role in ('public','internal','moderator','technical','revoked'))
        backup=str(Path(out)/'d2-preflight-copy.sqlite')
        copied=a.snapshot_restore(backup)
        expected_state=sorted(h.flattened_fixture(h.build_fixture('S'))+[events[0]],key=lambda x:f'{x["_collection"]}/{x["id"]}')
        assert h.canonical_bytes(copied)==h.canonical_bytes(expected_state)
        assert h.canonical_bytes(a.canonical_state())==h.canonical_bytes(expected_state)
        expected_meta={'conflicts':[('d2-d2-key-000',{**conflict_event,'outcome':'quarantined'})],
            'authority':sorted(h.authority_rules().items())}
        assert h.canonical_bytes(a.metadata_state())==h.canonical_bytes(expected_meta)
    finally: a.close()
    print(json.dumps({'status':'PREFLIGHT_PASS','verified_repetitions':[1,2,3],
      'common_protocol_parameters_sha256':h.sha(h.canonical_bytes(common_manifest)),
      'manifest_counts':manifest['deliveries'],
      'unique_duplicate_conflict':'PASS','selected_retry_schedule':'PASS','planned_outage_retry_count':len(planned_fault_retry_offsets()),'oracle_state_and_quarantine':'PASS','authority_revoke_vector':'PASS',
      'isolated_copy_restore':'PASS','measurement_series':0,'fake_clock':False,'provider_requests':0},sort_keys=True))


def run(series_id,repetition,out):
    if repetition not in (1,2,3): raise ValueError('D2 requires repetition 1, 2, or 3')
    if not re.fullmatch(fr'D2-S-D1local-r{repetition}-[A-Za-z0-9][A-Za-z0-9-]*',series_id):
        raise ValueError(f'series ID must encode the selected repetition: D2-S-D1local-r{repetition}-<unique-id>')
    out=Path(out).resolve()
    if Path('/workspace') in out.parents: raise RuntimeError('private raw must remain outside Git workspace')
    out.mkdir(parents=True,exist_ok=True)
    raw=out/'private'/f'{series_id}.csv'; cp=out/'checkpoints'/f'{series_id}.json'; summary=out/'summaries'/f'{series_id}.json'
    from continuity import ContinuityBlocked, reconcile_interrupted, require_authoritative_runtime_window
    if cp.exists() and not summary.exists(): reconcile_interrupted(cp,summary)
    for p in (raw,cp,summary):
        if p.exists(): raise RuntimeError('series ID exists; use a new complete series ID')
    try:
        require_authoritative_runtime_window(minimum_seconds=600 + 1200)
    except ContinuityBlocked as exc:
        raise RuntimeError(f'continuity gate blocked before resource gate or measurement: {exc}') from exc
    events,conflict_event,manifest=h.build_d2_trace(repetition)
    manifest_path=HERE/f'evidence/d2-s-trace-manifest-r{repetition}.json'
    manifest_bytes=manifest_path.read_bytes()
    if json.loads(manifest_bytes)!=manifest: raise RuntimeError('committed D2 manifest mismatch')
    manifest_sha=h.sha(manifest_bytes)
    gate=h.resource_gate(out); print('LIVE_RESOURCE_GATE '+json.dumps(gate,sort_keys=True),flush=True)
    if not gate['pass']: raise RuntimeError('live resource gate failed; no D2 series started')
    if hasattr(os,'sched_setaffinity'): os.sched_setaffinity(0,set(sorted(os.sched_getaffinity(0))[:4]))
    resource.setrlimit(resource.RLIMIT_AS,(8*1024**3,8*1024**3))
    raw.parent.mkdir(parents=True,exist_ok=True); cp.parent.mkdir(parents=True,exist_ok=True); summary.parent.mkdir(parents=True,exist_ok=True)
    work=out/f'runtime-d2-{series_id}'; work.mkdir(parents=True,exist_ok=True)
    adapter=h.SQLiteAdapter(str(work/'database.sqlite'))
    columns=['baseline','seed','scenario','scale','repetition','series_id','runtime','manifest_sha256','phase','sequence','command_id','operation','input_key','input_sha256','planned_offset_s','actual_offset_s','start_utc','end_utc','start_monotonic_ns','end_monotonic_ns','latency_ns','outcome','expected_fault','result_sha256','statement_delta','provider_requests']
    f=raw.open('w',newline='',encoding='utf-8'); writer=csv.DictWriter(f,fieldnames=columns); writer.writeheader(); f.flush()
    base=h.flattened_fixture(h.build_fixture('S')); oracle_events=events
    for role,grants in h.authority_rules().items(): adapter.set_authority(role,grants)
    adapter.load(base)
    deliver,permission=h.d2_semantics(adapter,events,conflict_event) if hasattr(h,'d2_semantics') else (None,None)
    # The measurement semantics are duplicated here (not derived from candidate output).
    def apply_delivery(event):
        key=event['idempotency_key']; body_sha=digest(event)
        with adapter.lock:
            row=adapter.db.execute('SELECT body_sha FROM d2_idempotency WHERE key=?',(key,)).fetchone()
            if row:
                if row[0]==body_sha: return 'duplicate'
                adapter.record_conflict('d2-'+key,{**event,'outcome':'quarantined'}); return 'conflict'
            adapter.statement_count+=2
            adapter.db.execute('INSERT INTO d2_idempotency VALUES (?,?)',(key,body_sha))
            adapter.db.execute('INSERT INTO records VALUES (?,?)',(f"{event['_collection']}/{event['id']}",json.dumps(event,sort_keys=True)))
            adapter.db.commit(); return 'inserted'
    def check_role(role):
        g=adapter.get_authority(role)
        return {'public':lambda:g['read_public'] and not g['read_internal'] and not g['write'],
          'internal':lambda:g['read_internal'] and not g['write'],'moderator':lambda:g['write']=='moderation_only',
          'technical':lambda:g['write']=='technical_only','revoked':lambda:not g['read_internal'] and not g['write'] and not g['active_session']}[role]()
    state={'baseline':h.BASELINE,'seed':h.SEED,'scenario':'D2','scale':'S','repetition':repetition,'series_id':series_id,'measurement_id':series_id,'manifest_sha256':manifest_sha,
      'trace_sha256':manifest['commands_sha256'],'runtime':adapter.label,'resource_gate':gate,'status':'PREPARED','provider_requests':0,
      'updated_utc':utc(),'updated_monotonic_ns':time.monotonic_ns()}; h.checkpoint(cp,state)
    def mark_interrupted(signum, frame):
        state.update({'status':'INCONCLUSIVE','stop_reason':'SIGINT; continuous phase must restart with a new series ID','updated_utc':utc(),'updated_monotonic_ns':time.monotonic_ns()})
        try: f.flush(); os.fsync(f.fileno())
        finally: h.checkpoint(cp,state)
        raise KeyboardInterrupt
    signal.signal(signal.SIGINT,mark_interrupted)
    # Raw row writer is shared by cold probes, warm-up, warm probe, and D2 window.
    def write_row(phase,seq,cid,op,key,input_value,planned,start_ns,startutc,offset,outcome,expected_fault,result,delta):
        end_ns=time.monotonic_ns(); writer.writerow({'baseline':h.BASELINE,'seed':h.SEED,'scenario':'D2','scale':'S','repetition':repetition,'series_id':series_id,'runtime':adapter.label,'manifest_sha256':manifest_sha,'phase':phase,
          'sequence':seq,'command_id':cid,'operation':op,'input_key':key,'input_sha256':digest(input_value) if input_value is not None else '',
          'planned_offset_s':planned,'actual_offset_s':offset,'start_utc':startutc,'end_utc':utc(),'start_monotonic_ns':start_ns,'end_monotonic_ns':end_ns,
          'latency_ns':end_ns-start_ns,'outcome':outcome,'expected_fault':expected_fault,'result_sha256':digest(result) if result is not None else '',
          'statement_delta':delta,'provider_requests':0}); f.flush()
        return end_ns
    adapter.db.execute('CREATE TABLE IF NOT EXISTS d2_idempotency (key TEXT PRIMARY KEY, body_sha TEXT NOT NULL)'); adapter.db.commit()
    # Plan-required cold probes and 10-minute 120-operation warm-up.
    cold_commands=h.protocol_probe_commands('d2-cold-probe')
    for seq,cmd in enumerate(cold_commands):
        started=time.monotonic_ns(); started_utc=utc(); before=adapter.statement_count; cat=cmd['probe_category']; key=cmd['key']
        if cat=='list': result=adapter.list_collection(key); logical='R'
        elif cat in ('card','profile'): result=adapter.get(key); logical='R'
        elif cat=='aggregate': result=adapter.aggregate(); logical='A'
        else: result=adapter.get_authority(key); logical='R'
        write_row('cold-probe',seq,cmd['command_id'],logical,key,cmd,0,started,started_utc,0,'ok',False,result,adapter.statement_count-before)
    warm=([{'op':'R','key':f'matches/synthetic-match-{i%300:06d}','command_id':f'd2-warm-r-{i:03d}'} for i in range(60)]+
          [{'op':'RA','key':f'matches/synthetic-match-{i%300:06d}','command_id':f'd2-warm-ra-{i:03d}'} for i in range(30)])
    random.Random(h.SEED).shuffle(warm)
    warm_start=time.monotonic(); warm_start_utc=utc(); warm_counts={'R':0,'A':0,'unique_commands':0}; warm_samples=[]; next_warm_sample=warm_start+60
    for t,cmd in enumerate(warm):
        due=warm_start+(t/len(warm))*600
        while time.monotonic()<due:
            if time.monotonic()>=next_warm_sample:
                snap=h.local_resource_snapshot(out); warm_samples.append(snap)
                if not snap['pass']: raise RuntimeError('resource gate exceeded during D2 warm-up')
                state.update({'status':'PREPARING','warmup_resource_observations':warm_samples,'updated_utc':utc(),'updated_monotonic_ns':time.monotonic_ns()}); f.flush(); os.fsync(f.fileno()); h.checkpoint(cp,state)
                next_warm_sample=time.monotonic()+60
            time.sleep(min(.05,due-time.monotonic()))
        started=time.monotonic_ns(); started_utc=utc(); before=adapter.statement_count; key=cmd['key']
        if cmd['op']=='RA':
            result=adapter.get(key); write_row('warmup-10m',t,cmd['command_id'],'R',key,cmd,t/len(warm)*600,started,started_utc,time.monotonic()-warm_start,'ok',False,result,adapter.statement_count-before); warm_counts['R']+=1
            before=adapter.statement_count; result2=adapter.aggregate(); write_row('warmup-10m',t,cmd['command_id']+'-nested-A','A',key,cmd,t/len(warm)*600,started,started_utc,time.monotonic()-warm_start,'ok',False,result2,adapter.statement_count-before); warm_counts['A']+=1
        else:
            result=adapter.get(key); write_row('warmup-10m',t,cmd['command_id'],'R',key,cmd,t/len(warm)*600,started,started_utc,time.monotonic()-warm_start,'ok',False,result,adapter.statement_count-before); warm_counts['R']+=1
        warm_counts['unique_commands']+=1
    warm_end=warm_start+600
    while time.monotonic()<warm_end:
        if time.monotonic()>=next_warm_sample:
            snap=h.local_resource_snapshot(out); warm_samples.append(snap)
            if not snap['pass']: raise RuntimeError('resource gate exceeded during D2 warm-up')
            state.update({'status':'PREPARING','warmup_resource_observations':warm_samples,'updated_utc':utc(),'updated_monotonic_ns':time.monotonic_ns()}); f.flush(); os.fsync(f.fileno()); h.checkpoint(cp,state)
            next_warm_sample=time.monotonic()+60
        time.sleep(min(.05,warm_end-time.monotonic()))
    warm_result={'start_utc':warm_start_utc,'end_utc':utc(),'actual_s':time.monotonic()-warm_start,'counts':warm_counts,'resource_observations':warm_samples}
    # Warm probe is recorded within pre-window preparation, not counted in the D2 1200s.
    warm_probe_counts={'list':0,'card':0,'profile':0,'aggregate':0,'permission':0}
    for seq,cmd in enumerate(h.protocol_probe_commands('d2-warm-probe')):
        start=time.monotonic_ns(); startutc=utc(); before=adapter.statement_count; key=cmd['key']; cat=cmd['probe_category']
        if cat=='list': result=adapter.list_collection(key); logical='R'
        elif cat in ('card','profile'): result=adapter.get(key); logical='R'
        elif cat=='aggregate': result=adapter.aggregate(); logical='A'
        else: result=adapter.get_authority(key); logical='R'
        write_row('warm-probe',seq,cmd['command_id'],logical,key,cmd,0,start,startutc,0,'ok',False,result,adapter.statement_count-before); warm_probe_counts[cat]+=1
    if warm_counts!={'R':90,'A':30,'unique_commands':90} or warm_probe_counts!={'list':2,'card':2,'profile':2,'aggregate':2,'permission':2}:
        raise RuntimeError('D2 warm-up/probe gate failed; D2 window not started')
    # Independent D2 window; operations dispatch against real monotonic offsets.
    d2_start=time.monotonic(); d2_start_ns=time.monotonic_ns(); d2_start_utc=utc(); window_end=d2_start+1200
    state.update({'status':'IN_PROGRESS','d2_start_utc':d2_start_utc,'d2_start_monotonic_ns':d2_start_ns,'updated_utc':utc()}); h.checkpoint(cp,state)
    actions=[]; seq=0; delivery_count=0
    for item in manifest['unique_actions']+manifest['duplicate_actions']+manifest['conflict_actions']+manifest['read_actions']+manifest['permission_actions']:
        heapq.heappush(actions,(item['offset_s'],seq,dict(item))); seq+=1
    first_attempt={}; retries_added=0; retry_completions=[]; error_count=0; unexpected=0; read_ok=0; permission_ok=0; delivery_outcomes=[]; resource_samples=[]
    last_resource=d2_start+60; raw_sequence=0
    try:
        while time.monotonic()<window_end:
            now=time.monotonic(); elapsed=now-d2_start
            if now>=last_resource:
                snap=h.local_resource_snapshot(out); resource_samples.append(snap); state.update({'status':'IN_PROGRESS','resource_observations':resource_samples,'updated_utc':utc(),'updated_monotonic_ns':time.monotonic_ns()}); f.flush(); os.fsync(f.fileno()); h.checkpoint(cp,state)
                if not snap['pass']: raise RuntimeError('resource gate exceeded; D2 stopped')
                last_resource=now+60
            if not actions:
                time.sleep(min(.05,window_end-now)); continue
            due,_,action=actions[0]
            if now<d2_start+due:
                time.sleep(min(.05,d2_start+due-now)); continue
            heapq.heappop(actions); started=time.monotonic_ns(); startutc=utc(); actual_offset=time.monotonic()-d2_start
            kind=action['kind']; category=action.get('category'); target=action.get('target'); key=f'd2-key-{target:03d}' if kind=='delivery' else (f'd2-event-{target:03d}' if kind=='read' else action.get('role',''))
            before=adapter.statement_count; outcome='ok'; expected_fault=False; result=None
            if kind=='delivery':
                delivery_count+=1
                is_conflict=(category=='conflict') or action.get('retry_conflict',False)
                event=conflict_event if is_conflict else events[target]
                input_value=event
                if target not in first_attempt and category=='unique':
                    first_attempt[target]=started
                    for delta in retries_for_target(target):
                        tag=f'{delta}s'
                        retry={'kind':'delivery','category':'retry','target':target,'retry_after_s':delta,'command_id':f'd2-delivery-retry-{target:03d}-{tag}'}
                        heapq.heappush(actions,(max(0,(started-d2_start_ns)/1e9+delta),seq,retry));seq+=1;retries_added+=1
                if 300 <= actual_offset < 360:
                    outcome='expected_simulated_db_error'; expected_fault=True; error_count+=1
                    if category=='retry': retry_completions.append({'command_id':action['command_id'],'target':target,'retry_after_s':action['retry_after_s'],'actual_offset_s':actual_offset,'outcome':outcome})
                else:
                    result=apply_delivery(event)
                    if category=='unique' and result!='inserted': unexpected+=1; outcome='unexpected_'+result
                    elif category=='duplicate' and result!='duplicate': unexpected+=1; outcome='unexpected_'+result
                    elif category=='conflict' and result!='conflict': unexpected+=1; outcome='unexpected_'+result
                    elif category=='retry':
                        if result not in ('duplicate','inserted'): unexpected+=1; outcome='unexpected_'+result
                        retry_completions.append({'command_id':action['command_id'],'target':target,'retry_after_s':action['retry_after_s'],'actual_offset_s':actual_offset,'outcome':result})
                delivery_outcomes.append({'command_id':action['command_id'],'category':category,'actual_offset_s':actual_offset,'outcome':outcome if expected_fault else result,'expected_fault':expected_fault})
            elif kind=='read':
                result=adapter.get(f"d2-events/d2-event-{target:03d}"); expected_event=events[target]
                if result==expected_event: read_ok+=1
                else: unexpected+=1; outcome='unexpected_read_mismatch'
                input_value={'target':target,'expected_sha256':digest(expected_event)}
            elif kind=='permission':
                result=check_role(action['role'])
                if result: permission_ok+=1
                else: unexpected+=1; outcome='unexpected_permission_mismatch'
                input_value={'role':action['role'],'expected':True}
            else: raise RuntimeError(f'unknown D2 action kind {kind}')
            write_row('D2-20m',raw_sequence,action['command_id'],('DELIVERY' if kind=='delivery' else kind.upper()),key,input_value,due,started,startutc,actual_offset,outcome,expected_fault,result,adapter.statement_count-before); raw_sequence+=1
            if raw_sequence%20==0:
                f.flush(); os.fsync(f.fileno()); state.update({'status':'IN_PROGRESS','delivered':raw_sequence,'retry_completions':retry_completions,'updated_utc':utc(),'updated_monotonic_ns':time.monotonic_ns()}); h.checkpoint(cp,state)
        # All planned actions must be inside the window; none may be stitched or omitted.
        final_action_count=raw_sequence; actual_duration=time.monotonic()-d2_start
        expected_state=sorted(base+oracle_events,key=lambda x:f'{x["_collection"]}/{x["id"]}')
        expected_state_sha=digest(expected_state); actual_state=adapter.canonical_state(); actual_sha=digest(actual_state)
        backup=out/'backups'/f'{series_id}.copy'; copied=adapter.snapshot_restore(str(backup)); restored=adapter.canonical_state(); restored_sha=digest(restored)
        expected_meta={'conflicts':[('d2-d2-key-000',{**conflict_event,'outcome':'quarantined'})], 'authority':sorted(h.authority_rules().items())}
        metadata=adapter.metadata_state(); metadata_ok=h.canonical_bytes(metadata)==h.canonical_bytes(expected_meta)
        authority_ok=all(check_role(role) for role in ('public','internal','moderator','technical','revoked'))
        d2_records=[x for x in actual_state if x.get('_collection')=='d2-events']
        counts={'deliveries':delivery_count,'unique_input_events':100,'duplicate_deliveries':10,'conflicts':1,'retry_deliveries':retries_added,'retry_completions':len(retry_completions),'result_reads':read_ok,'permission_checks':permission_ok,'expected_simulated_db_errors':error_count,'unexpected_errors_or_mismatches':unexpected}
        passed=(actual_duration>=1200 and delivery_count==121 and retries_added==10 and len(retry_completions)==10 and read_ok==100 and permission_ok==20 and error_count==6 and unexpected==0 and len(d2_records)==100 and actual_sha==expected_state_sha and digest(copied)==expected_state_sha and restored_sha==expected_state_sha and metadata_ok and authority_ok and all(x['pass'] for x in resource_samples))
        f.flush(); os.fsync(f.fileno()); raw_sha=h.sha(raw.read_bytes())
        latency_groups={}
        with raw.open(newline='',encoding='utf-8') as rf:
            for row in csv.DictReader(rf):
                if row['phase']!='D2-20m': continue
                latency_groups.setdefault(row['operation'],[]).append(int(row['latency_ns']))
        percentiles={}
        for op,vals in sorted(latency_groups.items()):
            vals.sort(); n=len(vals); percentiles[op]={'n':n,'p50_ns':int(statistics.median(vals)),
              'p95_ns':vals[min(n-1,int(.95*n))] if n>=100 else None,
              'p99_ns':vals[min(n-1,int(.99*n))] if n>=100 else None}
        result={'status':'SERIES_COMPLETE' if passed else 'INCONCLUSIVE','series_id':series_id,'measurement_id':series_id,'runtime':adapter.label,'baseline':h.BASELINE,'seed':h.SEED,'scenario':'D2','scale':'S','repetition':repetition,
          'runner_commit':h.runner_commit(),'python':platform.python_version(),'sqlite_runtime':sqlite3.sqlite_version,'sqlite_module':sqlite3.version,'platform':platform.platform(),
          'manifest_sha256':manifest_sha,'trace_sha256':manifest['commands_sha256'],'raw_sha256':raw_sha,'raw_bytes':raw.stat().st_size,
          'private_raw_evidence_id':raw.name,'reproduction_command':['python3','benchmarks/mad-02.1.3/d2_runner.py','run','--series-id',series_id,'--repetition',str(repetition),'--out',str(out)],
          'warmup':warm_result,'D2_window':{'start_utc':d2_start_utc,'end_utc':utc(),'start_monotonic_ns':d2_start_ns,'actual_s':actual_duration,'planned_s':1200},
          'counts':counts,'latency_percentiles':percentiles,'expected_state_sha256':expected_state_sha,'actual_state_sha256':actual_sha,'restored_state_sha256':restored_sha,'metadata_match':metadata_ok,'authority_revoke_vector':authority_ok,
          'runtime_gate':gate,'resource_monitor_observations':resource_samples,'provider_requests':0,'cold_path_status':'INCONCLUSIVE; local SQLite does not confirm Worker/DB cold path','limitations':{'provider_metrics':'not measured','physical_statement_counts':None,'candidate_verdict':'INCONCLUSIVE until full required repeat matrix and provider evidence'},
          'retry_outcomes':retry_completions}
        state.update({'status':result['status'],'result':result,'raw_sha256':raw_sha,'updated_utc':utc(),'updated_monotonic_ns':time.monotonic_ns()}); h.checkpoint(cp,state)
        from continuity import atomic_json
        summary_receipt=atomic_json(summary,result)
        atomic_json(str(summary)+'.receipt.json',summary_receipt)
        try: print(json.dumps(result,indent=2,sort_keys=True),flush=True)
        except BrokenPipeError: pass  # evidence and checkpoint are durable before console output
        return result
    except BaseException:
        state.update({'status':'INCONCLUSIVE','delivered':raw_sequence,'updated_utc':utc(),'updated_monotonic_ns':time.monotonic_ns()}); f.flush(); os.fsync(f.fileno()); h.checkpoint(cp,state); raise
    finally:
        f.close(); adapter.close()


def main():
    p=argparse.ArgumentParser(); sub=p.add_subparsers(dest='command',required=True)
    a=sub.add_parser('preflight'); a.add_argument('--out',default='/tmp/mad213-private')
    b=sub.add_parser('run'); b.add_argument('--series-id',required=True); b.add_argument('--repetition',required=True,type=int,choices=(1,2,3)); b.add_argument('--out',default='/tmp/mad213-private')
    args=p.parse_args()
    if args.command=='preflight': preflight(args.out)
    else: run(args.series_id,args.repetition,args.out)
if __name__=='__main__': main()
