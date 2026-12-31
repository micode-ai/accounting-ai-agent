/**
 * get_tax_micro_account: the user's mikrorachunek podatkowy, computed from the NIP or PESEL.
 * No network and no wFirma dependency. The identifier may be a PESEL, so it is never logged.
 */

import { tool, StructuredToolInterface } from '@langchain/core/tools';
import { z } from 'zod';
import { Locale } from '../../../i18n';
import { computeTaxMicroAccount, formatPolishIban, TaxIdentifierType } from '../../tax-micro-account';

const GENERATOR_URL = 'https://www.podatki.gov.pl/generator-mikrorachunku-podatkowego';

const TEXTS: Record<Locale, { title: string; scope: string; verify: string; invalid: (id: string) => string }> = {
  pl: {
    title: 'Mikrorachunek podatkowy',
    scope: 'Na ten rachunek wpłacasz PIT, CIT i VAT. PCC, podatek od spadków i darowizn oraz akcyza idą na rachunki urzędów skarbowych, a składki ZUS na osobny numer rachunku składkowego (NRS).',
    verify: 'Numer można sprawdzić w oficjalnym generatorze',
    invalid: id => `Nieprawidłowy ${id}: nie zgadza się liczba cyfr lub suma kontrolna. Nie można podać mikrorachunku.`,
  },
  en: {
    title: 'Tax micro-account (mikrorachunek podatkowy)',
    scope: 'Use this account to pay PIT, CIT and VAT. PCC, inheritance and gift tax and excise duty go to tax office accounts, and ZUS contributions to a separate contribution account (NRS).',
    verify: 'The number can be checked in the official generator',
    invalid: id => `Invalid ${id}: wrong number of digits or checksum. The micro-account cannot be given.`,
  },
  ru: {
    title: 'Налоговый микросчёт (mikrorachunek podatkowy)',
    scope: 'На этот счёт платят PIT, CIT и VAT. PCC, налог на наследство и дарение и акциз идут на счета налоговых инспекций, а взносы ZUS — на отдельный счёт для взносов (NRS).',
    verify: 'Номер можно проверить в официальном генераторе',
    invalid: id => `Неверный ${id}: не сходится количество цифр или контрольная сумма. Микросчёт назвать нельзя.`,
  },
};

export function createGetTaxMicroAccountTool(locale: Locale): StructuredToolInterface {
  const t = TEXTS[locale] ?? TEXTS.pl;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (tool as any)(
    async ({ identifierType, identifier }: { identifierType: TaxIdentifierType; identifier: string }) => {
      const id = identifier.trim().replace(/^PL/i, '').replace(/[\s-]/g, '');
      const label = identifierType.toUpperCase();
      const account = computeTaxMicroAccount(identifierType, id);
      if (!account) return t.invalid(label);

      return [
        `## ${t.title}`,
        '',
        `**${label}:** ${id}`,
        `**${t.title}:** \`${formatPolishIban(account)}\``,
        '',
        t.scope,
        '',
        `${t.verify}: ${GENERATOR_URL}`,
      ].join('\n');
    },
    {
      name: 'get_tax_micro_account',
      description:
        'Get the individual tax micro-account number (mikrorachunek podatkowy / налоговый микросчёт) used to pay PIT, CIT and VAT, computed exactly from a NIP or PESEL. ALWAYS use it when the user asks for this account or where to transfer PIT, CIT or VAT. Use the NIP for companies, sole traders, VAT payers and PIT/ZUS remitters; the PESEL only for a private person without a business, and only when the user gave it. If the NIP is not known from the conversation, get it with get_company_info first. Not for ZUS contributions or PCC.',
      schema: z.object({
        identifierType: z.enum(['nip', 'pesel']).describe('Which identifier is given'),
        identifier: z.string().describe('NIP (10 digits) or PESEL (11 digits)'),
      }),
    }
  );
}
