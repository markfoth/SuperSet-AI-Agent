import assert from 'node:assert/strict';
import { test } from 'node:test';
import { investigate } from '../lib/claude.ts';
import { demoAccount, supplierFor } from '../lib/fixtures.ts';
import { getRegistration, syntheticRegistration } from '../lib/registry.ts';
import { casePayload, compareDestination, createReview, factualFinding } from '../lib/rules.ts';
import { act, verify } from '../lib/service.ts';
import { Store } from '../lib/store.ts';
import type { Disclosure, VerifyEvent } from '../lib/types';

const at = '2026-12-04T23:00:00.000Z';
const acme = supplierFor('acme');
const reg = syntheticRegistration(acme, at);
const offline: typeof investigate = (supplier, payload, registration, emit) => investigate(supplier, payload, registration, emit, null);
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
  assert.equal(stream[0].type, 'destination');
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
  for (const [results, state] of [[[{ ...record, entitystatus: 'Unknown' }], 'unknown'], [[{ ...record, entitystatus: 'Dissolved' }], 'adverse'], [[record, record], 'ambiguous'], [[{ ...record, entityid: '1' }], 'ambiguous']] as const) {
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
