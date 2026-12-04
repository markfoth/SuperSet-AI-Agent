import type { Supplier } from './fixtures';
import type { Registration, TradeNameLookup } from './registry';
import { factualFinding, validateFinding, type Finding } from './rules.ts';
import type { CasePayload, CheckProgress, Disclosure } from './types';

const endpoint = 'https://api.anthropic.com/v1/messages';
const system = `Investigate the supplier in the case JSON. Use get_name_evidence first for name differences. Use get_registration when you still need registration information. Use get_financial_signal only when relevant. Your tools are read-only and already bound to this supplier. Common ownership is not an approved trading name. Only an approved trading name linked to the expected entity ID resolves a name difference. When a public filing is required, an approved alias must cite both the filing evidence ID and the onboarding evidence ID returned by the name tool. Return only JSON with finding_code (exact_name, approved_alias, related_entity, or unresolved), evidence_ids, and next_check (registration, name_evidence, financial_signal, or none). The evidence_ids array contains only the values of evidence_id and onboarding_evidence_id fields from tool results. Do not include numeric filing or entity numbers.`;
const tools = [
  { name: 'get_registration', description: 'Get the approved registration fields for the selected supplier.' },
  { name: 'get_name_evidence', description: 'Get the approved trading-name or related-entity record for the presented name.' },
  { name: 'get_financial_signal', description: 'Get a coded financial signal, if any, for the selected supplier.' },
].map((tool) => ({ ...tool, input_schema: { type: 'object', properties: {}, additionalProperties: false } }));
const findingFormat = (supplied: Set<string>) => ({ format: { type: 'json_schema', schema: {
  type: 'object', additionalProperties: false,
  required: ['finding_code', 'evidence_ids', 'next_check'],
  properties: {
    finding_code: { type: 'string', enum: ['exact_name', 'approved_alias', 'related_entity', 'unresolved'] },
    evidence_ids: { type: 'array', items: { type: 'string', ...(supplied.size ? { enum: [...supplied].sort() } : {}) } },
    next_check: { type: 'string', enum: ['registration', 'name_evidence', 'financial_signal', 'none'] },
  },
} } });

type ToolName = 'get_registration' | 'get_name_evidence' | 'get_financial_signal';
type ToolUse = { type: 'tool_use'; id: string; name: ToolName; input: Record<string, never> };
type ToolResult = { type: 'tool_result'; tool_use_id: string; content: string };
type Message = { role: 'user' | 'assistant'; content: string | ToolUse[] | ToolResult[] };
type Fact = Record<string, string | boolean>;
type InvestigationOptions = {
  resolveTradeName?: () => Promise<TradeNameLookup>;
  progress?: (state: CheckProgress['state'], text: string) => void;
};

export function claudeConfig() {
  const key = process.env.ANTHROPIC_API_KEY?.trim();
  const model = process.env.ANTHROPIC_MODEL?.trim();
  return key && model ? { key, model } : undefined;
}

export async function investigate(supplier: Supplier, payload: CasePayload, registration: Registration,
  emit: (event: Disclosure) => void, config: ReturnType<typeof claudeConfig> | null = claudeConfig(), fetcher = fetch,
  { resolveTradeName, progress }: InvestigationOptions = {}): Promise<{ finding: Finding; investigation: string }> {
  let tradeName: TradeNameLookup | undefined;
  const loadTradeName = async () => tradeName ??= await resolveTradeName?.();
  const fallback = async () => ({ finding: factualFinding(supplier, await loadTradeName()), investigation: 'Rules only · Claude unavailable' });
  const local = (label: string) => emit({ kind: 'local', source: 'Treasury', label, at: new Date().toISOString() });
  if (!config) {
    progress?.('unavailable', 'Rules only · Claude unavailable');
    local('Claude unavailable · verified facts read locally');
    return fallback();
  }
  const messages: Message[] = [{ role: 'user', content: JSON.stringify(payload) }];
  const supplied = new Set<string>();
  const knownToolIds = new Set<string>();
  const nameRecord = supplier.nameEvidence;
  const financial = supplier.financial;
  const facts: Record<ToolName, Fact> = {
    get_registration: { evidence_id: registration.evidence.id, registration_check: registration.state },
    get_name_evidence: nameRecord ? { evidence_id: nameRecord.id, relationship: nameRecord.kind,
      public_business_name: nameRecord.name, same_entity_id: String(nameRecord.entityId === supplier.entityId) } : { relationship: 'unresolved' },
    get_financial_signal: financial ? { evidence_id: financial.id, warning_code: financial.code } : { warning_code: 'not_assessed' },
  };
  const nameFact = async (): Promise<Fact> => {
    if (!supplier.requireTradeNameFiling) return facts.get_name_evidence;
    const lookup = await loadTradeName();
    const filing = lookup?.filing;
    const approved = factualFinding(supplier, lookup) === 'approved_alias';
    return { relationship: approved ? 'approved_alias' : 'unresolved', public_filing_required: true,
      ...(lookup ? { evidence_id: lookup.evidence.id, filing_state: lookup.state } : {}),
      ...(filing ? { public_business_name: filing.tradenamedescription, filing_id: filing.mastertradenameid, effective_date: filing.effectivedate } : {}),
      ...(approved && nameRecord ? { onboarding_evidence_id: nameRecord.id, same_entity_id: true } : {}) };
  };

  try {
    for (let round = 0; round <= 3; round++) {
      const shortHaiku = config.model === 'claude-haiku-5-5';
      const requestNameCheck = round === 0 && shortHaiku && supplier.requireTradeNameFiling;
      const body = { model: config.model, max_tokens: 420, system, messages: structuredClone(messages),
        ...(round < 3 ? { tools } : {}), ...(shortHaiku ? { thinking: { type: 'disabled' } } : {}),
        ...(requestNameCheck ? { tool_choice: { type: 'tool', name: 'get_name_evidence' } }
          : shortHaiku ? { output_config: findingFormat(supplied) } : {}) };
      const fields = round === 0 ? { ...payload } : Object.fromEntries(
        (messages.at(-1)?.content as ToolResult[]).map((result) => [result.tool_use_id, JSON.parse(result.content)]),
      );
      const request: Disclosure = { kind: 'outbound', source: 'Claude', label: round === 0 ? 'Case payload' : `Tool results · round ${round}`,
        at: new Date().toISOString(), delivery: 'attempted', fields, ...(round === 0 ? { casePayload: payload } : {}),
        request: { method: 'POST', url: endpoint, body } };
      emit(request);
      progress?.('pending', payload.name_check === 'needs_alias_evidence' ? 'Claude is checking the approved trading name' : 'Claude is checking the supplier identity');
      const response = await fetcher(endpoint, { method: 'POST', signal: AbortSignal.timeout(8000), redirect: 'error', cache: 'no-store',
        headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01', 'x-api-key': config.key }, body: JSON.stringify(body) });
      request.delivery = 'confirmed';
      if (!response.ok) throw new Error('Claude request failed');
      const result = await response.json() as { content?: unknown; stop_reason?: string };
      if (!Array.isArray(result.content)) throw new Error('Invalid response');
      const calls = result.content.filter((block) => block?.type === 'tool_use');
      if (!calls.length) {
        const text = result.content.filter((block) => block?.type === 'text' && typeof block.text === 'string')
          .map((block) => block.text).join('').trim();
        const answer = /```(?:json)?\s*(\{[\s\S]*?\})\s*```/i.exec(text)?.[1] ?? text;
        let parsed: unknown;
        try { parsed = JSON.parse(answer); } catch { parsed = undefined; }
        const finding = validateFinding(supplier, parsed, supplied, tradeName);
        const investigation = finding === 'unresolved' ? 'Claude checked · name evidence unresolved' : 'Claude investigation · validated evidence';
        progress?.(finding === 'unresolved' ? 'warning' : 'complete', investigation);
        return { finding, investigation };
      }
      progress?.('complete', `Claude requested ${calls.some((call) => call.name === 'get_name_evidence') ? 'trading-name evidence' : 'supporting evidence'}`);
      if (round === 3 || calls.length > 3) break;
      const uses: ToolUse[] = [];
      const results: ToolResult[] = [];
      for (const call of calls) {
        if (typeof call.id !== 'string' || !/^toolu_[a-zA-Z0-9]{1,80}$/.test(call.id) || knownToolIds.has(call.id)
          || typeof call.name !== 'string' || !Object.hasOwn(facts, call.name)) throw new Error('Unsupported tool use');
        knownToolIds.add(call.id);
        const name = call.name as ToolName;
        const fact = name === 'get_name_evidence' ? await nameFact() : facts[name];
        if (typeof fact.evidence_id === 'string') supplied.add(fact.evidence_id);
        if (typeof fact.onboarding_evidence_id === 'string') supplied.add(fact.onboarding_evidence_id);
        local(`${name} · selected supplier evidence read`);
        uses.push({ type: 'tool_use', id: call.id, name, input: {} });
        results.push({ type: 'tool_result', tool_use_id: call.id, content: JSON.stringify(fact) });
      }
      messages.push({ role: 'assistant', content: uses }, { role: 'user', content: results });
    }
    local('Claude tool limit reached · name evidence unresolved');
    progress?.('warning', 'Claude tool limit · name check incomplete');
    return { finding: payload.name_check === 'exact_name' ? 'exact_name' : 'unresolved', investigation: 'Claude tool limit · name check incomplete' };
  } catch {
    local('Claude unavailable · verified facts read locally');
    progress?.('unavailable', 'Rules only · Claude unavailable');
    return fallback();
  }
}

export function comparePayload(current: CasePayload, previous: CasePayload) {
  return { changed: (Object.keys(current) as (keyof CasePayload)[]).filter((key) => current[key] !== previous[key]), previous };
}
