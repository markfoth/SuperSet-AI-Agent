# Test cases built from real company data

Each file `data/cases/<slice>.json` holds invoices addressed to one invented buyer, **Castellan Foods Inc**.
Every supplier is a **real company**, and every identity fact about it (legal name, registration number, LEI,
VAT number, address, status) is copied from an official API response fetched while building the file.

These are test invoices, not documents issued by those companies. Two things are always invented and must look it:

- **Bank details:** `CC00 DEMO 0000 #### #### ##` (two-letter country code, `00` check digits, the word `DEMO`). Never a real account.
- **Invoice content:** numbers, dates, line items, amounts. Plausible for the company, but made up.

No real people's names, emails, phone numbers, logos or signatures.

## Keyless official APIs (both tested 4 Dec 2026)

GLEIF, the global legal-entity registry (only companies that hold an LEI):

- By LEI: `https://api.gleif.org/api/v1/lei-records/<LEI>`
- By exact name and country: `https://api.gleif.org/api/v1/lei-records?filter[entity.legalName]=<name>&filter[entity.legalAddress.country]=<CC>`
- Free text: `https://api.gleif.org/api/v1/lei-records?filter[fulltext]=<words>&page[size]=10`
- Similar names: `https://api.gleif.org/api/v1/fuzzycompletions?field=entity.legalName&q=<name>`
- By national number: `...?filter[entity.registeredAs]=<number>` (numbers repeat across registries: check name and country too)
- Inactive entities: `...?filter[entity.status]=INACTIVE&filter[entity.legalAddress.country]=<CC>`
- Useful fields: `attributes.lei`, `entity.legalName.name`, `entity.registeredAs`, `entity.status`, `entity.creationDate`,
  `entity.legalAddress`, `entity.headquartersAddress`, `entity.expiration`, `entity.successorEntity`, `registration.status`.

VIES, the EU VAT check (EU member states only; Sweden and most others return the name and address):

- `https://ec.europa.eu/taxation_customs/vies/rest-api/ms/<CC>/vat/<number without country prefix>`

## File format

```json
{
  "slice": "saas",
  "built": "2026-12-04",
  "vendors": [
    {
      "legal_name": "Spotify AB",
      "country": "SE",
      "registration": "556703-7485",
      "lei": "5493004INDUJX1TDHI57",
      "vat": "SE556703748501",
      "address": {"street": "Regeringsgatan 19", "city": "Stockholm", "postal_code": "111 53", "country": "SE"},
      "bank": "SE00 DEMO 0000 5567 0374 85",
      "bank_since": "2021-03-01",
      "payments_made": 22,
      "sources": ["https://api.gleif.org/api/v1/lei-records/5493004INDUJX1TDHI57",
                  "https://ec.europa.eu/taxation_customs/vies/rest-api/ms/SE/vat/556703748501"]
    }
  ],
  "cases": [
    {
      "case_id": "saas-01",
      "truth": "genuine",
      "fake_kind": null,
      "what_was_faked": null,
      "pair": "saas-02",
      "summary": "Monthly subscription invoice from a vendor the buyer has paid for years.",
      "sources": ["https://api.gleif.org/api/v1/lei-records/5493004INDUJX1TDHI57"],
      "invoice": {
        "supplier": {
          "name": "Spotify AB",
          "address": {"street": "Regeringsgatan 19", "city": "Stockholm", "postal_code": "111 53", "country": "SE"},
          "registration": "556703-7485",
          "lei": "5493004INDUJX1TDHI57",
          "vat": "SE556703748501"
        },
        "bank": "SE00 DEMO 0000 5567 0374 85",
        "buyer": "Castellan Foods Inc",
        "invoice_no": "INV-2026-11873",
        "date": "2026-12-01",
        "currency": "EUR",
        "lines": [{"description": "Enterprise music licence, December 2026", "amount": 18400.00}],
        "total": 18400.00,
        "note": ""
      }
    }
  ]
}
```

Field rules:

- `vendors` is the buyer's vendor file: real companies it already pays, with the bank details it has on file.
  Not every genuine supplier has to be in it. A genuine invoice from a real company the buyer has never paid is a valid case.
- A vendor may carry `domain`: the site the buyer actually uses the vendor's product on (`lovable.dev`). It is the buyer's
  own record, never taken from an invoice. The engine reads that site's `/terms` and `/privacy` pages to learn which
  companies run it, and holds any invoice that trades on the vendor's name but comes from a company the site does not name.
  Only set it when those pages name the vendor: check before adding one.
- `supplier.registration` is the national registration number as the registry writes it. `lei` and `vat` are `null` when the company has none or you could not confirm it. Never invent an identifier for a genuine case.
- `truth` is `"genuine"` or `"fake"`. A genuine invoice carries only facts that match the official records, and, for a vendor on file, the bank details on file.
- A fake states its `fake_kind` and, in `what_was_faked`, exactly which fields were changed, from what to what, in one or two plain sentences.
- `pair` links a fake to the genuine case it imitates (or `null`).
- `sources` lists the API URLs that prove the identity facts used in the case, including the ones that prove a fake is fake (for example the record of the real company whose number was borrowed).
- `total` equals the sum of `lines`.

Kinds of fake (use these names for `fake_kind`, or add your own if a real fraud pattern is missing):

| `fake_kind` | What the fraudster does |
|---|---|
| `bank_swap` | Real vendor's identity, unchanged, but different bank details, usually with a note that they changed |
| `lookalike_name` | Name altered by one or two characters, or look-alike letters; other identifiers kept or changed |
| `wrong_identifier` | Real name with a registration, VAT or LEI that does not exist or belongs to another real company |
| `inactive_entity` | Identity of a real entity whose registry status is inactive, dissolved, merged or retired |
| `real_lookalike` | Identity of a different real registered company whose name is nearly the same as the vendor's |
| `address_swap` | Real identity, but the supplier address is in a different country from the registered one |
| `real_namesake` | Identity of a real, active, validly registered company that shares the vendor's brand name but is not the company behind the vendor's site |
