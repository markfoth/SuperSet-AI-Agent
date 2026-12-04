import type { Supplier } from './fixtures';
import type { Registration } from './registry';
import { factualFinding, validateFinding, type Finding } from './rules.ts';
import type { CasePayload, Disclosure } from './types';

const endpoint = 'https://api.anthropic.com/v1/messages';
const system = `Investigate the supplier named in the case JSON. Use get_registration and get_name_evidence for name differences. You may use get_financial_signal. Your tools are read-only and already bound to this supplier. Common ownership is not an approved trading name. Only an approved trading name linked to the expected entity ID resolves a name difference. Return only JSON with finding_code (exact_name, approved_alias, related_entity, or unresolved), evidence_ids (array of short IDs from tool results), and next_check (registration, name_evidence, financial_signal, or none).`;
const tools = [
  { name: 'get_registration', description: 'Get the approved registration fields for the selected supplier.' },
  { name: 'get_name_evidence', description: 'Get the approved trading-name or related-entity record for the presented name.' },
  { name: 'get_financial_signal', description: 'Get a coded financial signal, if any, for the selected supplier.' },
].map((tool) => ({ ...tool, input_schema: { type: 'object', properties: {}, additionalProperties: false } }));

type ToolName = 'get_registration' | 'get_name_evidence' | 'get_financial_signal';
type ToolUse = { type: 'tool_use'; id: string; name: ToolName; input: Record<string, never> };
type ToolResult = { type: 'tool_result'; tool_use_id: string; content: string };
type Message = { role: 'user' | 'assistant'; content: string | ToolUse[] | ToolResult[] };

export function claudeConfig() {
  const key = process.env.ANTHROPIC_API_KEY?.trim();
  const model = process.env.ANTHROPIC_MODEL?.trim();
  return key && model ? { key, model } : undefined;
}

export async function investigate(supplier: Supplier, payload: CasePayload, registration: Registration,
  emit: (event: Disclosure) => void, config: ReturnType<typeof claudeConfig> | null = claudeConfig(), fetcher = fetch): Promise<{ finding: Finding; investigation: string }> {
  const fallback = () => ({ finding: factualFinding(supplier), investigation: 'Rules only · Claude unavailable' });
  const local = (label: string) => emit({ kind: 'local', source: 'Treasury', label, at: new Date().toISOString() });
  if (!config) {
    local('Claude unavailable · verified facts read locally');
    return fallback();
  }
  const messages: Message[] = [{ role: 'user', content: JSON.stringify(payload) }];
  const supplied = new Set<string>();
  const knownToolIds = new Set<string>();
  const signal = AbortSignal.timeout(9500);
  const nameRecord = supplier.nameEvidence;
  const financial = supplier.financial;
  const facts: Record<ToolName, Record<string, string>> = {
    get_registration: { evidence_id: registration.evidence.id, registration_check: registration.state },
    get_name_evidence: nameRecord ? { evidence_id: nameRecord.id, relationship: nameRecord.kind,
      public_business_name: nameRecord.name, same_entity_id: String(nameRecord.entityId === supplier.entityId) } : { relationship: 'unresolved' },
    get_financial_signal: financial ? { evidence_id: financial.id, warning_code: financial.code } : { warning_code: 'not_assessed' },
  };

  try {
    for (let round = 0; round <= 3; round++) {
      signal.throwIfAborted();
      const body = { model: config.model, max_tokens: 420, system, messages: structuredClone(messages),
        ...(round < 3 ? { tools } : {}) };
      const fields = round === 0 ? { ...payload } : Object.fromEntries(
        (messages.at(-1)?.content as ToolResult[]).map((result) => [result.tool_use_id, JSON.parse(result.content)]),
      );
      emit({ kind: 'outbound', source: 'Claude', label: round === 0 ? 'Case payload' : `Tool results · round ${round}`,
        at: new Date().toISOString(), fields, ...(round === 0 ? { casePayload: payload } : {}),
        request: { method: 'POST', url: endpoint, body } });
      const response = await fetcher(endpoint, { method: 'POST', signal, redirect: 'error', cache: 'no-store',
        headers: { 'content-type': 'application/json', 'anthropic-version': '2023-06-01', 'x-api-key': config.key }, body: JSON.stringify(body) });
      if (!response.ok) throw new Error('Claude request failed');
      const result = await response.json() as { content?: unknown; stop_reason?: string };
      if (!Array.isArray(result.content)) throw new Error('Invalid response');
      const calls = result.content.filter((block) => block?.type === 'tool_use');
      if (!calls.length) {
        const answer = result.content.filter((block) => block?.type === 'text' && typeof block.text === 'string')
          .map((block) => block.text).join('').trim().replace(/^```(?:json)?\s*|\s*```$/g, '');
        let parsed: unknown;
        try { parsed = JSON.parse(answer); } catch { parsed = undefined; }
        const finding = validateFinding(supplier, parsed, supplied);
        return { finding, investigation: finding === 'unresolved' ? 'Claude checked · name evidence unresolved' : 'Claude investigation · validated evidence' };
      }
      if (round === 3 || calls.length > 3) break;
      const uses: ToolUse[] = [];
      const results: ToolResult[] = [];
      for (const call of calls) {
        if (typeof call.id !== 'string' || !/^toolu_[a-zA-Z0-9]{1,80}$/.test(call.id) || knownToolIds.has(call.id)
          || typeof call.name !== 'string' || !Object.hasOwn(facts, call.name)) throw new Error('Unsupported tool use');
        knownToolIds.add(call.id);
        const name = call.name as ToolName;
        const fact = facts[name];
        if (fact.evidence_id) supplied.add(fact.evidence_id);
        local(`${name} · selected supplier evidence read`);
        uses.push({ type: 'tool_use', id: call.id, name, input: {} });
        results.push({ type: 'tool_result', tool_use_id: call.id, content: JSON.stringify(fact) });
      }
      messages.push({ role: 'assistant', content: uses }, { role: 'user', content: results });
    }
    local('Claude tool limit reached · name evidence unresolved');
    return { finding: payload.name_check === 'exact_name' ? 'exact_name' : 'unresolved', investigation: 'Claude tool limit · name check incomplete' };
  } catch {
    local('Claude unavailable · verified facts read locally');
    return fallback();
  }
}

export function comparePayload(current: CasePayload, previous: CasePayload) {
  return { changed: (Object.keys(current) as (keyof CasePayload)[]).filter((key) => current[key] !== previous[key]), previous };
}
