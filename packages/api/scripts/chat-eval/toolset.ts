/**
 * The chat agent's real tool set (names, descriptions, zod schemas) for the eval, built over stub
 * services. The eval never executes a tool: it answers every call from the case's fixtures, so the
 * stubs only have to exist. Any accidental call into a stub throws.
 */
import type { StructuredToolInterface } from '@langchain/core/tools';
import { createAllTools } from '../../src/services/ai-chat/tools';
import { createGetPayslipTool, PayslipCollector } from '../../src/services/ai-chat/tools/hr-payslip.tool';
import type { Locale } from '../../src/i18n';

function stub<T>(label: string): T {
  return new Proxy(
    {},
    {
      get(_target, prop) {
        if (prop === 'then') return undefined; // not a thenable
        return () => {
          throw new Error(`chat-eval: ${label}.${String(prop)} must not be called`);
        };
      },
    }
  ) as T;
}

/** The tool set a user with wFirma, HR and KSeF sees in a private chat (AI Budget tools are not included). */
export function buildEvalTools(locale: Locale): StructuredToolInterface[] {
  const userId = 'chat-eval-user';
  return [
    ...createAllTools(
      stub('wfirmaService'),
      stub('cacheService'),
      stub('enrichmentService'),
      stub('fileStorageService'),
      userId,
      locale,
      stub('subscriptionService'),
      stub('hrService'),
      stub('ksefService'),
      stub('ksefContractorService')
    ),
    createGetPayslipTool(stub('hrService'), userId, locale, {
      audiencePrivate: true,
      collector: new PayslipCollector(),
    }),
  ];
}
