import assert from 'node:assert/strict';
import { test } from 'node:test';
import { investigate } from '../lib/claude.ts';
import { demoAccount, supplierFor } from '../lib/fixtures.ts';
import { getRegistration, getTradeName, syntheticRegistration } from '../lib/registry.ts';
import { ReviewSessions } from '../lib/review-sessions.ts';
import { casePayload, compareDestination, createReview, factualFinding } from '../lib/rules.ts';
import { act, verify } from '../lib/service.ts';
import { Store } from '../lib/store.ts';
import { approvers } from '../lib/payments.ts';
import { discoverWebsite } from '../lib/website.ts';
import type { Disclosure, VerifyEvent } from '../lib/types';

const at = '2026-12-04T23:00:00.000Z';
const acme = supplierFor('acme');
const reg = syntheticRegistration(acme, at);
const offline: typeof investigate = (supplier, payload, registration, emit, _config, _fetcher, options) => investigate(supplier, payload, registration, emit, null, undefined, options);
const ignored = () => {};
const config = { key: 'test-credential-stays-out-of-inspector', model: 'test-model' };

function fakeClaude(requests: { url: string; body: string }[], citation = 'ID-ALIAS'): typeof fetch {
  return async (url, init) => {
    const body = String(init?.body);
    requests.push({ url: String(url), body });
    const messages = JSON.parse(body).messages;
    if (messages.length === 1) return Response.json({ stop_reason: 'tool_use', content: [
      { type: 'text', text: 'Untrusted model text should not be copied into the next request.' },
      { type: 'tool_use', id: 'toolu_reg123', name: 'get_registration', input: { arbitrary: acme.contact?.phone } },
      { type: 'tool_use', id: 'toolu_alias123', name: 'get_name_evidence', input: {} },
      { type: 'tool_use', id: 'toolu_fin123', name: 'get_financial_signal', input: {} },
    ] });
    return Response.json({ stop_reason: 'end_turn', content: [
      { type: 'text', text: JSON.stringify({ finding_code: 'approved_alias', evidence_ids: [citation], next_check: 'none' }) },
    ] });
  };
}

test('amount-only and destination edits compare actual dispatched case fields, with private inputs excluded', async () => {
  const db = new Store(':memory:');
  const first = db.versions().find((version) => version.caseId === 'acme')!;
  assert.equal(Object.getPrototypeOf(first), Object.prototype);
  const dispatched: { url: string; body: string }[] = [];
  const providers = { claude: ((supplier, payload, registration, emit) => investigate(supplier, payload, registration, emit, config, fakeClaude(dispatched))) as typeof investigate };
  const firstRun = await verify(first.id, ignored, db, providers);
  const second = db.edit(first.id, 987_654_321, 'submitted');
  const stream: VerifyEvent[] = [];
  const secondRun = await verify(second.id, (event) => stream.push(event), db, providers);
  const third = db.edit(second.id, second.amountCents, 'on_file');
  const thirdRun = await verify(third.id, ignored, db, providers);
  assert.equal(firstRun.decision, 'hold');
  assert.equal(secondRun.decision, 'hold');
  assert.equal(thirdRun.decision, 'ready');
  assert.deepEqual(stream.find((event) => event.type === 'destination'), { type: 'destination', value: 'changed' });
  assert.deepEqual(secondRun.events.find((event) => event.casePayload)?.comparison?.changed, []);
  assert.deepEqual(thirdRun.events.find((event) => event.casePayload)?.comparison?.changed, ['destination_check']);
  assert.equal(dispatched.length, 6);
  assert.deepEqual(dispatched[0], dispatched[2]);
  assert.deepEqual(JSON.parse(JSON.parse(dispatched[0].body).messages[0].content), {
    expected_legal_name: 'Acme Supply Partners LLC', jurisdiction: 'US-CO', name_check: 'needs_alias_evidence', destination_check: 'changed',
  });
  const outbound = [firstRun, secondRun, thirdRun].flatMap((run) => run.events.filter((event) => event.kind === 'outbound'));
  outbound.forEach((event, index) => assert.deepEqual(event.request?.body, JSON.parse(dispatched[index].body)));
  const observed = JSON.stringify({ dispatched, outbound });
  for (const privateValue of [acme.trusted!.number, acme.submitted.number, acme.trusted!.routing, acme.submitted.routing,
    acme.contact!.phone, acme.contact!.name, acme.reference, '987654321', '9876543.21', 'USD', config.key, 'Untrusted model text']) {
    assert.ok(!observed.includes(privateValue), `Private value found in outbound content: ${privateValue}`);
  }
});

test('complete identifiers detect an account change even when both displayed endings match', () => {
  const edited = demoAccount(acme, { destination: 'same_ending' });
  assert.equal(edited.number.slice(-4), acme.trusted!.number.slice(-4));
  assert.equal(compareDestination(acme.trusted, edited), 'changed');
  assert.equal(compareDestination(acme.trusted, { ...acme.trusted!, routing: '000445566' }), 'changed');
  assert.equal(createReview(acme, edited, reg, 'approved_alias', 'Offline', at).decision, 'hold');
});

test('an affiliate and a new payee require review; an independent callback survives other exceptions', async () => {
  const db = new Store(':memory:');
  for (const [caseId, reason] of [['affiliate', /affiliate with a different entity ID/], ['new', /no verified account/], ['advance', /adverse financial signal/]] as const) {
    const version = db.versions().find((entry) => entry.caseId === caseId)!;
    const review = await verify(version.id, ignored, db, { claude: offline });
    assert.equal(review.decision, 'review');
    assert.match(review.explanation[0].text, reason);
  }
  const affiliate = supplierFor('affiliate');
  const review = createReview(affiliate, acme.submitted, syntheticRegistration(affiliate, at), factualFinding(affiliate), 'Offline', at);
  assert.equal(review.action, 'exception');
  assert.ok(review.explanation.some((item) => /callback contact/.test(item.text)));
  const noContact = { ...acme, contact: undefined };
  assert.equal(createReview(noContact, noContact.submitted, reg, 'approved_alias', 'Offline', at).action, 'owner');
});

test('Claude citations are independently validated and failures emit only sanitised events', async () => {
  const payload = casePayload(acme, 'matches');
  const unsupported = await investigate(acme, payload, reg, ignored, config, fakeClaude([], 'UNSEEN'));
  assert.equal(unsupported.finding, 'unresolved');
  assert.equal(createReview(acme, acme.trusted!, reg, unsupported.finding, unsupported.investigation, at).decision, 'review');
  const events: Disclosure[] = [];
  const result = await investigate(acme, payload, reg, (entry) => events.push(entry), config, async () => {
    throw new Error(`${acme.reference} ${acme.contact!.phone} ${config.key}`);
  });
  assert.equal(result.finding, 'approved_alias');
  assert.equal(result.investigation, 'Rules only · Claude unavailable');
  const observed = JSON.stringify(events);
  for (const privateValue of [acme.reference, acme.contact!.phone, config.key]) assert.ok(!observed.includes(privateValue));
  assert.equal(events.filter((entry) => entry.kind === 'outbound').length, 1);
});

test('registry requires an exact identifier and known status, and applies 24-hour snapshot freshness', async () => {
  const supplier = supplierFor('colorado');
  const record = { entityid: supplier.entityId, entityname: supplier.legalName, entitystatus: 'Good Standing' };
  const events: Disclosure[] = [];
  const options = { now: () => new Date(at), saved: { ...record, retrievedAt: at } };
  const live = await getRegistration(supplier, (entry) => events.push(entry), { ...options, fetcher: async (input) => {
    const url = new URL(String(input));
    assert.deepEqual(Object.fromEntries(url.searchParams), { entityid: '18961000001', $select: 'entityid,entityname,entitystatus' });
    return Response.json([record]);
  } });
  assert.equal(live.state, 'pass');
  assert.equal(live.evidence.mode, 'Live');
  assert.equal(events[0].kind, 'outbound');
  const duplicate = await getRegistration(supplier, ignored, { ...options, fetcher: async () => Response.json([record, { ...record, ignored_field: 'different' }]) });
  assert.equal(duplicate.state, 'pass');
  for (const [results, state] of [[[{ ...record, entitystatus: 'Unknown' }], 'unknown'], [[{ ...record, entitystatus: 'Dissolved' }], 'adverse'], [[record, { ...record, entitystatus: 'Delinquent' }], 'ambiguous'], [[{ ...record, entityname: 'Different company name' }], 'ambiguous'], [[{ ...record, entityid: '1' }], 'ambiguous']] as const) {
    const check = await getRegistration(supplier, ignored, { ...options, fetcher: async () => Response.json(results) });
    assert.equal(check.state, state);
    assert.equal(createReview(supplier, supplier.submitted, check, 'exact_name', 'Offline', at).decision, 'review');
  }
  const failed: typeof fetch = async () => { throw new Error('No registry'); };
  const saved = await getRegistration(supplier, (entry) => events.push(entry), { ...options, fetcher: failed });
  assert.equal(saved.evidence.mode, 'Saved snapshot');
  assert.equal(saved.evidence.retrievedAt, at);
  assert.equal(events.at(-1)?.kind, 'local');
  const stale = await getRegistration(supplier, ignored, { ...options, fetcher: failed, now: () => new Date(Date.parse(at) + 86_400_001) });
  assert.equal(stale.state, 'unavailable');
});

test('missing and expired required financial evidence blocks approval', () => {
  const supplier = supplierFor('advance');
  const registry = syntheticRegistration(supplier, at);
  for (const financial of [undefined, { ...supplier.financial!, code: 'clear' as const, expiresAt: '2026-11-01' }]) {
    const review = createReview({ ...supplier, financial }, supplier.submitted, registry, 'exact_name', 'Offline', at);
    assert.equal(review.decision, 'review');
    assert.ok(review.explanation.some((item) => item.text.includes('requires current financial evidence')));
  }
});

test('a successful public lookup is saved and used as the next outage snapshot', async () => {
  const db = new Store(':memory:');
  const version = db.versions().find((entry) => entry.caseId === 'colorado')!;
  const record = { entityid: '18961000001', entityname: 'PARK RESERVOIR COMPANY', entitystatus: 'Good Standing' };
  await verify(version.id, ignored, db, { claude: offline, registry: (supplier, emit, options) => getRegistration(supplier, emit,
    { ...options, now: () => new Date(at), fetcher: async () => Response.json([record]) }) });
  const checked = await verify(version.id, ignored, db, { claude: offline, registry: (supplier, emit, options) => getRegistration(supplier, emit,
    { ...options, now: () => new Date(Date.parse(at) + 1000), fetcher: async () => { throw new Error('No registry'); } }) });
  assert.equal(checked.rows[1].evidence[0].mode, 'Saved snapshot');
  assert.equal(checked.rows[1].evidence[0].retrievedAt, at);
});

test('callback creation is idempotent and attached to the original version after an edit', async () => {
  const db = new Store(':memory:');
  const first = db.versions().find((item) => item.caseId === 'acme')!;
  const before = await verify(first.id, ignored, db, { claude: offline });
  const task = act(before.id, db);
  assert.equal(act(before.id, db).id, task.id);
  const edited = db.edit(first.id, first.amountCents, 'on_file');
  assert.ok(!db.runs().some((run) => run.versionId === edited.id));
  const after = await verify(edited.id, ignored, db, { claude: offline });
  assert.equal(after.decision, 'ready');
  assert.equal(act(after.id, db).kind, 'queue');
  assert.equal(db.runs().find((run) => run.versionId === first.id)?.actionRecord?.id, task.id);
  db.reset();
  assert.equal(db.runs().length, 0);
  assert.throws(() => act(before.id, db), /Verify this payment version/);
});

const hummer = supplierFor('hummer');
const legalRecord = { entityid: hummer.entityId, entityname: hummer.legalName, entitystatus: 'Good Standing' };
const filing = {
  entityid: hummer.entityId, mastertradenameid: '20228280857', tradenamedescription: 'Denver Tent Company',
  registrantorganization: 'Hummer Health Group, LLC', effectivedate: '2022-12-28T00:00:00.000',
};

test('opening case resolves the exact official filing and compares only confirmed Claude requests', async () => {
  const db = new Store(':memory:');
  const initial = db.versions().find((item) => item.caseId === 'hummer')!;
  assert.equal(initial.amountCents, 230_000_000);
  const sequence: string[] = [];
  const providers = {
    registry: ((supplier, emit, options) => getRegistration(supplier, emit,
      { ...options, fetcher: async () => { sequence.push('business'); return Response.json([legalRecord]); } })) as typeof getRegistration,
    tradeRegistry: ((supplier, emit, options) => getTradeName(supplier, emit,
      { ...options, fetcher: async (input) => {
        sequence.push('trade_name');
        const url = new URL(String(input));
        assert.equal(url.searchParams.get('entityid'), hummer.entityId);
        assert.deepEqual([...url.searchParams.keys()], ['entityid', '$select']);
        assert.ok(!url.toString().includes('Denver'));
        return Response.json([filing]);
      } })) as typeof getTradeName,
    claude: ((supplier, payload, registration, emit, _config, _fetcher, options) => investigate(supplier, payload, registration, emit, { ...config, model: 'claude-haiku-5-5' }, async (_url, init) => {
      const body = JSON.parse(String(init?.body));
      if (body.messages.length === 1) {
        sequence.push('claude_first');
        assert.deepEqual(JSON.parse(body.messages[0].content), payload);
        assert.equal(body.tool_choice.name, 'get_name_evidence');
        return Response.json({ content: [{ type: 'tool_use', id: 'toolu_name1', name: 'get_name_evidence', input: {} }] });
      }
      sequence.push('claude_follow_up');
      assert.equal(body.output_config.format.type, 'json_schema');
      assert.deepEqual(body.output_config.format.schema.properties.evidence_ids.items.enum, ['ID-ONBOARD', 'TRADE-20228280857']);
      const fact = JSON.parse(body.messages.at(-1).content[0].content);
      assert.equal(fact.onboarding_evidence_id, 'ID-ONBOARD');
      assert.equal(fact.evidence_id, 'TRADE-20228280857');
      assert.equal(fact.filing_id, filing.mastertradenameid);
      return Response.json({ content: [{ type: 'text', text: JSON.stringify({ finding_code: 'approved_alias', evidence_ids: [fact.evidence_id, fact.onboarding_evidence_id], next_check: 'none' }) }] });
    }, options)) as typeof investigate,
  };
  const baseline = await verify(initial.id, ignored, db, providers);
  assert.deepEqual(sequence, ['business', 'claude_first', 'trade_name', 'claude_follow_up']);
  assert.equal(baseline.decision, 'hold');
  assert.equal(baseline.explanation[0].text, 'The destination differs from treasury’s verified account.');
  assert.equal(baseline.explanation[1].text, 'The Colorado filing links the invoice name to the supplier on file.');
  assert.equal(baseline.events.find((event) => event.casePayload)?.comparisonState, 'unavailable');
  assert.ok(baseline.progress?.every((event, index) => event.sequence === index + 1 && event.runId === baseline.id && event.versionId === initial.id));
  assert.ok(baseline.progress?.some((event) => event.checkId === 'trade_name' && event.state === 'complete' && event.evidence?.[0].id === 'TRADE-20228280857'));
  assert.ok(!baseline.progress?.some((event) => event.checkId === 'financial'));
  const changedAmount = db.edit(initial.id, 460_000_000, 'submitted');
  const same = await verify(changedAmount.id, ignored, db, providers);
  assert.deepEqual(same.events.find((event) => event.casePayload)?.comparison?.changed, []);
  assert.equal(same.events.find((event) => event.casePayload)?.comparison?.previousVersionId, initial.id);
  const changedDestination = db.edit(changedAmount.id, changedAmount.amountCents, 'on_file');
  const ready = await verify(changedDestination.id, ignored, db, providers);
  assert.equal(ready.decision, 'ready');
  assert.deepEqual(ready.events.find((event) => event.casePayload)?.comparison?.changed, ['destination_check']);
  const unavailable = await verify(changedDestination.id, ignored, db, { ...providers, claude: offline });
  assert.equal(unavailable.decision, 'ready');
  assert.equal(unavailable.events.some((event) => event.source === 'Claude'), false);
  const next = await verify(changedDestination.id, ignored, db, providers);
  assert.equal(next.events.find((event) => event.casePayload)?.comparisonState, 'unavailable');
  const serialized = JSON.stringify({ outbound: baseline.events, progress: baseline.progress });
  for (const value of [hummer.trusted!.number, hummer.submitted.number, hummer.contact!.phone, hummer.contact!.name,
    hummer.reference, String(initial.amountCents), config.key]) assert.ok(!serialized.includes(value));
});

test('trade filing, exact entity link and current onboarding are all required', async () => {
  const now = () => new Date(at);
  const verifyRecord = (records: typeof filing[]) => getTradeName(hummer, ignored, { now, fetcher: async () => Response.json(records) });
  const trade = await verifyRecord([filing, filing]);
  assert.equal(trade.state, 'pass');
  assert.equal(trade.evidence.sourceDate, '2022-12-28');
  assert.equal(factualFinding(hummer, trade), 'approved_alias');
  assert.equal(createReview(hummer, hummer.submitted, syntheticRegistration(hummer, at), 'approved_alias', 'Offline', at).decision, 'review');
  assert.equal(factualFinding({ ...hummer, nameEvidence: undefined }, trade), 'unresolved');
  assert.equal(factualFinding({ ...hummer, nameEvidence: { ...hummer.nameEvidence!, expiresAt: '2026-12-03' } }, trade, +now()), 'unresolved');
  for (const [records, state] of [[[{ ...filing, entityid: '18961000001' }], 'ambiguous'],
    [[{ ...filing, tradenamedescription: 'Unrelated name' }], 'unmatched'],
    [[filing, { ...filing, effectivedate: '2023-12-28' }], 'ambiguous']] as const) {
    const failed = await verifyRecord([...records]);
    assert.equal(failed.state, state);
    assert.equal(factualFinding(hummer, failed), 'unresolved');
  }
  const fetcher: typeof fetch = async () => { throw new Error('No registry'); };
  const saved = { entityid: hummer.entityId, records: [filing], retrievedAt: at };
  const atEdge = await getTradeName(hummer, ignored, { now: () => new Date(+now() + 86_400_000), fetcher, saved });
  assert.equal(atEdge.evidence.mode, 'Saved snapshot');
  assert.equal(atEdge.evidence.retrievedAt, at);
  const pastEdge = await getTradeName(hummer, ignored, { now: () => new Date(+now() + 86_400_001), fetcher, saved });
  assert.equal(pastEdge.state, 'unavailable');
  assert.equal(factualFinding(hummer, pastEdge), 'unresolved');
});

test('a reconnect replays progress, deduplicates live verification and never crosses versions', async () => {
  const db = new Store(':memory:');
  const initial = db.versions().find((item) => item.caseId === 'acme')!;
  const next = db.edit(initial.id, initial.amountCents, 'on_file');
  const gate = Promise.withResolvers<void>();
  const waiting = Promise.withResolvers<void>();
  let runs = 0;
  const sessionStore = new ReviewSessions(db, (versionId, emit, runId) => {
    runs++;
    return verify(versionId, emit, db, { claude: offline, registry: async (...args) => {
      waiting.resolve();
      await gate.promise;
      return getRegistration(...args);
    } }, runId);
  });
  const session = sessionStore.open(initial.id, 'original');
  const first: VerifyEvent[] = [];
  const unsubscribe = session.subscribe((event) => first.push(event));
  await waiting.promise;
  unsubscribe();
  assert.ok(first.some((event) => event.type === 'progress' && event.value.checkId === 'destination'));
  assert.equal(sessionStore.open(initial.id, 'duplicate'), session);
  assert.throws(() => sessionStore.open(next.id, 'original'), /different payment version/);
  const reconnected: VerifyEvent[] = [];
  const finished = Promise.withResolvers<void>();
  sessionStore.open(initial.id, 'original').subscribe((event) => {
    reconnected.push(event);
    if (event.type === 'result') finished.resolve();
  });
  gate.resolve();
  await finished.promise;
  assert.equal(runs, 1);
  assert.deepEqual(reconnected.slice(0, first.length), first);
  assert.equal(reconnected.at(-1)?.type, 'result');
  const afterRestart = new ReviewSessions(db, async () => { throw new Error('Persisted runs must not execute again'); });
  const after: VerifyEvent[] = [];
  afterRestart.open(initial.id, 'original').subscribe((event) => after.push(event));
  assert.equal(after.at(-1)?.type, 'result');
});

test('custom payment documents survive version edits and stay outside public calls', async () => {
  const db = new Store(':memory:');
  const input = { supplierName: 'Private Example', invoiceName: '', amountCents: 184_072, scenario: 'match' as const,
    kind: 'Receipt' as const, purpose: 'Private equipment serial WDX-114', reference: 'PRIVATE-PO' };
  const payment = db.createPayment(input);
  const edited = db.edit(payment.id, 212_300, 'on_file');
  assert.deepEqual(db.document(edited.id), { kind: input.kind, purpose: input.purpose, reference: input.reference });
  const run = await verify(edited.id, ignored, db, { claude: async () => { throw Error('Custom payment reached Claude'); } });
  assert.equal(run.decision, 'ready');
  assert.ok(run.events.every((event) => event.kind === 'local'));
  assert.ok(!JSON.stringify(run).includes(input.purpose));
});

test('exceptions rotate among five approvers, restrict decisions to the assignee and record independent verification', async () => {
  const db = new Store(':memory:');
  const cases = Array.from({ length: 5 }, (_, index) => db.createPayment({ supplierName: `Demo ${index}`,
    invoiceName: '', amountCents: 10000, scenario: 'changed', kind: 'Purchase order', purpose: 'Test', reference: 'PO-1' }));
  const runs = await Promise.all(cases.map((version) => verify(version.id, ignored, db)));
  const assigned = new Set(runs.map((run) => run.manualReview?.approverId));
  assert.deepEqual(assigned, new Set(approvers.map((person) => person.id)));
  const [run] = runs;
  const id = run.manualReview!.approverId;
  assert.throws(() => db.decide(run.versionId, approvers.find((person) => person.id !== id)!.id, 'declined', 'Test', false), /assigned/);
  assert.throws(() => db.decide(run.versionId, id, 'approved', 'Reviewed', false), /independent verification/);
  const outcome = db.decide(run.versionId, id, 'approved', 'Reviewed', true);
  assert.match(outcome.reason!, /destination verification attested/);
  assert.equal(db.run(run.id)?.manualReview?.state, 'approved');
  assert.equal(db.run(run.id)?.decision, 'hold');
  await assert.rejects(verify(run.versionId, ignored, db), /new payment version/);
});

test('website research requires a result-backed citation and sends only reviewed names', async () => {
  let calls = 0;
  const requested = 'https://www.denvertent.com/';
  const fetcher: typeof fetch = async (_url, init) => {
    calls++;
    const body = JSON.parse(String(init?.body));
    assert.match(body.messages[0].content, /^Denver Tent Company, Colorado/);
    assert.doesNotMatch(String(init?.body), /230000000|910027418842|Riley Morgan/);
    return Response.json({ content: [
      { type: 'web_search_tool_result', content: [{ url: requested }] },
      { type: 'text', citations: [{ type: 'web_search_result_location', url: 'https://unrelated.org/' }, { type: 'web_search_result_location', url: requested }] },
    ] });
  };
  assert.equal((await discoverWebsite('hummer', fetcher, config)).evidence.url, requested);
  assert.equal((await discoverWebsite('custom-payee', fetcher, config)).evidence.url, undefined);
  assert.equal(calls, 1);
});

test('paced streams keep checks sequential while different payments can run together', async () => {
  const db = new Store(':memory:');
  const versions = db.versions().filter((version) => ['acme', 'affiliate'].includes(version.caseId));
  const sessions = new ReviewSessions(db, (id, emit, runId) => verify(id, emit, db, { claude: offline }, runId), () => 24);
  await Promise.all(versions.map(async (version) => {
    const samples: [string, string, number][] = [];
    const finished = Promise.withResolvers<void>();
    sessions.open(version.id).subscribe((event) => {
      if (event.type === 'progress') samples.push([event.value.checkId, event.value.state, performance.now()]);
      if (event.type === 'result') finished.resolve();
      if (event.type === 'error') finished.reject(new Error(event.value));
    });
    await finished.promise;
    assert.equal(samples.length, 6);
    for (let index = 0; index < samples.length; index += 2) {
      const [check, state, started] = samples[index];
      const [completed, result, ended] = samples[index + 1];
      assert.equal(completed, check);
      assert.equal(state, 'pending');
      assert.notEqual(result, 'pending');
      assert.ok(ended - started >= 19);
    }
  }));
});
