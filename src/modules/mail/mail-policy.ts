/** Checks on outgoing mail before it leaves Agera: warn = the sender reviews (orange), hold = a manager approves (red). */

export const RULE_KINDS = ['phrase', 'amount', 'attachment', 'unknown_recipient'] as const;
export type RuleKind = (typeof RULE_KINDS)[number];
export const RULE_ACTIONS = ['warn', 'hold'] as const;
export type RuleAction = (typeof RULE_ACTIONS)[number];

export interface MailRule {
  id: string;
  name: string;
  kind: RuleKind;
  phrases: string[];
  amountOver: number | null;
  action: RuleAction;
  jobRoles: string[];
}

export interface Finding {
  ruleId: string;
  rule: string;
  action: RuleAction;
  detail: string;
}

export interface CheckedMail {
  subject: string;
  text: string;
  recipients: string[];
  attachments: number;
}

const AMOUNT = /(?:€|\bEUR\b|\beuro?s?\b)\s?(\d[\d.,' ]*\d|\d)|(\d[\d.,']*\d|\d)\s?(?:€|\bEUR\b|\beuro?s?\b|,-)/gi;

/** Parses 1.234,56 / 1,234.56 / 10.000 / 2500 / 12,5 into a number. */
export function parseAmount(raw: string): number | null {
  let s = raw.replace(/[\s']/g, '');
  const lastDot = s.lastIndexOf('.');
  const lastComma = s.lastIndexOf(',');
  if (lastDot >= 0 && lastComma >= 0) {
    const decimal = lastDot > lastComma ? '.' : ',';
    const thousands = decimal === '.' ? ',' : '.';
    s = s.split(thousands).join('').replace(decimal, '.');
  } else if (lastComma >= 0) {
    s = /,\d{1,2}$/.test(s) && s.split(',').length === 2 ? s.replace(',', '.') : s.replace(/,/g, '');
  } else if (lastDot >= 0) {
    s = /^\d{1,3}(\.\d{3})+$/.test(s) ? s.replace(/\./g, '') : s;
  }
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

export function findAmounts(text: string): number[] {
  const out: number[] = [];
  for (const m of text.matchAll(AMOUNT)) {
    const n = parseAmount(m[1] ?? m[2] ?? '');
    if (n !== null) out.push(n);
  }
  return out;
}

const fold = (s: string) => s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

export function checkMail(rules: MailRule[], mail: CheckedMail, jobRole: string | null, knownRecipients: Set<string>): Finding[] {
  const text = `${mail.subject}\n${mail.text}`;
  const folded = fold(text);
  const findings: Finding[] = [];
  const euro = (n: number) => `€ ${n.toLocaleString('nl-NL', { maximumFractionDigits: 2 })}`;
  for (const rule of rules) {
    if (rule.jobRoles.length > 0 && (!jobRole || !rule.jobRoles.includes(jobRole))) continue;
    const hit = (detail: string) => findings.push({ ruleId: rule.id, rule: rule.name, action: rule.action, detail });
    switch (rule.kind) {
      case 'phrase': {
        const found = rule.phrases.filter((p) => p.trim() && folded.includes(fold(p.trim())));
        if (found.length) hit(`Contains: ${found.map((p) => `"${p.trim()}"`).join(', ')}`);
        break;
      }
      case 'amount': {
        const over = findAmounts(text).filter((n) => rule.amountOver !== null && n > rule.amountOver);
        if (over.length) hit(`${over.map(euro).join(', ')} is above ${euro(rule.amountOver!)}`);
        break;
      }
      case 'attachment':
        if (mail.attachments > 0) hit(`${mail.attachments} attachment(s)`);
        break;
      case 'unknown_recipient': {
        const unknown = mail.recipients.filter((r) => !knownRecipients.has(r.toLowerCase()));
        if (unknown.length) hit(`Not a known contact: ${unknown.join(', ')}`);
        break;
      }
    }
  }
  return findings;
}
