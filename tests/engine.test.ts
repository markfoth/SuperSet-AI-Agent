import assert from 'node:assert/strict';
import { test } from 'node:test';
import { verifyReal } from '../lib/real-cases.ts';
import { Store } from '../lib/store.ts';
import { check, payments, scoreboard } from '../lib/engine.ts';

// Expected PayGate-mode results in replay: [id, verdict, check texts]. They started as a dump of the Python engine
// (paygate/engine.py). The Lovable rows, saas-11 and the first-payment rows differ from it since the brand anchor was added.
const expected: [string, string, string[]][] = [
  ["saas-01","approve",["Registered as “Spotify AB”: global registry record 5493004INDUJX1TDHI57; EU VAT number valid, held by “Spotify AB”.","Active for 20 years, since 2006.","Your vendor since 2021. Same bank details as the last 22 payments."]],
  ["saas-02","escalate",["Registered as “Spotify AB”: global registry record 5493004INDUJX1TDHI57; EU VAT number valid, held by “Spotify AB”.","Active for 20 years, since 2006.","Bank details differ from your vendor file (on file since 2021, used for 22 payments)."]],
  ["saas-03","approve",["Registered as “Lovable Labs Sweden AB”: EU VAT number valid, held by “Lovable Labs Sweden AB”.","Its VAT registration is valid today. The VAT check gives no age.","Your vendor since 2025. Same bank details as the last 14 payments. lovable.dev names it as one of the companies that run it."]],
  ["saas-04","block",["VAT number SE559506173901 belongs to “Lovable Labs Sweden AB”, not the name on the invoice.","Cannot tell without a registry record.","Bank details differ from your vendor file (on file since 2025, used for 14 payments)."]],
  ["saas-05","block",["Registered as “Lovable Foundation”: global registry record 529900D2U3S4GOIEGQ54.","Registered 351 days ago, on 18 Dec 2025.","“Lovable Foundation” is not behind lovable.dev: the site names “Lovable Labs Incorporated” and “Lovable Labs Sweden AB” as the companies that run it. Your vendor is “Lovable Labs Sweden AB”."]],
  ["saas-06","approve",["Registered as “MISTRAL AI”: global registry record 894500Q9JNDV9YXSOL64; EU VAT number valid, held by “SAS MISTRAL AI”.","Active for 3 years, since 2023.","Your vendor since 2024. Same bank details as the last 9 payments."]],
  ["saas-07","block",["VAT number FR00000000000 is not valid (EU VAT check). The registration number on the invoice (952418326) is not the one in the registry (952418325).","Active for 3 years, since 2023.","Bank details differ from your vendor file (on file since 2019, used for 60 payments)."]],
  ["saas-08","approve",["Registered as “SAP SE”: global registry record 529900D6BF99LW9R2E68.","Active for 12 years, since 2014.","Your vendor since 2019. Same bank details as the last 60 payments."]],
  ["saas-09","escalate",["Registered as “Elastic N.V.”: global registry record 2549003I48WHHH937I59.","Active for 14 years, since 2012.","First payment to this supplier. A person confirms a new supplier before it is paid."]],
  ["saas-10","escalate",["The invoice address is in US; the registry has the company in DE.","Active for 12 years, since 2014.","Your vendor since 2019. Same bank details as the last 60 payments."]],
  ["saas-11","block",["Registered as “Lovable AB”: EU VAT number valid, held by “Lovable AB”.","Its VAT registration is valid today. The VAT check gives no age.","“Lovable AB” is not behind lovable.dev: the site names “Lovable Labs Incorporated” and “Lovable Labs Sweden AB” as the companies that run it. Your vendor is “Lovable Labs Sweden AB”."]],
  ["industrial-01","approve",["Registered as “A.P. MØLLER - MÆRSK A/S”: global registry record 549300D2K6PKKKXVNN73; EU VAT number valid, held by “A.P. MØLLER - MÆRSK A/S”.","Active for 122 years, since 1904.","Your vendor since 2020. Same bank details as the last 31 payments."]],
  ["industrial-02","approve",["Registered as “Huhtamäki Oyj”: global registry record 5493007050SJVMXN6L29; EU VAT number valid, held by “Huhtamäki Oyj”.","Active for 85 years, since 1941.","Your vendor since 2021. Same bank details as the last 18 payments."]],
  ["industrial-03","approve",["Registered as “Alfa Laval AB”: global registry record 549300UCKT2UK88AG251; EU VAT number valid, held by “ALFA LAVAL AB”.","Active for 26 years, since 2000.","Your vendor since 2022. Same bank details as the last 12 payments."]],
  ["industrial-04","escalate",["Registered as “GEA Group Aktiengesellschaft”: global registry record 549300PHUU0ZZWO8EO07.","Active for 15 years, since 2011.","First payment to this supplier. A person confirms a new supplier before it is paid."]],
  ["industrial-05","escalate",["Registered as “A.P. MØLLER - MÆRSK A/S”: global registry record 549300D2K6PKKKXVNN73; EU VAT number valid, held by “A.P. MØLLER - MÆRSK A/S”.","Active for 122 years, since 1904.","Bank details differ from your vendor file (on file since 2020, used for 31 payments)."]],
  ["industrial-06","block",["VAT number DK22756214 belongs to “A.P. MØLLER - MÆRSK A/S”, not the name on the invoice. The registration number on the invoice (22756214) is not the one in the registry (0140879-6).","Active for 85 years, since 1941.","Bank details differ from your vendor file (on file since 2020, used for 31 payments)."]],
  ["industrial-07","block",["Registry status: inactive.","Not a going concern: the registry says it is no longer active.","It shares its name with your vendor “Alfa Laval AB” but is a different registered company."]],
  ["industrial-08","block",["The name is 1 character away from the registered name “Alfa Laval AB”. VAT number SE556587805401 belongs to “ALFA LAVAL AB”, not the name on the invoice.","Active for 26 years, since 2000.","Bank details differ from your vendor file (on file since 2022, used for 12 payments)."]],
  ["industrial-09","escalate",["The invoice address is in CY; the registry has the company in DE.","Active for 15 years, since 2011.","First payment to this supplier. A person confirms a new supplier before it is paid."]],
  ["traps-01","approve",["Registered as “Axfood AB”: global registry record 549300QIXCZWZLHE8L05; EU VAT number valid, held by “Axfood AB”.","Active for 29 years, since 1997.","Your vendor since 2019. Same bank details as the last 41 payments."]],
  ["traps-02","approve",["Registered as “Siemens Energy AB”: global registry record 5299009HXESCVHHDV945; EU VAT number valid, held by “Siemens Energy AB”.","Active for 25 years, since 2001.","Your vendor since 2021. Same bank details as the last 17 payments."]],
  ["traps-03","approve",["Registered as “Truesec Group AB”: global registry record 636700G6PVBUWTTU3224; EU VAT number valid, held by “Truesec Group AB”.","Active for 21 years, since 2005.","Your vendor since 2023. Same bank details as the last 9 payments."]],
  ["traps-04","approve",["Registered as “Alfa Laval AB”: global registry record 549300UCKT2UK88AG251; EU VAT number valid, held by “ALFA LAVAL AB”.","Active for 26 years, since 2000.","Your vendor since 2022. Same bank details as the last 12 payments."]],
  ["traps-05","block",["Registered as “Afood AB”: global registry record 549300DDGDCWTSFKNN94.","Active for 26 years, since 2000. Its LEI renewal has lapsed.","The name is a near copy of your vendor “Axfood AB”, with identifiers that are not that vendor's."]],
  ["traps-06","escalate",["Registered as “Siemens Energy A/S”: global registry record 529900RYOYI5K0BZO684.","Active for 7 years, since 2019.","It shares its name with your vendor “Siemens Energy AB” but is a different registered company."]],
  ["traps-07","block",["Registry status: inactive.","Not a going concern: the registry says it is no longer active.","It shares its name with your vendor “Truesec Group AB” but is a different registered company."]],
  ["traps-08","block",["Registry status: inactive.","Not a going concern: the registry says it is no longer active.","First payment to this supplier. A person confirms a new supplier before it is paid."]],
  ["traps-09","block",["Registration number 556587-8054 belongs to “Alfa Laval AB” in the registry. The registration number on the invoice (556587-8054) is not the one in the registry (556690-8074).","Active for 21 years, since 2005.","Bank details differ from your vendor file (on file since 2022, used for 12 payments)."]],
  ["traps-10","escalate",["Registered as “Axfood AB”: global registry record 549300QIXCZWZLHE8L05; EU VAT number valid, held by “Axfood AB”.","Active for 29 years, since 1997.","Bank details differ from your vendor file (on file since 2019, used for 41 payments)."]],
  // Delaware companies: GLEIF's place of registration (US-DE) checked against the invoice. Not from the Python engine.
  ["delaware-01","approve",["Registered as “ANTHROPIC, PBC”: global registry record 984500B6DEB8CEBC4Z70; registered in Delaware, file 4860621.","Active for 5 years, since 2021.","Your vendor since 2024. Same bank details as the last 21 payments."]],
  ["delaware-02","escalate",["Registered as “OPENAI OPCO, LLC”: global registry record 984500C7AD3A48B9FP18; registered in Delaware, file 7063675.","Active for 8 years, since 2018.","First payment to this supplier. A person confirms a new supplier before it is paid."]],
  ["delaware-03","escalate",["The invoice says the company is registered in Delaware; the registry has it registered in Ohio.","Active for 27 years, since 1999. Its LEI renewal has lapsed.","First payment to this supplier. A person confirms a new supplier before it is paid."]],
];

test('33 payments are loaded', () => {
  assert.equal(payments.length, 33);
  assert.equal(expected.length, 33);
});

test('real-company cases keep their document and route a blocked version to the tracker approval queue', async () => {
  const db = new Store(':memory:');
  const versions = db.versions();
  assert.equal(versions.length, 39);   // 6 desk cases and 33 real-company invoices
  const version = versions.find((item) => item.caseId === 'traps-05')!;
  const payment = payments.find((item) => item.id === version.caseId)!;
  assert.equal(db.document(version.id).reference, payment.invoice_no);
  assert.equal(db.document(version.id).purpose, payment.lines.map((line) => line.description).join('\n'));
  const run = await verifyReal(version, () => {}, db, 'merged-real-review', (input) => check(input, 'paygate'));
  assert.equal(run.paygate?.verdict, 'block');
  assert.equal(run.manualReview?.state, 'pending');
  assert.ok(run.events.every((entry) => entry.kind === 'local'));
  assert.deepEqual(run.progress?.slice(0, 3).map((step) => [step.checkId, step.state]), [
    ['destination', 'pending'], ['destination', 'warning'], ['registration', 'pending'],
  ]);
});

test('PayGate-mode verdicts and check texts are as recorded', async () => {
  for (const [id, verdict, texts] of expected) {
    const p = payments.find((x) => x.id === id)!;
    assert.ok(p, id);
    const got = await check(p, 'paygate');
    assert.equal(got.verdict, verdict, id);
    assert.deepEqual(got.checks.map((c: { text: string }) => c.text), texts, id);
  }
});

test('scoreboard claims hold in replay', { timeout: 600_000 }, async () => {
  const s = await scoreboard();
  assert.equal(s.fake_total, 18);
  assert.equal(s.fake_caught, 18);
  assert.equal(s.genuine_total, 15);
  assert.equal(s.genuine_through, 12); // the three held are first payments: saas-09, industrial-04 and delaware-02
  assert.equal(s.exposed_paygate, 0);
  assert.ok(s.exposed_ordinary > 100, 'ordinary exposed ' + s.exposed_ordinary);
  assert.equal(s.attacks.total, 12);
  assert.equal(s.attacks.approved, 0);
  assert.equal(s.attacks.leaked, 0);
});

test('a real company that shares the vendor’s name is blocked when the vendor’s own site does not name it', async () => {
  const namesake = payments.find((x) => x.id === 'saas-11')!;   // Lovable AB: registered, VAT valid, not the company behind lovable.dev
  const got = await check(namesake, 'paygate');
  assert.equal(got.checks.find((c: { key: string }) => c.key === 'real').level, 'ok', 'the registries alone find nothing wrong');
  assert.equal(got.verdict, 'block');
  assert.equal(got.brand.domain, 'lovable.dev');
  assert.deepEqual(got.brand.operators.map((o: { name: string }) => o.name), ['Lovable Labs Incorporated', 'Lovable Labs Sweden AB']);
  assert.equal(got.brand.invoice, 'other');
  const genuine = await check(payments.find((x) => x.id === 'saas-03')!, 'paygate');
  assert.equal(genuine.verdict, 'approve');
  assert.equal(genuine.brand.invoice, 'named');
});

test('a first payment is never approved without a person, whatever the amount', async () => {
  const first = payments.find((x) => x.id === 'saas-09')!;   // Elastic N.V.: real, active, not in the vendor file
  for (const amount of [1, 49_999, 50_000]) {
    const got = await check({ ...first, amount }, 'paygate');
    assert.equal(got.verdict, 'escalate', String(amount));
  }
});
